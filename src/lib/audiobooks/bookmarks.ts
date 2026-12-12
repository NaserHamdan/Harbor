import { activeProfileId } from "@/lib/active-profile-id";
import { durableSetItem } from "@/lib/durable-store";
import type { ProgressChapter } from "./progress";

/**
 * Bookmarks, per book, per profile. Kept on this device and in `user-data.json` (durable).
 * There is no account sync section for them (that needs Harbor backend support); bookmarks
 * of a book from an Audiobookshelf server sync with that server (server-sync.ts).
 */
export type Bookmark = {
  id: string;
  bookId: string;
  chapterId: string;
  /** Play-order index of the chapter file, kept so a book whose ids changed still jumps. */
  chapterIndex: number;
  /** Seconds into the chapter file. */
  offset: number;
  note: string;
  createdAt: number;
  updatedAt: number;
};

export type BookmarkMap = Record<string, Bookmark[]>;

export const BOOKMARKS_KEY_PREFIX = "harbor.audiobooks.bookmarks.v1";
export const BOOKMARK_NOTE_MAX = 500;
export const BOOKMARKS_PER_BOOK_MAX = 500;

const MAX_ID_LENGTH = 300;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

export function cleanNote(note: unknown): string {
  return typeof note === "string" ? note.trim().slice(0, BOOKMARK_NOTE_MAX) : "";
}

/** In listening order: by chapter, then by position inside it. */
export function sortBookmarks(list: readonly Bookmark[]): Bookmark[] {
  return list
    .slice()
    .sort(
      (a, b) => a.chapterIndex - b.chapterIndex || a.offset - b.offset || a.createdAt - b.createdAt,
    );
}

export function normalizeBookmarks(raw: unknown): BookmarkMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: BookmarkMap = {};
  for (const [bookId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!validId(bookId) || !Array.isArray(value)) continue;
    const seen = new Set<string>();
    const list: Bookmark[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const v = item as Record<string, unknown>;
      if (!validId(v.id) || seen.has(v.id) || !validId(v.chapterId)) continue;
      seen.add(v.id);
      const createdAt = finite(v.createdAt) ? v.createdAt : 0;
      list.push({
        id: v.id,
        bookId,
        chapterId: v.chapterId,
        chapterIndex: finite(v.chapterIndex) ? Math.max(0, Math.floor(v.chapterIndex)) : 0,
        offset: finite(v.offset) ? Math.max(0, v.offset) : 0,
        note: cleanNote(v.note),
        createdAt,
        updatedAt: finite(v.updatedAt) ? v.updatedAt : createdAt,
      });
    }
    if (list.length > 0) out[bookId] = sortBookmarks(list).slice(0, BOOKMARKS_PER_BOOK_MAX);
  }
  return out;
}

/**
 * Where a bookmark plays from: its chapter found by id, else by index, or null when the
 * book no longer has that chapter.
 */
export function bookmarkTarget(
  chapters: readonly ProgressChapter[],
  bookmark: Pick<Bookmark, "chapterId" | "chapterIndex" | "offset">,
): { chapterIndex: number; offset: number } | null {
  const byId = chapters.findIndex((chapter) => chapter.id === bookmark.chapterId);
  const chapterIndex = byId >= 0 ? byId : bookmark.chapterIndex;
  if (chapterIndex < 0 || chapterIndex >= chapters.length) return null;
  return { chapterIndex, offset: bookmark.offset };
}

export function bookmarksStorageKey(profileId = activeProfileId()): string {
  return `${BOOKMARKS_KEY_PREFIX}.${profileId || "default"}`;
}

const listeners = new Set<() => void>();

export function readBookmarkMap(profileId = activeProfileId()): BookmarkMap {
  try {
    const raw = localStorage.getItem(bookmarksStorageKey(profileId));
    return raw ? normalizeBookmarks(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function readBookmarks(bookId: string, profileId?: string): Bookmark[] {
  return readBookmarkMap(profileId)[bookId] ?? [];
}

function writeBookList(bookId: string, list: Bookmark[], profileId: string): boolean {
  const map = readBookmarkMap(profileId);
  if (list.length > 0) map[bookId] = sortBookmarks(list).slice(0, BOOKMARKS_PER_BOOK_MAX);
  else delete map[bookId];
  try {
    durableSetItem(bookmarksStorageKey(profileId), JSON.stringify(map));
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

function newId(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  return `bm-${random}`;
}

/** Saves a bookmark at a spot in a chapter file. Returns it, or null when it could not be kept. */
export function addBookmark(
  spot: { bookId: string; chapterId: string; chapterIndex: number; offset: number; note?: string },
  profileId = activeProfileId(),
): Bookmark | null {
  if (!validId(spot.bookId) || !validId(spot.chapterId)) return null;
  const list = readBookmarks(spot.bookId, profileId);
  if (list.length >= BOOKMARKS_PER_BOOK_MAX) return null;
  const now = Date.now();
  const bookmark: Bookmark = {
    id: newId(),
    bookId: spot.bookId,
    chapterId: spot.chapterId,
    chapterIndex: finite(spot.chapterIndex) ? Math.max(0, Math.floor(spot.chapterIndex)) : 0,
    offset: finite(spot.offset) ? Math.max(0, Math.floor(spot.offset)) : 0,
    note: cleanNote(spot.note),
    createdAt: now,
    updatedAt: now,
  };
  return writeBookList(spot.bookId, [...list, bookmark], profileId) ? bookmark : null;
}

export function updateBookmarkNote(
  bookId: string,
  id: string,
  note: string,
  profileId = activeProfileId(),
): boolean {
  const list = readBookmarks(bookId, profileId);
  const index = list.findIndex((item) => item.id === id);
  if (index < 0) return false;
  list[index] = { ...list[index], note: cleanNote(note), updatedAt: Date.now() };
  return writeBookList(bookId, list, profileId);
}

export function removeBookmark(bookId: string, id: string, profileId = activeProfileId()): boolean {
  const list = readBookmarks(bookId, profileId);
  const next = list.filter((item) => item.id !== id);
  if (next.length === list.length) return false;
  return writeBookList(bookId, next, profileId);
}

/**
 * Replaces one book's bookmarks; used by server sync, which hands over an already merged
 * list. Ids, notes and times are cleaned like stored ones.
 */
export function replaceBookmarks(
  bookId: string,
  list: readonly Bookmark[],
  profileId = activeProfileId(),
): boolean {
  const clean = normalizeBookmarks({ [bookId]: list })[bookId] ?? [];
  return writeBookList(bookId, clean, profileId);
}

export function subscribeBookmarks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
