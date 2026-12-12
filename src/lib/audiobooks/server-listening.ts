import { durableSetItem } from "@/lib/durable-store";
import { bookTimeOf } from "./audiobookshelf";
import { readBookProgress } from "./progress";
import { openedServerBooks, serverFor } from "./server-books";
import { isServerBookId } from "./server-ids";
import { audiobookServerProvider } from "./server-providers";
import { serverBookId, type AudiobookServer, type SessionPush } from "./servers";
import { dayKey, importListening, subscribeListeningFlush, type ListeningSlice } from "./stats";

/**
 * Listening time both ways with a book's server. Time heard here on a server book is sent
 * as a listening session (one per book per day on this device, sent again as it grows), and
 * sessions other devices recorded are added to this profile's stats once each. Sessions
 * carry this device's id, so its own never come back. Streaks and the daily goal are
 * Harbor's own and stay local; the server has nothing like them.
 */
export const SERVER_DEVICE_KEY = "harbor.audiobooks.server-device.v1";
export const SERVER_SESSIONS_PREFIX = "harbor.audiobooks.server-sessions.v1";
/** Pages of 50 sessions read per pull at most; the first pull after sign-in reads history. */
const MAX_PAGES = 20;
/** Sessions can keep growing for a while after they start, so they are re-read this long. */
const REOPEN_MS = 2 * 86_400_000;
const SEEN_MAX = 3000;

function uuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
    return crypto.randomUUID();
  const hex = () =>
    Math.floor(Math.random() * 0x10000)
      .toString(16)
      .padStart(4, "0");
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-a${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

/** This install's id at the server; durable, so a cleared WebView does not re-import itself. */
export function serverDeviceId(): string {
  try {
    const stored = localStorage.getItem(SERVER_DEVICE_KEY);
    if (stored) return stored;
  } catch {
    // Falls through to a new id.
  }
  const id = `harbor-${uuid()}`;
  try {
    durableSetItem(SERVER_DEVICE_KEY, id);
  } catch {
    // An id that cannot be kept still labels this session's pushes.
  }
  return id;
}

const open = new Map<string, SessionPush>();

function pushSlice(slice: ListeningSlice): void {
  if (!isServerBookId(slice.bookId)) return;
  const server = serverFor(slice.bookId, slice.profileId);
  const book = openedServerBooks.get(slice.bookId);
  const sessions = server ? audiobookServerProvider(server.kind).sessions : undefined;
  if (!server || server.signedOut || !book || !sessions) return;
  const saved = readBookProgress(slice.bookId, slice.profileId);
  const day = dayKey(slice.at);
  const key = `${slice.profileId}|${slice.bookId}|${day}`;
  const currentTime = saved ? bookTimeOf(book, saved) : 0;
  const session = open.get(key) ?? {
    id: uuid(),
    deviceId: serverDeviceId(),
    seconds: 0,
    startTime: Math.max(0, currentTime - slice.seconds),
    currentTime,
    startedAt: slice.at - slice.seconds * 1000,
    updatedAt: slice.at,
    day,
  };
  session.seconds += slice.seconds;
  session.currentTime = currentTime;
  // The server also moves its position to a session's `currentTime` unless its own is newer,
  // so the session is dated by the saved position it reports, never later.
  session.updatedAt = saved ? Math.min(slice.at, saved.updatedAt) : slice.at;
  open.set(key, session);
  // Without a saved position the server would hear "at 0"; the time waits for the next slice.
  if (!saved) return;
  void sessions.push(server, book, { ...session }).catch(() => {});
}

let watching = false;

export function watchServerListening(): void {
  if (watching) return;
  watching = true;
  subscribeListeningFlush(pushSlice);
}

type Seen = { watermark: number; sessions: Record<string, [seconds: number, updatedAt: number]> };

function seenKey(profileId: string, server: AudiobookServer): string {
  return `${SERVER_SESSIONS_PREFIX}.${profileId || "default"}.${server.id}`;
}

function readSeen(key: string): Seen {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as Seen | null;
    if (value && typeof value.watermark === "number" && value.sessions) return value;
  } catch {
    // Unreadable: start over, as after a first sign-in.
  }
  return { watermark: 0, sessions: {} };
}

/** Adds sessions other devices recorded since the last pull to this profile's stats. */
export async function importServerListening(
  server: AudiobookServer,
  profileId: string,
): Promise<number> {
  const api = audiobookServerProvider(server.kind).sessions;
  if (!api || server.signedOut) return 0;
  const key = seenKey(profileId, server);
  const seen = readSeen(key);
  const mine = serverDeviceId();
  let added = 0;
  let newest = seen.watermark;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const list = await api.list(server, page);
    for (const session of list) {
      newest = Math.max(newest, session.updatedAt);
      if (session.deviceId === mine) continue;
      const before = seen.sessions[session.id]?.[0] ?? 0;
      const delta = session.seconds - before;
      if (delta >= 1) {
        importListening(
          profileId,
          serverBookId(server, session.itemId),
          delta,
          session.day,
          session.updatedAt,
        );
        added += delta;
      }
      seen.sessions[session.id] = [Math.max(before, session.seconds), session.updatedAt];
    }
    const oldest = list.length > 0 ? list[list.length - 1].updatedAt : 0;
    if (list.length < 50 || oldest < seen.watermark - REOPEN_MS) break;
  }
  const ids = Object.keys(seen.sessions);
  if (ids.length > SEEN_MAX) {
    ids.sort((a, b) => seen.sessions[b][1] - seen.sessions[a][1]);
    for (const id of ids.slice(SEEN_MAX)) delete seen.sessions[id];
  }
  try {
    durableSetItem(key, JSON.stringify({ watermark: newest, sessions: seen.sessions }));
  } catch {
    // Storage is full; the stats write above most likely failed the same way.
  }
  return added;
}
