import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as rooms from "@/lib/listen-together/room";
import * as bookState from "@/lib/audiobooks/together/book-state";
import {
  bookRecap,
  cleanRecapSummary,
  RECAP_MIN_AWAY_MS,
  RECAP_REPLAY_SECONDS,
  RECAP_SUMMARY_MAX,
} from "@/lib/audiobooks/recap";
import type { BookProgress } from "@/lib/audiobooks/progress";
import type { SyncState } from "@/lib/together/protocol";

const {
  bookRefFromState,
  bookRoomActionFor,
  bookRoomShouldPublish,
  bookRoomState,
  isShareableBook,
  packBookMediaId,
  unpackBookMediaId,
  BOOK_DRIFT_SECONDS,
} = bookState;

const book = {
  id: "librivox:42",
  title: "The Book",
  authors: ["Ann Author"],
  cover: "https://archive.org/cover.jpg",
};

function hostState(patch: Partial<Parameters<typeof bookRoomState>[0]> = {}, now = 1_000) {
  return bookRoomState(
    {
      book,
      chapterIndex: 2,
      chapterId: "s3",
      position: 40,
      playing: true,
      speed: 1,
      ...patch,
    },
    "host",
    "host",
    now,
  );
}

test("book room codes never parse as listen or watch codes", () => {
  for (let i = 0; i < 200; i += 1) {
    const code = rooms.generateBookRoomCode();
    assert.equal(rooms.isBookRoomCode(code), true, code);
    assert.equal(rooms.isListenRoomCode(code), false, code);
    assert.equal(rooms.isWatchRoomCode(code), false, code);
    assert.equal(rooms.isBookRoomCode(rooms.generateListenRoomCode()), false);
  }
  assert.equal(rooms.normalizeBookRoomCode("lb-abc 234"), "LBABC234");
  assert.equal(rooms.normalizeBookRoomCode("abc234"), "LBABC234");
  assert.equal(rooms.isBookRoomCode("LBABC"), false);
});

test("a book packs into the relay's state fields and back", () => {
  const state = hostState();
  assert.equal(state.mediaId, packBookMediaId(book.id));
  assert.equal(unpackBookMediaId(state.mediaId), book.id);
  assert.deepEqual(state.episode, { season: 0, episode: 2 });
  assert.equal(state.hostOnly, true);
  assert.deepEqual(bookRefFromState(state), {
    bookId: book.id,
    chapterIndex: 2,
    chapterId: "s3",
    title: "The Book",
    authors: ["Ann Author"],
    cover: book.cover,
  });
  assert.equal(unpackBookMediaId("\u001ftrack-1"), null, "a music state is not a book");
  assert.equal(packBookMediaId("x".repeat(300)), null, "too long for the relay");
});

test("only LibriVox books are shared; a local book goes out without media", () => {
  assert.equal(isShareableBook("librivox:1"), true);
  assert.equal(isShareableBook("local:abc"), false);
  assert.equal(isShareableBook(null), false);
  const local = hostState({ book: { ...book, id: "local:abc" } });
  assert.equal(local.mediaId, null);
  assert.equal(local.mediaTitle, null);
  assert.equal(local.posterUrl, null);
  assert.equal(local.playing, false);
  assert.deepEqual(bookRoomActionFor(local, idle(), 1_000), { kind: "unavailable" });
});

function idle() {
  return { bookId: null, chapterIndex: 0, position: 0, playing: false, speed: 1 };
}

test("a guest loads the book, then follows chapter, speed, drift and transport", () => {
  const state = hostState({}, 1_000);
  const load = bookRoomActionFor(state, idle(), 3_000);
  assert.equal(load.kind, "load");
  if (load.kind === "load") {
    assert.equal(load.offset, 42, "moved on by the two seconds since it was sent");
    assert.equal(load.playing, true);
  }
  const here = { bookId: book.id, chapterIndex: 2, position: 40, playing: true, speed: 1 };
  assert.deepEqual(bookRoomActionFor(state, { ...here, chapterIndex: 1 }, 1_000), {
    kind: "chapter",
    chapterIndex: 2,
    offset: 40,
    playing: true,
  });
  assert.deepEqual(bookRoomActionFor(state, { ...here, speed: 1.5 }, 1_000), {
    kind: "speed",
    speed: 1,
  });
  assert.deepEqual(bookRoomActionFor(state, { ...here, position: 10 }, 1_000), {
    kind: "seek",
    position: 40,
  });
  assert.deepEqual(
    bookRoomActionFor(state, { ...here, position: 40 + BOOK_DRIFT_SECONDS - 1 }, 1_000),
    { kind: "none" },
    "small drift is left alone",
  );
  assert.deepEqual(bookRoomActionFor(state, { ...here, playing: false }, 1_000), {
    kind: "play",
  });
  const paused = hostState({ playing: false }, 1_000);
  assert.deepEqual(bookRoomActionFor(paused, here, 9_000), { kind: "pause" });
  assert.deepEqual(bookRoomActionFor(null, here, 0), { kind: "none" });
});

test("a host republishes only what a guest would notice", () => {
  const first = hostState({}, 0);
  assert.equal(bookRoomShouldPublish(null, first, 0), true);
  assert.equal(
    bookRoomShouldPublish(first, hostState({ position: 50 }, 10_000), 10_000),
    false,
    "position advancing with time is not a change",
  );
  assert.equal(bookRoomShouldPublish(first, hostState({ position: 200 }, 10_000), 10_000), true);
  assert.equal(bookRoomShouldPublish(first, hostState({ chapterIndex: 3 }, 0), 0), true);
  assert.equal(bookRoomShouldPublish(first, hostState({ playing: false }, 0), 0), true);
  assert.equal(bookRoomShouldPublish(first, hostState({ speed: 1.25 }, 0), 0), true);
});

const DAY = 24 * 60 * 60 * 1000;
const chapters = [
  { id: "s1", title: "One" },
  { id: "s2", title: "Two" },
];

function saved(patch: Partial<BookProgress> = {}): BookProgress {
  return {
    bookId: book.id,
    chapterId: "s2",
    chapterIndex: 1,
    offset: 300,
    percent: 0.5,
    speed: 1,
    finished: false,
    updatedAt: 0,
    ...patch,
  };
}

test("the recap shows after a day away and replays the last minutes of the chapter", () => {
  assert.equal(bookRecap(chapters, saved(), RECAP_MIN_AWAY_MS - 1), null, "too soon");
  assert.deepEqual(bookRecap(chapters, saved(), 3 * DAY), {
    chapterIndex: 1,
    chapterTitle: "Two",
    lastListenedAt: 0,
    replayFrom: { chapterIndex: 1, offset: 300 - RECAP_REPLAY_SECONDS },
  });
  assert.equal(
    bookRecap(chapters, saved({ offset: 30 }), 3 * DAY)?.replayFrom.offset,
    0,
    "stays inside the chapter",
  );
  assert.equal(bookRecap(chapters, saved({ finished: true }), 3 * DAY), null);
  assert.equal(bookRecap(chapters, null, 3 * DAY), null);
  assert.equal(
    bookRecap(chapters, saved({ chapterIndex: 0, chapterId: "s1", offset: 5 }), 3 * DAY),
    null,
    "nothing heard yet",
  );
  assert.equal(
    bookRecap(chapters, saved({ chapterId: "gone", chapterIndex: 9 }), 3 * DAY)?.chapterIndex,
    1,
    "a vanished chapter id falls back to the clamped index",
  );
});

test("a summarizer's answer is trimmed to readable plain text", () => {
  assert.equal(cleanRecapSummary("  Ahab   hunts\nthe whale. "), "Ahab hunts the whale.");
  assert.equal(cleanRecapSummary(""), null);
  assert.equal(cleanRecapSummary(42), null);
  assert.equal(cleanRecapSummary("x".repeat(5000))?.length, RECAP_SUMMARY_MAX);
});

function evaluate(file: string, mocks: Record<string, unknown>) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports: Record<string, any> = {};
  const require = (name: string) => {
    if (!(name in mocks)) throw new Error(`Unexpected import ${name}`);
    return mocks[name];
  };
  new Function("require", "exports", js)(require, exports);
  return exports;
}

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function bookRoom(t: { mock: { timers: { enable: (o: { apis: string[] }) => void } } }) {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const calls: Array<[string, ...unknown[]]> = [];
  const published: SyncState[] = [];
  const bookListeners = new Set<() => void>();
  let mode: any = {
    book: null,
    chapterIndex: 0,
    phase: "idle",
    position: 0,
    duration: 0,
    speed: 1,
  };
  const setMode = (patch: Record<string, unknown>) => {
    mode = { ...mode, ...patch };
    for (const listener of bookListeners) listener();
  };
  const clients: any[] = [];
  class FakeClient {
    listener: ((event: unknown) => void) | null = null;
    snapshot: any = { state: "connecting", participants: [], syncState: null, hostClientId: null };
    joined: string | null = null;
    id: string;
    constructor(_url: string, id: string) {
      this.id = id;
      clients.push(this);
    }
    on(listener: (event: unknown) => void) {
      this.listener = listener;
      return () => (this.listener = null);
    }
    getSnapshot() {
      return this.snapshot;
    }
    join(code: string) {
      this.joined = code;
    }
    leave() {
      calls.push(["leave"]);
    }
    publishState(state: SyncState) {
      published.push(state);
    }
    emit(patch: Record<string, unknown>) {
      this.snapshot = { ...this.snapshot, ...patch };
      this.listener?.({ kind: "snapshot", snapshot: this.snapshot });
    }
  }
  const fullBook = {
    ...book,
    chapters: [
      { id: "s1", index: 0, title: "One", streamUrl: "https://a/1.mp3" },
      { id: "s2", index: 1, title: "Two", streamUrl: "https://a/2.mp3" },
      { id: "s3", index: 2, title: "Three", streamUrl: "https://a/3.mp3" },
    ],
  };
  const chaptersModule = evaluate("lib/audiobooks/book-mode/chapters.ts", {});
  const store = evaluate("lib/audiobooks/together/book-room.ts", {
    react: { useSyncExternalStore: () => null },
    "@/lib/together/client": { TogetherClient: FakeClient },
    "@/lib/listen-together/room": rooms,
    "../book-mode/player": {
      getBookModeState: () => mode,
      subscribeBookMode: (listener: () => void) => {
        bookListeners.add(listener);
        return () => bookListeners.delete(listener);
      },
      playBook: async (target: unknown, start: unknown) => {
        calls.push(["playBook", (target as { id: string }).id, start]);
        const { chapterIndex, offset } = start as { chapterIndex: number; offset: number };
        setMode({ book: target, chapterIndex, position: offset, phase: "loading" });
      },
      playBookAt: (index: number, offset: number) => calls.push(["playBookAt", index, offset]),
      seekBook: (position: number) => {
        calls.push(["seekBook", position]);
        setMode({ position });
      },
      setBookSpeed: (speed: number) => {
        calls.push(["setBookSpeed", speed]);
        setMode({ speed });
      },
      toggleBook: () => calls.push(["toggleBook"]),
    },
    "../book-mode/chapters": chaptersModule,
    "../library": {
      loadAudiobook: async (id: string) => (id === book.id ? fullBook : null),
      rememberAudiobook: () => {},
    },
    "./book-state": bookState,
  });
  return {
    store,
    calls,
    published,
    setMode,
    fullBook,
    client: () => clients.at(-1) as FakeClient,
    identity: { relayUrl: "wss://relay", name: "Me" },
  };
}

test("a host can share only a LibriVox book and publishes its changes", (t) => {
  const room = bookRoom(t);
  assert.equal(room.store.startBookRoom(room.identity), false, "nothing is playing");
  assert.equal(room.store.getBookRoomStatus().error, "notShareable");
  room.setMode({ book: { ...room.fullBook, id: "local:x" }, phase: "playing" });
  assert.equal(room.store.startBookRoom(room.identity), false, "a local folder book");

  room.setMode({ book: room.fullBook, chapterIndex: 1, position: 12, phase: "playing" });
  assert.equal(room.store.startBookRoom(room.identity), true);
  const code = room.client().joined!;
  assert.equal(rooms.isBookRoomCode(code), true);
  const id = room.client().id;
  room.client().emit({ state: "joined", hostClientId: id, participants: [{ id }] });
  assert.equal(room.store.getBookRoomStatus().isHost, true);
  assert.equal(room.published.length, 1);
  assert.equal(room.published[0].episode?.episode, 1);

  room.setMode({ position: 12.5 });
  assert.equal(room.published.length, 1, "time passing is not republished");
  room.setMode({ phase: "paused" });
  assert.equal(room.published.length, 2);
  assert.equal(room.published[1].playing, false);

  room.store.leaveBookRoom();
  assert.deepEqual(room.calls.at(-1), ["leave"]);
  assert.equal(room.store.getBookRoomStatus().room, null);
  room.setMode({ phase: "playing" });
  assert.equal(room.published.length, 2, "nothing is sent after leaving");
});

test("a guest loads the host's book paused, then follows each new state once", async (t) => {
  const room = bookRoom(t);
  assert.equal(room.store.joinBookRoom("nope", room.identity), false);
  assert.equal(room.store.getBookRoomStatus().error, "badCode");
  assert.equal(room.store.joinBookRoom("lb abc234", room.identity), true);
  assert.equal(room.client().joined, "LBABC234");

  const now = Date.now();
  const paused = bookRoomState(
    { book, chapterIndex: 2, chapterId: "s3", position: 40, playing: false, speed: 1.25 },
    "host",
    "host",
    now,
  );
  room.client().emit({
    state: "joined",
    hostClientId: "host",
    participants: [{ id: "host" }, { id: room.client().id }],
    syncState: paused,
  });
  assert.equal(room.store.getBookRoomStatus().listeners, 2);
  assert.equal(room.store.getBookRoomStatus().hostBook?.bookId, book.id);
  await tick();
  assert.deepEqual(room.calls[0], ["playBook", book.id, { chapterIndex: 2, offset: 40 }]);
  assert.deepEqual(room.calls[1], ["setBookSpeed", 1.25]);
  room.setMode({ phase: "playing" });
  assert.deepEqual(room.calls.at(-1), ["toggleBook"], "paused on arrival, as the host is");
  room.setMode({ phase: "paused" });

  const before = room.calls.length;
  room.client().emit({ participants: [{ id: "host" }] });
  assert.deepEqual(room.calls.slice(before), [], "the same host state is applied once");

  t.mock.timers.tick(1_000);
  const moved = bookRoomState(
    { book, chapterIndex: 2, chapterId: "s3", position: 200, playing: true, speed: 1.25 },
    "host",
    "host",
    Date.now(),
  );
  room.client().emit({ syncState: moved });
  assert.deepEqual(room.calls.slice(before), [["seekBook", 200], ["toggleBook"]]);
  assert.equal(room.published.length, 0, "a guest never publishes");
});
