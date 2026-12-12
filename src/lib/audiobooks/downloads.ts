import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import type {
  AudiobookDownload,
  AudiobookDownloadEvent,
  AudiobookDownloads,
  AudiobooksDownloadArgs,
  AudiobooksDownloadTarget,
} from "@/lib/generated/audiobook-downloads-ipc";
import { chapterList } from "./book-mode/chapters";
import type { Audiobook } from "./types";

/** Matches `DOWNLOAD_EVENT` in src-tauri/src/audiobooks/downloads.rs. */
export const DOWNLOAD_EVENT = "audiobooks://download";

export type DownloadEntry = AudiobookDownload & {
  /** Bytes of the chapter being fetched, and its length when known. */
  received: number;
  total: number | null;
  error: string | null;
};

export type DownloadsState = {
  books: Record<string, DownloadEntry>;
  totalBytes: number;
  /** False until the first list from disk arrives. */
  loaded: boolean;
};

let state: DownloadsState = { books: {}, totalBytes: 0, loaded: false };
const listeners = new Set<() => void>();
let wired: Promise<void> | null = null;
let refreshing: Promise<DownloadsState> | null = null;

function publish(next: DownloadsState): void {
  state = next;
  for (const listener of listeners) listener();
}

export function getAudiobookDownloads(): DownloadsState {
  return state;
}

export function subscribeAudiobookDownloads(listener: () => void): () => void {
  listeners.add(listener);
  void wire();
  return () => listeners.delete(listener);
}

export function useAudiobookDownloads(): DownloadsState {
  return useSyncExternalStore(
    subscribeAudiobookDownloads,
    getAudiobookDownloads,
    getAudiobookDownloads,
  );
}

function isRemote(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

/** Folder books are already on disk; a book can be saved when every chapter streams. */
export function canDownloadAudiobook(book: Audiobook): boolean {
  if (book.source === "local" || book.recording) return false;
  const chapters = chapterList(book);
  return chapters.length > 0 && chapters.every((chapter) => isRemote(chapter.streamUrl));
}

export function downloadArgs(book: Audiobook): AudiobooksDownloadArgs {
  return {
    bookId: book.id,
    title: book.title,
    cover: book.cover && isRemote(book.cover) ? book.cover : null,
    book: JSON.stringify(book),
    chapters: chapterList(book).map((chapter) => ({ id: chapter.id, url: chapter.streamUrl })),
  };
}

function entry(raw: AudiobookDownload, previous?: DownloadEntry): DownloadEntry {
  return {
    ...raw,
    received: raw.downloading ? (previous?.received ?? 0) : 0,
    total: raw.downloading ? (previous?.total ?? null) : null,
    // A failure stays visible until the listener retries or deletes the book.
    error: raw.downloading ? null : (previous?.error ?? null),
  };
}

/** Folds the native list into the store, keeping live progress and the last error. */
export function mergeDownloadList(
  current: DownloadsState,
  list: AudiobookDownloads,
): DownloadsState {
  const books: Record<string, DownloadEntry> = {};
  for (const raw of list.books) books[raw.bookId] = entry(raw, current.books[raw.bookId]);
  return { books, totalBytes: list.totalBytes, loaded: true };
}

/** Applies one progress event; a book the list has not reported yet is skipped. */
export function applyDownloadEvent(
  current: DownloadsState,
  event: AudiobookDownloadEvent,
): DownloadsState {
  const previous = current.books[event.bookId];
  if (!previous) return current;
  const downloading = event.phase === "downloading";
  return {
    ...current,
    books: {
      ...current.books,
      [event.bookId]: {
        ...previous,
        chapterCount: event.chapterCount,
        chaptersDone: event.chaptersDone,
        downloading,
        received: downloading ? event.received : 0,
        total: downloading ? event.total : null,
        error: event.phase === "failed" ? (event.error ?? "") : null,
      },
    },
  };
}

export function isDownloadComplete(entry: DownloadEntry | null | undefined): boolean {
  return !!entry && entry.chapterCount > 0 && entry.chaptersDone >= entry.chapterCount;
}

/** 0 to 1 across the whole book, counting the part of the chapter being fetched. */
export function downloadFraction(entry: DownloadEntry): number {
  if (entry.chapterCount <= 0) return 0;
  const partial = entry.total && entry.total > 0 ? Math.min(1, entry.received / entry.total) : 0;
  return Math.min(1, (entry.chaptersDone + (entry.downloading ? partial : 0)) / entry.chapterCount);
}

function wire(): Promise<void> {
  if (wired) return wired;
  wired = listen<AudiobookDownloadEvent>(DOWNLOAD_EVENT, ({ payload }) => {
    if (!state.books[payload.bookId]) {
      void refreshAudiobookDownloads();
      return;
    }
    publish(applyDownloadEvent(state, payload));
    // Sizes change only as chapters finish, so the list is read again at those points.
    if (payload.phase !== "downloading" || payload.received === 0) {
      void refreshAudiobookDownloads();
    }
  })
    .then(() => {
      void refreshAudiobookDownloads();
    })
    .catch(() => {
      wired = null;
    });
  return wired;
}

export function refreshAudiobookDownloads(): Promise<DownloadsState> {
  if (refreshing) return refreshing;
  refreshing = invoke<AudiobookDownloads>("audiobooks_downloads_list")
    .then(
      (list) => {
        publish(mergeDownloadList(state, list));
        return state;
      },
      () => state,
    )
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function downloadAudiobook(book: Audiobook): Promise<void> {
  if (!canDownloadAudiobook(book)) return;
  await wire();
  const args = downloadArgs(book);
  const previous = state.books[book.id];
  publish({
    ...state,
    books: {
      ...state.books,
      [book.id]: {
        bookId: book.id,
        title: book.title,
        chapterCount: args.chapters.length,
        chaptersDone: previous?.chaptersDone ?? 0,
        bytes: previous?.bytes ?? 0,
        downloading: true,
        cover: previous?.cover ?? null,
        book: args.book,
        received: 0,
        total: null,
        error: null,
      },
    },
  });
  try {
    await invoke("audiobooks_download_start", { args });
  } catch (error) {
    const current = state.books[book.id];
    if (current) {
      publish({
        ...state,
        books: {
          ...state.books,
          [book.id]: {
            ...current,
            downloading: false,
            error: error instanceof Error ? error.message : String(error),
          },
        },
      });
    }
  }
  await refreshAudiobookDownloads();
}

export async function cancelAudiobookDownload(bookId: string): Promise<void> {
  const args: AudiobooksDownloadTarget = { bookId };
  await invoke("audiobooks_download_cancel", { args }).catch(() => {});
}

export async function deleteAudiobookDownload(bookId: string): Promise<void> {
  const args: AudiobooksDownloadTarget = { bookId };
  try {
    await invoke("audiobooks_download_delete", { args });
  } finally {
    await refreshAudiobookDownloads();
  }
}

/**
 * The saved copy of a book, so its page opens without a connection. Chapters keep their
 * stream URLs; the player swaps in the saved files natively.
 */
export function savedAudiobook(
  raw: Pick<AudiobookDownload, "bookId" | "book" | "cover"> | null | undefined,
  fileSrc: (path: string) => string = convertFileSrc,
): Audiobook | null {
  if (!raw) return null;
  try {
    const book = JSON.parse(raw.book) as Audiobook;
    if (
      !book ||
      book.id !== raw.bookId ||
      typeof book.title !== "string" ||
      !Array.isArray(book.authors) ||
      !Array.isArray(book.chapters)
    ) {
      return null;
    }
    if (raw.cover) {
      const cover = fileSrc(raw.cover);
      return { ...book, cover, coverThumb: cover };
    }
    return book;
  } catch {
    return null;
  }
}

/** The saved copy of `id`, reading the list from disk first when this session has not. */
export async function offlineAudiobook(id: string): Promise<Audiobook | null> {
  const current = state.loaded ? state : await refreshAudiobookDownloads();
  return savedAudiobook(current.books[id]);
}

/** "1.2 GB", "340 MB": decimal units in the system's number format. */
export function downloadSizeLabel(bytes: number, locale?: string): string {
  const safe = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  const giga = safe >= 1e9;
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit: giga ? "gigabyte" : "megabyte",
    unitDisplay: "short",
    maximumFractionDigits: giga ? 1 : 0,
  }).format(giga ? safe / 1e9 : safe / 1e6);
}
