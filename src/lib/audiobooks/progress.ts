import { activeProfileId } from "@/lib/active-profile-id";
import { durableSetItem } from "@/lib/durable-store";

/**
 * Listening progress, one entry per book, per profile. Stored durably and synced to the
 * account as the `audiobooks` profile section (progress-sync.ts).
 *
 * `updatedAt` is the listening device's clock. It decides which device's position wins a
 * sync merge, which is acceptable here for the same reason it is for `watchedby`: a wrong
 * pick costs one resume point, never a layout or a library.
 */
export type BookProgress = {
  bookId: string;
  chapterId: string;
  /** Play-order index of the chapter, kept so a book whose ids changed still resumes. */
  chapterIndex: number;
  /** Seconds into the chapter. */
  offset: number;
  /** 0 to 1 across the whole book. */
  percent: number;
  speed: number;
  finished: boolean;
  updatedAt: number;
};

export type BookProgressMap = Record<string, BookProgress>;

/** The chapter fields progress needs; LibriVox and every later source provide them. */
export type ProgressChapter = { id: string; durationSec?: number };

export const PROGRESS_KEY_PREFIX = "harbor.audiobooks.progress.v1";
// Sized to stay inside the 96 KB sync section limit (about 220 bytes an entry).
export const PROGRESS_MAX_BOOKS = 300;
/** A book counts as finished past this share of its length. */
export const FINISHED_PERCENT = 0.97;
/** Resuming rewinds a little so the listener hears the end of the last sentence again. */
export const RESUME_REWIND_SECONDS = 5;
/** The last chapter counts as played out this close to its end. */
const CHAPTER_END_SLACK_SECONDS = 2;

const MAX_ID_LENGTH = 300;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

export function normalizeProgress(raw: unknown): BookProgressMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: BookProgressMap = {};
  for (const [bookId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!validId(bookId) || !value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    if (!validId(v.chapterId)) continue;
    out[bookId] = {
      bookId,
      chapterId: v.chapterId,
      chapterIndex: finite(v.chapterIndex) ? Math.max(0, Math.floor(v.chapterIndex)) : 0,
      offset: finite(v.offset) ? Math.max(0, v.offset) : 0,
      percent: finite(v.percent) ? Math.min(1, Math.max(0, v.percent)) : 0,
      speed: finite(v.speed) ? Math.min(3, Math.max(0.5, v.speed)) : 1,
      finished: v.finished === true,
      updatedAt: finite(v.updatedAt) ? v.updatedAt : 0,
    };
  }
  return capProgress(out);
}

/** Keeps the most recently listened books when the map outgrows its cap. */
export function capProgress(map: BookProgressMap, max = PROGRESS_MAX_BOOKS): BookProgressMap {
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  keys.sort((a, b) => map[b].updatedAt - map[a].updatedAt);
  const out: BookProgressMap = {};
  for (const key of keys.slice(0, max)) out[key] = map[key];
  return out;
}

/** Per book, the newest position wins; books only one side knows are kept. */
export function mergeProgress(local: unknown, incoming: unknown): BookProgressMap {
  const out: BookProgressMap = { ...normalizeProgress(local) };
  for (const [bookId, entry] of Object.entries(normalizeProgress(incoming))) {
    const mine = out[bookId];
    if (!mine || entry.updatedAt > mine.updatedAt) out[bookId] = entry;
  }
  return capProgress(out);
}

/** Share of the whole book heard at `offset` seconds into chapter `chapterIndex`. */
export function bookPercent(
  chapters: readonly ProgressChapter[],
  chapterIndex: number,
  offset: number,
): number {
  if (chapters.length === 0) return 0;
  const index = Math.min(Math.max(0, chapterIndex), chapters.length - 1);
  const lengths = chapters.map((chapter) =>
    finite(chapter.durationSec) && chapter.durationSec > 0 ? chapter.durationSec : 0,
  );
  const total = lengths.reduce((sum, length) => sum + length, 0);
  if (total <= 0) return index / chapters.length;
  const before = lengths.slice(0, index).reduce((sum, length) => sum + length, 0);
  const within = lengths[index] > 0 ? Math.min(Math.max(0, offset), lengths[index]) : 0;
  return Math.min(1, (before + within) / total);
}

/**
 * Finished past 97% of the book, or once the last chapter has played to its end, so a
 * book with missing chapter lengths can still finish.
 */
export function isBookFinished(
  chapters: readonly ProgressChapter[],
  chapterIndex: number,
  offset: number,
  chapterDuration?: number,
): boolean {
  if (chapters.length === 0) return false;
  if (bookPercent(chapters, chapterIndex, offset) >= FINISHED_PERCENT) return true;
  if (chapterIndex < chapters.length - 1) return false;
  const length =
    finite(chapterDuration) && chapterDuration > 0
      ? chapterDuration
      : chapters[chapters.length - 1].durationSec;
  return finite(length) && length > 0 && offset >= length - CHAPTER_END_SLACK_SECONDS;
}

/**
 * Where opening the book starts: the saved chapter (found by id, else by index) rewound
 * five seconds, or the beginning when nothing is saved or the book was finished.
 */
export function resumePoint(
  chapters: readonly ProgressChapter[],
  saved: BookProgress | null | undefined,
): { chapterIndex: number; offset: number } {
  if (!saved || saved.finished || chapters.length === 0) return { chapterIndex: 0, offset: 0 };
  const byId = chapters.findIndex((chapter) => chapter.id === saved.chapterId);
  const chapterIndex = byId >= 0 ? byId : Math.min(saved.chapterIndex, chapters.length - 1);
  if (byId < 0 && saved.chapterIndex >= chapters.length) return { chapterIndex, offset: 0 };
  return { chapterIndex, offset: Math.max(0, saved.offset - RESUME_REWIND_SECONDS) };
}

function storageKey(profileId: string): string {
  return `${PROGRESS_KEY_PREFIX}.${profileId || "default"}`;
}

const listeners = new Set<() => void>();

export function readBookProgressMap(profileId = activeProfileId()): BookProgressMap {
  try {
    const raw = localStorage.getItem(storageKey(profileId));
    return raw ? normalizeProgress(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function readBookProgress(bookId: string, profileId?: string): BookProgress | null {
  return readBookProgressMap(profileId)[bookId] ?? null;
}

/** Replaces the whole map; used by sync, which hands over an already merged value. */
export function replaceBookProgressMap(
  map: BookProgressMap,
  profileId = activeProfileId(),
): boolean {
  try {
    durableSetItem(storageKey(profileId), JSON.stringify(capProgress(map)));
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

export function writeBookProgress(entry: BookProgress, profileId = activeProfileId()): boolean {
  const map = readBookProgressMap(profileId);
  map[entry.bookId] = entry;
  return replaceBookProgressMap(map, profileId);
}

export function subscribeBookProgress(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
