import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import type {
  AudiobooksLocalScanArgs,
  LocalAudiobook,
  LocalAudiobookScan,
} from "@/lib/generated/audiobooks-ipc";
import { listAudiobookFolders, subscribeAudiobookSources } from "./sources";
import type { Audiobook } from "./types";

/** Book ids from folders read `local:<hash of the book's path>`. */
export const LOCAL_BOOK_PREFIX = "local:";

export type LocalLibrary = {
  scanning: boolean;
  books: Audiobook[];
  /** Chosen folders that are gone or unreadable, such as an unplugged drive. */
  missingFolders: string[];
  unreadable: number;
  truncated: boolean;
  error: string | null;
  /** 0 until the first scan this session finishes. */
  scannedAt: number;
};

const EMPTY: LocalLibrary = {
  scanning: false,
  books: [],
  missingFolders: [],
  unreadable: 0,
  truncated: false,
  error: null,
  scannedAt: 0,
};

let library: LocalLibrary = EMPTY;
const listeners = new Set<() => void>();
let running: { key: string; promise: Promise<LocalLibrary> } | null = null;
let watching = false;

function publish(patch: Partial<LocalLibrary>): void {
  library = { ...library, ...patch };
  for (const listener of listeners) listener();
}

export function getLocalLibrary(): LocalLibrary {
  return library;
}

export function subscribeLocalLibrary(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The shared book shape for one scanned book; covers go through the asset protocol. */
export function localAudiobook(
  raw: LocalAudiobook,
  fileSrc: (path: string) => string = convertFileSrc,
): Audiobook {
  const cover = raw.cover ? fileSrc(raw.cover) : undefined;
  return {
    id: `${LOCAL_BOOK_PREFIX}${raw.id}`,
    source: "local",
    sourceBookId: raw.id,
    title: raw.title,
    authors: raw.authors,
    narrators: raw.narrators,
    description: raw.description ?? undefined,
    cover,
    coverThumb: cover,
    language: raw.language ?? undefined,
    genres: raw.genres,
    ...(raw.series?.length
      ? {
          series: raw.series.map((entry) => ({
            name: entry.name,
            ...(entry.sequence ? { sequence: entry.sequence } : {}),
          })),
        }
      : {}),
    durationSec: raw.durationSec > 0 ? raw.durationSec : undefined,
    chapterCount: raw.chapters.length,
    chapters: raw.chapters.map((chapter, index) => ({
      id: chapter.id,
      index,
      title: chapter.title,
      streamUrl: chapter.path,
      durationSec: chapter.durationSec > 0 ? chapter.durationSec : undefined,
      readers: [],
      marks: chapter.marks.length > 1 ? chapter.marks : undefined,
    })),
  };
}

function foldersKey(folders: readonly string[]): string {
  return folders.join("\n");
}

function watchFolders(): void {
  if (watching) return;
  watching = true;
  let key = foldersKey(listAudiobookFolders().map((source) => source.location));
  subscribeAudiobookSources(() => {
    const next = foldersKey(listAudiobookFolders().map((source) => source.location));
    if (next === key) return;
    key = next;
    void scanLocalAudiobooks();
  });
}

/**
 * Reads every chosen folder. Unchanged files come from the native cache, so this is cheap
 * after the first time; a call while the same folders are being read joins that scan.
 */
export function scanLocalAudiobooks(): Promise<LocalLibrary> {
  watchFolders();
  const folders = listAudiobookFolders().map((source) => source.location);
  const key = foldersKey(folders);
  if (running?.key === key) return running.promise;
  if (folders.length === 0) {
    running = null;
    publish({ ...EMPTY, scannedAt: Date.now() });
    return Promise.resolve(library);
  }
  publish({ scanning: true, error: null });
  const args: AudiobooksLocalScanArgs = { folders };
  const promise = invoke<LocalAudiobookScan>("audiobooks_local_scan", { args }).then(
    (scan) => {
      if (running?.key !== key) return running?.promise ?? library;
      running = null;
      publish({
        scanning: false,
        books: scan.books.map((book) => localAudiobook(book)),
        missingFolders: scan.missingFolders,
        unreadable: scan.unreadable,
        truncated: scan.truncated,
        error: null,
        scannedAt: Date.now(),
      });
      return library;
    },
    (error: unknown) => {
      if (running?.key !== key) return running?.promise ?? library;
      running = null;
      publish({
        scanning: false,
        error: error instanceof Error ? error.message : String(error),
        scannedAt: Date.now(),
      });
      return library;
    },
  );
  running = { key, promise };
  return promise;
}

/** One book from the folders, scanning them first when this session has not yet. */
export async function localAudiobookDetail(id: string): Promise<Audiobook | null> {
  const current = library.scannedAt > 0 && !running ? library : await scanLocalAudiobooks();
  if (current.error && current.books.length === 0) throw new Error(current.error);
  return current.books.find((book) => book.id === id) ?? null;
}

/** Filters the folders' books by title, author or narrator. */
export function searchLocalAudiobooks(books: readonly Audiobook[], term: string): Audiobook[] {
  const words = term.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return books.filter((book) => {
    const text = [book.title, ...book.authors, ...book.narrators].join(" ").toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}
