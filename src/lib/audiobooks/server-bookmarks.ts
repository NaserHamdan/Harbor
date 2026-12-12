import { durableSetItem } from "@/lib/durable-store";
import { bookTimeOf, spotAtBookTime } from "./audiobookshelf";
import {
  cleanNote,
  readBookmarks,
  replaceBookmarks,
  subscribeBookmarks,
  type Bookmark,
} from "./bookmarks";
import { openedServerBooks, serverFor } from "./server-books";
import { audiobookServerProvider } from "./server-providers";
import type { AudiobookServer, ServerBookmark } from "./servers";
import type { Audiobook } from "./types";

/**
 * Two-way bookmark sync with a book's server. The server knows a bookmark only by its
 * book-wide second and a title, so the note becomes the title (or the time, when there is
 * no note) and bookmarks match by the whole second. What both sides held after the last
 * sync is kept per book, so a bookmark missing on one side reads as deleted there rather
 * than new on the other.
 */
export type SyncedBookmark = { time: number; title: string };
type BaseMap = Record<string, SyncedBookmark[]>;

export const SERVER_BOOKMARKS_PREFIX = "harbor.audiobooks.server-bookmarks.v1";
const SYNC_DELAY_MS = 1500;

/** `1:02:03` or `2:03`: the title a bookmark without a note gets at the server. */
export function clockTitle(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = String(whole % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

function titleFor(note: string, time: number): string {
  return note.trim() || clockTitle(time);
}

function noteFor(title: string, time: number): string {
  const trimmed = title.trim();
  return trimmed === clockTitle(time) ? "" : cleanNote(trimmed);
}

export type BookmarkPlan = {
  local: Bookmark[];
  localChanged: boolean;
  add: SyncedBookmark[];
  update: SyncedBookmark[];
  /** Exact server times to delete. */
  remove: number[];
  base: SyncedBookmark[];
};

/** The three-way merge of local, server and last-synced bookmarks for one book. */
export function planBookmarkSync(
  book: Audiobook,
  local: readonly Bookmark[],
  remote: readonly ServerBookmark[],
  base: readonly SyncedBookmark[],
  now = Date.now(),
): BookmarkPlan {
  const L = new Map<number, Bookmark>();
  // Two local bookmarks in the same second: the server can hold one, the other stays local.
  const extras: Bookmark[] = [];
  for (const bookmark of local) {
    const key = Math.round(bookTimeOf(book, bookmark));
    if (L.has(key)) extras.push(bookmark);
    else L.set(key, bookmark);
  }
  const R = new Map<number, ServerBookmark>();
  for (const bookmark of remote) R.set(Math.round(bookmark.time), bookmark);
  const B = new Map<number, SyncedBookmark>();
  for (const bookmark of base) B.set(Math.round(bookmark.time), bookmark);

  const plan: BookmarkPlan = {
    local: [...extras],
    localChanged: false,
    add: [],
    update: [],
    remove: [],
    base: [],
  };
  for (const key of new Set([...L.keys(), ...R.keys(), ...B.keys()])) {
    const mine = L.get(key);
    const theirs = R.get(key);
    const before = B.get(key);
    if (mine && theirs) {
      const mineTitle = titleFor(mine.note, key);
      let title = theirs.title;
      if (mineTitle !== theirs.title) {
        if (before && theirs.title !== before.title) {
          // Renamed at the server since the last sync: the server's title wins.
          const note = noteFor(theirs.title, key);
          plan.local.push({ ...mine, note, updatedAt: now });
          plan.localChanged = true;
          plan.base.push({ time: key, title });
          continue;
        }
        title = mineTitle;
        plan.update.push({ time: theirs.time, title });
      }
      plan.local.push(mine);
      plan.base.push({ time: key, title });
    } else if (mine) {
      if (before) {
        plan.localChanged = true;
        continue;
      }
      const title = titleFor(mine.note, key);
      plan.local.push(mine);
      plan.add.push({ time: key, title });
      plan.base.push({ time: key, title });
    } else if (theirs) {
      if (before) {
        plan.remove.push(theirs.time);
        continue;
      }
      const spot = spotAtBookTime(book, theirs.time);
      if (!spot) continue;
      plan.local.push({
        id: `bm-server-${key}`,
        bookId: book.id,
        ...spot,
        offset: Math.floor(spot.offset),
        note: noteFor(theirs.title, theirs.time),
        createdAt: theirs.createdAt || now,
        updatedAt: now,
      });
      plan.localChanged = true;
      plan.base.push({ time: key, title: theirs.title });
    }
  }
  return plan;
}

function baseKey(profileId: string): string {
  return `${SERVER_BOOKMARKS_PREFIX}.${profileId || "default"}`;
}

function readBase(profileId: string): BaseMap {
  try {
    const value = JSON.parse(localStorage.getItem(baseKey(profileId)) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as BaseMap) : {};
  } catch {
    return {};
  }
}

function writeBase(profileId: string, bookId: string, list: SyncedBookmark[]): void {
  const map = readBase(profileId);
  if (list.length > 0) map[bookId] = list;
  else delete map[bookId];
  try {
    durableSetItem(baseKey(profileId), JSON.stringify(map));
  } catch {
    // The next sync merges again from the older base; nothing is lost.
  }
}

let applying = false;
const running = new Map<string, Promise<void>>();

/** Merges one book's bookmarks with its server; a sync already running for it is joined. */
export function syncServerBookmarks(
  server: AudiobookServer,
  book: Audiobook,
  profileId: string,
): Promise<void> {
  const api = audiobookServerProvider(server.kind).bookmarks;
  if (!api || server.signedOut) return Promise.resolve();
  const key = `${profileId}|${book.id}`;
  const current = running.get(key);
  if (current) return current;
  const work = (async () => {
    const remote = (await api.list(server)).filter(
      (bookmark) => bookmark.itemId === book.sourceBookId,
    );
    const plan = planBookmarkSync(
      book,
      readBookmarks(book.id, profileId),
      remote,
      readBase(profileId)[book.id] ?? [],
    );
    if (plan.localChanged) {
      applying = true;
      try {
        replaceBookmarks(book.id, plan.local, profileId);
      } finally {
        applying = false;
      }
    }
    for (const entry of plan.add) await api.add(server, book.sourceBookId, entry.time, entry.title);
    for (const entry of plan.update)
      await api.update(server, book.sourceBookId, entry.time, entry.title);
    for (const time of plan.remove) await api.remove(server, book.sourceBookId, time);
    // Written only once every server change went through, so a failed one is retried.
    writeBase(profileId, book.id, plan.base);
  })().finally(() => running.delete(key));
  running.set(key, work);
  return work;
}

let watching = false;
let timer: ReturnType<typeof setTimeout> | null = null;

/** Sends local bookmark changes to the server of every server book opened this session. */
export function watchServerBookmarks(): void {
  if (watching) return;
  watching = true;
  subscribeBookmarks(() => {
    if (applying) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      for (const book of openedServerBooks.values()) {
        const server = serverFor(book.id);
        if (server) void syncServerBookmarks(server, book, server.profileId).catch(() => {});
      }
    }, SYNC_DELAY_MS);
  });
}
