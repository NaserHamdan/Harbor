import { useSyncExternalStore } from "react";
import { TogetherClient, type RoomSnapshot } from "@/lib/together/client";
import type { SyncState } from "@/lib/together/protocol";
import {
  generateBookRoomCode,
  isBookRoomCode,
  normalizeBookRoomCode,
} from "@/lib/listen-together/room";
import {
  getBookModeState,
  playBook,
  playBookAt,
  seekBook,
  setBookSpeed,
  subscribeBookMode,
  toggleBook,
  type BookModeState,
} from "../book-mode/player";
import { chapterList } from "../book-mode/chapters";
import { loadAudiobook, rememberAudiobook } from "../library";
import {
  bookRefFromState,
  bookRoomActionFor,
  bookRoomShouldPublish,
  bookRoomState,
  isShareableBook,
  type BookRoomRef,
} from "./book-state";

/**
 * One Listen Together room for audiobooks at a time. The host's book mode is the room's
 * truth: guests follow it and their own transport buttons only move their own copy until
 * the host's next change. Kept outside React so the room outlives the dock.
 */

export type BookRoomError = "badCode" | "notShareable";

export type BookRoomStatus = {
  room: string | null;
  connecting: boolean;
  isHost: boolean;
  listeners: number;
  /** What the host is playing, as guests see it. */
  hostBook: BookRoomRef | null;
  /** The host is on a book this device cannot open (a local folder). */
  unavailable: boolean;
  error: BookRoomError | null;
  relayError: string | null;
};

export type BookRoomIdentity = {
  relayUrl: string;
  name: string;
  avatar?: string | null;
  color?: string | null;
};

const CLIENT_KEY = "harbor.audiobooks.together.clientId";
/** A playing host republishes this often so a guest that slipped is pulled back. */
const HEARTBEAT_MS = 15_000;

const IDLE: BookRoomStatus = {
  room: null,
  connecting: false,
  isHost: false,
  listeners: 0,
  hostBook: null,
  unavailable: false,
  error: null,
  relayError: null,
};

let status: BookRoomStatus = IDLE;
const listeners = new Set<() => void>();
let client: TogetherClient | null = null;
let clientOff: (() => void) | null = null;
let bookOff: (() => void) | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
let lastPublished: SyncState | null = null;
let lastApplied: string | null = null;
/** Set while a guest loads the host's book, so book-mode updates do not re-trigger it. */
let loading = false;
/** The chapter a guest loads paused: book mode always starts it playing, so it is paused on arrival. */
let pauseWhenLoaded: { bookId: string; chapterIndex: number } | null = null;

function update(patch: Partial<BookRoomStatus>): void {
  status = { ...status, ...patch };
  for (const listener of listeners) listener();
}

export function getBookRoomStatus(): BookRoomStatus {
  return status;
}

export function subscribeBookRoom(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBookRoom(): BookRoomStatus {
  return useSyncExternalStore(subscribeBookRoom, getBookRoomStatus, getBookRoomStatus);
}

function clientId(): string {
  try {
    let id = localStorage.getItem(CLIENT_KEY);
    if (!id) {
      id = randomId();
      localStorage.setItem(CLIENT_KEY, id);
    }
    return id;
  } catch {
    return randomId();
  }
}

function randomId(): string {
  const c = globalThis.crypto;
  if (c && "randomUUID" in c) return c.randomUUID();
  return `lb-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

/** Starts a room for the book that is playing. Only a LibriVox book can be shared. */
export function startBookRoom(identity: BookRoomIdentity): boolean {
  const book = getBookModeState().book;
  if (!book || !isShareableBook(book.id)) {
    update({ error: "notShareable" });
    return false;
  }
  enter(generateBookRoomCode(), identity);
  return true;
}

export function joinBookRoom(input: string, identity: BookRoomIdentity): boolean {
  const code = normalizeBookRoomCode(input);
  if (!isBookRoomCode(code)) {
    update({ error: "badCode" });
    return false;
  }
  enter(code, identity);
  return true;
}

export function leaveBookRoom(): void {
  clientOff?.();
  clientOff = null;
  bookOff?.();
  bookOff = null;
  if (heartbeat) clearInterval(heartbeat);
  heartbeat = null;
  client?.leave();
  client = null;
  lastPublished = null;
  lastApplied = null;
  loading = false;
  pauseWhenLoaded = null;
  status = IDLE;
  for (const listener of listeners) listener();
}

function enter(code: string, identity: BookRoomIdentity): void {
  leaveBookRoom();
  const id = clientId();
  const next = new TogetherClient(
    identity.relayUrl,
    id,
    identity.name,
    identity.avatar ?? null,
    identity.color ?? null,
  );
  client = next;
  clientOff = next.on((event) => {
    if (client !== next) return;
    if (event.kind === "snapshot") onSnapshot(event.snapshot, id);
  });
  bookOff = subscribeBookMode(() => onBookMode(id));
  heartbeat = setInterval(() => {
    if (status.isHost && getBookModeState().phase === "playing") publish(id, true);
  }, HEARTBEAT_MS);
  update({ ...IDLE, room: code, connecting: true });
  next.join(code);
}

function onSnapshot(snapshot: RoomSnapshot, id: string): void {
  const joined = snapshot.state === "joined";
  const isHost = joined && snapshot.hostClientId === id;
  const hostBook = bookRefFromState(snapshot.syncState);
  const wasHost = status.isHost;
  update({
    connecting: snapshot.state === "connecting",
    isHost,
    listeners: snapshot.participants?.length ?? 0,
    hostBook: isHost ? null : hostBook,
    unavailable: !isHost && !!snapshot.syncState && !hostBook,
    relayError: snapshot.state === "error" ? snapshot.lastError : null,
  });
  if (isHost) {
    if (!wasHost) lastPublished = null;
    publish(id, false);
    return;
  }
  if (joined) follow(snapshot.syncState, id);
}

function onBookMode(id: string): void {
  const state = getBookModeState();
  const target = pauseWhenLoaded;
  if (
    target &&
    state.phase === "playing" &&
    state.book?.id === target.bookId &&
    state.chapterIndex === target.chapterIndex
  ) {
    pauseWhenLoaded = null;
    toggleBook();
    return;
  }
  if (status.isHost) publish(id, false);
}

function publish(id: string, force: boolean): void {
  if (!client) return;
  const mode = getBookModeState();
  if (mode.phase === "loading") return;
  const now = Date.now();
  const snapshot = client.getSnapshot();
  const next = bookRoomState(sourceOf(mode), id, snapshot.hostClientId, now);
  if (!force && !bookRoomShouldPublish(lastPublished, next, now)) return;
  lastPublished = next;
  client.publishState(next);
}

function sourceOf(mode: BookModeState) {
  const chapter = mode.book ? chapterList(mode.book)[mode.chapterIndex] : null;
  return {
    book: mode.book
      ? {
          id: mode.book.id,
          title: mode.book.title,
          authors: mode.book.authors,
          cover: mode.book.cover,
        }
      : null,
    chapterIndex: mode.chapterIndex,
    chapterId: chapter?.id ?? "",
    position: mode.position,
    playing: mode.phase === "playing",
    speed: mode.speed,
  };
}

/** Applies the host's state once per published change; a guest's own taps then stand. */
function follow(state: SyncState | null, id: string): void {
  if (!state || state.updatedBy === id || loading) return;
  const key = `${state.updatedBy}:${state.updatedAt}`;
  if (key === lastApplied) return;
  lastApplied = key;
  // A speed change or a seek settles at once, so the next difference is applied too.
  for (let step = 0; step < 3; step += 1) if (!applyStep(state)) return;
}

/** Applies one difference from the host; true when book mode is already caught up with it. */
function applyStep(state: SyncState): boolean {
  const mode = getBookModeState();
  const action = bookRoomActionFor(
    state,
    {
      bookId: mode.book?.id ?? null,
      chapterIndex: mode.chapterIndex,
      position: mode.position,
      playing: mode.phase === "playing" || mode.phase === "loading",
      speed: mode.speed,
    },
    Date.now(),
  );
  switch (action.kind) {
    case "load":
      void loadHostBook(action.ref, action.offset, action.playing, action.speed);
      return false;
    case "chapter": {
      const bookId = mode.book?.id;
      pauseWhenLoaded =
        !action.playing && bookId ? { bookId, chapterIndex: action.chapterIndex } : null;
      playBookAt(action.chapterIndex, action.offset);
      return false;
    }
    case "speed":
      setBookSpeed(action.speed);
      return true;
    case "seek":
      seekBook(action.position);
      return true;
    case "play":
    case "pause":
      toggleBook();
      return false;
    default:
      return false;
  }
}

async function loadHostBook(
  ref: BookRoomRef,
  offset: number,
  playing: boolean,
  speed: number,
): Promise<void> {
  loading = true;
  try {
    const book = await loadAudiobook(ref.bookId);
    if (!book || !client) return;
    rememberAudiobook(book);
    pauseWhenLoaded = playing ? null : { bookId: book.id, chapterIndex: ref.chapterIndex };
    await playBook(book, { chapterIndex: ref.chapterIndex, offset });
    if (Math.abs(getBookModeState().speed - speed) > 0.001) setBookSpeed(speed);
  } catch {
    update({ unavailable: true });
  } finally {
    loading = false;
  }
}
