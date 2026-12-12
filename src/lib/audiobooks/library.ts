import { offlineAudiobook } from "./downloads";
import { libriVoxDetail } from "./librivox";
import { LOCAL_BOOK_PREFIX, localAudiobookDetail } from "./local";
import { authorizeServerCover, isServerBookId, strippedServerCover } from "./server-ids";
import type { BookProgress, BookProgressMap, ProgressChapter } from "./progress";
import type { Audiobook, AudiobookSourceKind } from "./types";

const SOURCE_KINDS: readonly AudiobookSourceKind[] = [
  "librivox",
  "local",
  "audiobookshelf",
  "jellyfin",
  "plex",
];

/**
 * The books this device has opened, kept so Continue Listening can show a cover and a
 * title for a position the progress store knows only by id. A cache: losing it costs a
 * refetch, so it stays in localStorage and is never synced.
 */
export type AudiobookSummary = Pick<
  Audiobook,
  | "id"
  | "source"
  | "sourceBookId"
  | "title"
  | "authors"
  | "cover"
  | "coverThumb"
  | "durationSec"
  | "chapterCount"
  | "recording"
  | "series"
  | "libraryId"
>;

export type ContinueEntry = { book: AudiobookSummary; progress: BookProgress };

const KEY = "harbor.audiobooks.recent.v1";
export const REMEMBERED_MAX = 80;
export const CONTINUE_MAX = 20;

const listeners = new Set<() => void>();

export function audiobookSummary(book: Audiobook | AudiobookSummary): AudiobookSummary {
  return {
    id: book.id,
    source: book.source,
    sourceBookId: book.sourceBookId,
    title: book.title,
    authors: book.authors,
    cover: book.cover,
    coverThumb: book.coverThumb,
    durationSec: book.durationSec,
    chapterCount: book.chapterCount,
    ...(book.recording ? { recording: true } : {}),
    ...(book.series?.length ? { series: book.series } : {}),
    ...(book.libraryId ? { libraryId: book.libraryId } : {}),
  };
}

function validSummary(value: unknown): value is AudiobookSummary {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    SOURCE_KINDS.includes(v.source as AudiobookSourceKind) &&
    typeof v.sourceBookId === "string" &&
    typeof v.title === "string" &&
    Array.isArray(v.authors) &&
    v.authors.every((author) => typeof author === "string")
  );
}

export function readRememberedAudiobooks(): AudiobookSummary[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter(validSummary).map((book) =>
      isServerBookId(book.id)
        ? {
            ...book,
            cover: authorizeServerCover(book.id, book.cover),
            coverThumb: authorizeServerCover(book.id, book.coverThumb),
          }
        : book,
    );
  } catch {
    return [];
  }
}

/** Puts the book first, replacing an older copy, and keeps the newest 80. */
export function withRemembered(
  list: readonly AudiobookSummary[],
  book: AudiobookSummary,
  max = REMEMBERED_MAX,
): AudiobookSummary[] {
  return [book, ...list.filter((entry) => entry.id !== book.id)].slice(0, max);
}

export function rememberAudiobook(book: Audiobook | AudiobookSummary): void {
  const next = withRemembered(readRememberedAudiobooks(), audiobookSummary(book)).map((entry) => ({
    ...entry,
    cover: strippedServerCover(entry.cover),
    coverThumb: strippedServerCover(entry.coverThumb),
  }));
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    return;
  }
  for (const listener of listeners) listener();
}

export function subscribeRememberedAudiobooks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Started, unfinished books, most recently heard first. A position synced from another
 * device whose book this one has never opened comes back in `missing`, so the caller
 * can fetch its details.
 */
export function continueListening(
  progress: BookProgressMap,
  remembered: readonly AudiobookSummary[],
  max = CONTINUE_MAX,
): { entries: ContinueEntry[]; missing: string[] } {
  const byId = new Map(remembered.map((book) => [book.id, book]));
  const started = Object.values(progress)
    .filter((entry) => !entry.finished && (entry.offset > 0 || entry.chapterIndex > 0))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, max);
  const entries: ContinueEntry[] = [];
  const missing: string[] = [];
  for (const entry of started) {
    const book = byId.get(entry.bookId);
    if (book) entries.push({ book, progress: entry });
    else missing.push(entry.bookId);
  }
  return { entries, missing };
}

/** Seconds left in the book from the saved position, or null when lengths are unknown. */
export function bookSecondsLeft(
  chapters: readonly ProgressChapter[],
  progress: Pick<BookProgress, "chapterId" | "chapterIndex" | "offset" | "finished"> | null,
): number | null {
  const lengths = chapters.map((chapter) =>
    typeof chapter.durationSec === "number" && chapter.durationSec > 0 ? chapter.durationSec : 0,
  );
  if (lengths.length === 0 || lengths.some((length) => length === 0)) return null;
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (!progress) return total;
  if (progress.finished) return 0;
  const byId = chapters.findIndex((chapter) => chapter.id === progress.chapterId);
  const index = byId >= 0 ? byId : Math.min(progress.chapterIndex, lengths.length - 1);
  const heard =
    lengths.slice(0, index).reduce((sum, length) => sum + length, 0) +
    Math.min(Math.max(0, progress.offset), lengths[index]);
  return Math.max(0, total - heard);
}

/** "1 h 05 min", "42 min", or "under 1 min", as numbers for the caller to translate. */
export function durationParts(seconds: number): { hours: number; minutes: number } {
  const whole = Math.max(0, Math.round(seconds / 60));
  return { hours: Math.floor(whole / 60), minutes: whole % 60 };
}

const details = new Map<string, Promise<Audiobook | null>>();

/** One book with its chapters, fetched once per session. Failed lookups are retried. */
export function loadAudiobook(id: string): Promise<Audiobook | null> {
  // Folder books live in memory and change with every rescan, so they skip this cache.
  if (id.startsWith(LOCAL_BOOK_PREFIX)) return localAudiobookDetail(id);
  // Server books carry stream links with a short-lived token and pull the server's position
  // on every open, so they skip it too.
  if (isServerBookId(id))
    return import("./server-sync").then((sync) => sync.serverAudiobookDetail(id));
  const cached = details.get(id);
  if (cached) return cached;
  const request = (id.startsWith("librivox:") ? libriVoxDetail(id) : Promise.resolve(null)).then(
    (book) => {
      if (!book) details.delete(id);
      return book;
    },
    async (error: unknown) => {
      details.delete(id);
      // Without a connection, a downloaded book opens from its saved copy.
      const saved = await offlineAudiobook(id).catch(() => null);
      if (saved) return saved;
      throw error;
    },
  );
  details.set(id, request);
  return request;
}
