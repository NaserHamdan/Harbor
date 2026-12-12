import { activeProfileId } from "@/lib/active-profile-id";
import {
  mergeProgress,
  readBookProgressMap,
  replaceBookProgressMap,
  type BookProgress,
} from "./progress";
import { subscribeBookProgressPush } from "./progress-sync";
import { openedServerBooks, serverFor } from "./server-books";
import { syncServerBookmarks, watchServerBookmarks } from "./server-bookmarks";
import { audiobookServerProvider } from "./server-providers";
import { importServerListening, watchServerListening } from "./server-listening";
import { listAudiobookServers, parseServerBookId, serverBookId } from "./servers";
import type { Audiobook } from "./types";

/**
 * Two-way sync with a book's own server. Opening a book pulls the server's position;
 * every position queued for the account (pause, chapter change, finish, close, or once a
 * minute while playing) is pushed. Both sides keep the newest `updatedAt`, as `mergeProgress`
 * does for the account, and a pulled position is never pushed back. Bookmarks
 * (server-bookmarks.ts) and listening time (server-listening.ts) ride along.
 */

/** Pulls of every server's list run at most this often. */
export const SERVER_PULL_INTERVAL_MS = 5 * 60_000;
/** Books another device moved are looked up at most this many per pull. */
const PULL_LOOKUPS = 12;
let wired = false;
let lastPullAt = -Infinity;
let pulling: Promise<Audiobook[]> | null = null;

function mergeOne(remote: BookProgress | null, profileId: string): void {
  if (!remote) return;
  const map = readBookProgressMap(profileId);
  const mine = map[remote.bookId];
  if (mine && mine.updatedAt >= remote.updatedAt) return;
  const incoming = { ...remote, speed: mine?.speed ?? remote.speed };
  replaceBookProgressMap(mergeProgress(map, { [remote.bookId]: incoming }), profileId);
}

function push(entry: BookProgress, profileId: string | undefined): void {
  const server = serverFor(entry.bookId, profileId || activeProfileId());
  const book = openedServerBooks.get(entry.bookId);
  if (!server || server.signedOut || !book) return;
  // A failed push is retried by the next save; the server keeps its older position meanwhile.
  void audiobookServerProvider(server.kind)
    .pushProgress(server, book, entry)
    .catch(() => {});
}

function wire(): void {
  if (wired) return;
  wired = true;
  subscribeBookProgressPush(push);
  watchServerBookmarks();
  watchServerListening();
}

/** A server book with its chapters, after taking the server's position when it is newer. */
export async function serverAudiobookDetail(bookId: string): Promise<Audiobook | null> {
  wire();
  const profileId = activeProfileId();
  const parsed = parseServerBookId(bookId);
  const server = serverFor(bookId, profileId);
  if (!parsed || !server) return null;
  const provider = audiobookServerProvider(server.kind);
  const book = await provider.detail(server, parsed.itemId);
  if (!book) return null;
  openedServerBooks.set(book.id, book);
  // The book still opens when the position cannot be read; the local one is used.
  await provider
    .progress(server, book)
    .then((remote) => mergeOne(remote, profileId))
    .catch(() => {});
  await syncServerBookmarks(server, book, profileId).catch(() => {});
  return book;
}

/**
 * Looks at every signed-in server's positions and loads the books another device moved
 * since this one last heard, so Continue Listening follows the listener between devices.
 * Returns the books it loaded, for the caller to remember.
 */
export function pullServerProgress(now = Date.now(), force = false): Promise<Audiobook[]> {
  if (pulling) return pulling;
  if (!force && now - lastPullAt < SERVER_PULL_INTERVAL_MS) return Promise.resolve([]);
  lastPullAt = now;
  const profileId = activeProfileId();
  const servers = listAudiobookServers(profileId).filter((server) => !server.signedOut);
  pulling = Promise.all(
    servers.map(async (server) => {
      await importServerListening(server, profileId).catch(() => {});
      const list = await audiobookServerProvider(server.kind)
        .progressList(server)
        .catch(() => []);
      const local = readBookProgressMap(profileId);
      const stale = list
        .filter((entry) => {
          const mine = local[serverBookId(server, entry.itemId)];
          return !mine || mine.updatedAt < entry.updatedAt;
        })
        .slice(0, PULL_LOOKUPS);
      const books = await Promise.all(
        stale.map((entry) =>
          serverAudiobookDetail(serverBookId(server, entry.itemId)).catch(() => null),
        ),
      );
      return books.filter((book): book is Audiobook => !!book);
    }),
  )
    .then((lists) => lists.flat())
    .finally(() => {
      pulling = null;
    });
  return pulling;
}
