import type { SyncState } from "@/lib/together/protocol";

/**
 * Listen Together for audiobooks rides the relay's generic room state, the same message
 * watch and music rooms use, so a book room needs nothing new from the relay. A book is
 * packed into the fields the relay already validates:
 *
 * - `mediaId` is `book<US><bookId>`; the unit separator cannot occur in the prefix.
 * - `episode` is `{ season: 0, episode: chapterIndex }`, so the relay treats a chapter
 *   change as a state change and stores it at once.
 * - `mediaTitle` is JSON with the title, the authors and the chapter id.
 * - `positionSeconds` is seconds into the chapter file, as book mode counts it.
 */

const UNIT = String.fromCharCode(31);
const BOOK_PREFIX = "book";
/** Relay limit on `mediaId` (worker.js handleState and handleInvite). */
const MEDIA_ID_MAX = 256;

/** Past this a guest is somewhere else in the chapter, not drifting. */
export const BOOK_DRIFT_SECONDS = 3;

export type BookRoomRef = {
  bookId: string;
  chapterIndex: number;
  chapterId: string;
  title: string;
  authors: string[];
  cover: string | null;
};

export type BookRoomLocal = {
  bookId: string | null;
  chapterIndex: number;
  position: number;
  playing: boolean;
  speed: number;
};

export type BookRoomAction =
  | { kind: "none" }
  | { kind: "unavailable" }
  | { kind: "load"; ref: BookRoomRef; offset: number; playing: boolean; speed: number }
  | { kind: "chapter"; chapterIndex: number; offset: number; playing: boolean }
  | { kind: "seek"; position: number }
  | { kind: "play" }
  | { kind: "pause" }
  | { kind: "speed"; speed: number };

/**
 * Books a guest can open on their own device. LibriVox books are public, so every guest
 * can load the same files. A local folder lives on the host's disk only; an Audiobookshelf
 * book would need the guest signed in to the same server, which is not handled yet.
 */
export function isShareableBook(bookId: string | null | undefined): boolean {
  return typeof bookId === "string" && bookId.startsWith("librivox:");
}

export function packBookMediaId(bookId: string): string | null {
  const packed = `${BOOK_PREFIX}${UNIT}${bookId}`;
  return bookId && packed.length <= MEDIA_ID_MAX ? packed : null;
}

export function unpackBookMediaId(mediaId: string | null | undefined): string | null {
  if (!mediaId) return null;
  const head = `${BOOK_PREFIX}${UNIT}`;
  if (!mediaId.startsWith(head)) return null;
  const bookId = mediaId.slice(head.length);
  return bookId || null;
}

export type BookRoomSource = {
  book: { id: string; title: string; authors: string[]; cover?: string } | null;
  chapterIndex: number;
  chapterId: string;
  position: number;
  playing: boolean;
  speed: number;
};

/**
 * The room state a host publishes. A book guests cannot open goes out with no media, so
 * the room stays together and guests see the host is on something they do not have.
 */
export function bookRoomState(
  source: BookRoomSource,
  clientId: string,
  hostClientId: string | null,
  now: number,
): SyncState {
  const book = source.book;
  const mediaId = book && isShareableBook(book.id) ? packBookMediaId(book.id) : null;
  return {
    mediaId,
    mediaTitle:
      book && mediaId
        ? JSON.stringify({ t: book.title, a: book.authors.slice(0, 6), c: source.chapterId })
        : null,
    episode: mediaId ? { season: 0, episode: Math.max(0, source.chapterIndex) } : null,
    posterUrl: (mediaId && book?.cover) || null,
    positionSeconds: mediaId ? Math.max(0, finiteOr(source.position, 0)) : 0,
    playing: !!mediaId && source.playing,
    speed: finiteOr(source.speed, 1),
    hostOnly: true,
    updatedAt: now,
    updatedBy: clientId,
    hostClientId,
  };
}

export function bookRefFromState(state: SyncState | null): BookRoomRef | null {
  const bookId = unpackBookMediaId(state?.mediaId);
  if (!state || !bookId) return null;
  const chapterIndex = state.episode?.episode;
  if (typeof chapterIndex !== "number" || !Number.isInteger(chapterIndex) || chapterIndex < 0)
    return null;
  let title = "";
  let authors: string[] = [];
  let chapterId = "";
  try {
    const parsed: unknown = JSON.parse(state.mediaTitle ?? "");
    if (parsed && typeof parsed === "object") {
      const body = parsed as { t?: unknown; a?: unknown; c?: unknown };
      if (typeof body.t === "string") title = body.t;
      if (Array.isArray(body.a)) authors = body.a.filter((a): a is string => typeof a === "string");
      if (typeof body.c === "string") chapterId = body.c;
    }
  } catch {
    // A missing or foreign title still leaves the book id and chapter, which is enough.
  }
  return { bookId, chapterIndex, chapterId, title, authors, cover: state.posterUrl ?? null };
}

/** Where the host is now: the published position moved on by the time since it was sent. */
export function bookRoomPosition(state: SyncState, now: number): number {
  const elapsed = state.playing ? Math.max(0, now - state.updatedAt) / 1000 : 0;
  return state.positionSeconds + elapsed * finiteOr(state.speed ?? 1, 1);
}

/** What a guest does with the host's latest state. The caller owns every side effect. */
export function bookRoomActionFor(
  state: SyncState | null,
  local: BookRoomLocal,
  now: number,
): BookRoomAction {
  if (!state) return { kind: "none" };
  const ref = bookRefFromState(state);
  if (!ref) return state.mediaId ? { kind: "none" } : { kind: "unavailable" };
  const position = bookRoomPosition(state, now);
  const speed = finiteOr(state.speed ?? 1, 1);
  if (local.bookId !== ref.bookId)
    return { kind: "load", ref, offset: position, playing: state.playing, speed };
  if (local.chapterIndex !== ref.chapterIndex)
    return {
      kind: "chapter",
      chapterIndex: ref.chapterIndex,
      offset: position,
      playing: state.playing,
    };
  if (Math.abs(local.speed - speed) > 0.001) return { kind: "speed", speed };
  if (Math.abs(local.position - position) > BOOK_DRIFT_SECONDS) return { kind: "seek", position };
  if (state.playing && !local.playing) return { kind: "play" };
  if (!state.playing && local.playing) return { kind: "pause" };
  return { kind: "none" };
}

/**
 * A host republishes when a guest would notice: another book or chapter, play or pause,
 * speed, or a jump. Position on its own advances at both ends and is not a change.
 */
export function bookRoomShouldPublish(
  previous: SyncState | null,
  next: SyncState,
  now: number,
): boolean {
  if (!previous) return true;
  if (previous.mediaId !== next.mediaId) return true;
  if (previous.episode?.episode !== next.episode?.episode) return true;
  if (previous.playing !== next.playing) return true;
  if ((previous.speed ?? 1) !== (next.speed ?? 1)) return true;
  return Math.abs(bookRoomPosition(previous, now) - next.positionSeconds) > BOOK_DRIFT_SECONDS;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}
