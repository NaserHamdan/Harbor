import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import * as chapters from "@/lib/audiobooks/book-mode/chapters";
import * as sleepTimer from "@/lib/audiobooks/book-mode/sleep-timer";
import * as preferences from "@/lib/audiobooks/preferences";
import * as progress from "@/lib/audiobooks/progress";

const { chapterList, chapterTrack, markerAt, nextChapterTarget, previousChapterTarget } = chapters;
const { sleepFadeLevel, sleepRemainingSeconds, startSleepTimer } = sleepTimer;

const book = {
  id: "librivox:42",
  title: "The Book",
  authors: ["Ann Author", "Bo Writer"],
  cover: "https://archive.org/cover.jpg",
  chapters: [
    { id: "s2", index: 1, title: "Two", streamUrl: "https://archive.org/2.mp3", durationSec: 300 },
    { id: "s1", index: 0, title: "One", streamUrl: "https://archive.org/1.mp3", durationSec: 600 },
    { id: "s3", index: 2, title: "Three", streamUrl: "https://archive.org/3.mp3" },
    { id: "bad", index: 3, title: "No stream", streamUrl: " " },
  ],
};

test("chapters play in index order and skip entries without a stream", () => {
  assert.deepEqual(
    chapterList(book).map((chapter) => chapter.id),
    ["s1", "s2", "s3"],
  );
  const track = chapterTrack(book, chapterList(book)[0]);
  assert.equal(track.id, "audiobook:librivox:42:s1");
  assert.equal(track.connectorId, "audiobook");
  assert.equal(track.playbackUrl, "https://archive.org/1.mp3");
  assert.equal(track.artist, "Ann Author, Bo Writer");
  assert.equal(track.durationSeconds, 600);
  assert.equal(track.durationLabel, "10:00");
  assert.equal(chapterTrack(book, chapterList(book)[2]).durationSeconds, 0);
});

test("next and previous walk embedded markers before files", () => {
  const markers = [
    { title: "A", startSeconds: 0 },
    { title: "B", startSeconds: 100 },
    { title: "C", startSeconds: 200 },
  ];
  assert.equal(markerAt(markers, 150), 1);
  assert.deepEqual(nextChapterTarget(1, 0, markers, 150), { kind: "seek", position: 200 });
  assert.equal(nextChapterTarget(1, 0, markers, 250), null, "the last marker of the last file");
  assert.deepEqual(nextChapterTarget(3, 0, [], 10), { kind: "chapter", index: 1 });
  assert.equal(nextChapterTarget(3, 2, [], 10), null);

  assert.deepEqual(previousChapterTarget(0, markers, 150), { kind: "seek", position: 100 });
  assert.deepEqual(previousChapterTarget(0, markers, 101), { kind: "seek", position: 0 });
  assert.deepEqual(previousChapterTarget(2, [], 40), { kind: "seek", position: 0 });
  assert.deepEqual(previousChapterTarget(2, [], 2), { kind: "chapter", index: 1 });
  assert.deepEqual(previousChapterTarget(0, [], 2), { kind: "seek", position: 0 });
});

test("the sleep timer counts real time and fades over its last ten seconds", () => {
  assert.equal(startSleepTimer(0, 0), null);
  const timer = startSleepTimer(15, 1000)!;
  assert.deepEqual(timer, { kind: "minutes", minutes: 15, endsAt: 1000 + 15 * 60_000 });
  const chapter = { position: 50, duration: 80, speed: 2 };
  assert.equal(sleepRemainingSeconds(timer, 1000, chapter), 900);
  assert.equal(sleepRemainingSeconds({ kind: "chapter" }, 0, chapter), 15, "media time over speed");
  assert.equal(sleepRemainingSeconds({ kind: "chapter" }, 0, { ...chapter, duration: 0 }), null);
  const markers = [
    { title: "Opening", startSeconds: 0 },
    { title: "Middle", startSeconds: 60 },
    { title: "Finale", startSeconds: 120 },
  ];
  const marked = { position: 93, duration: 180, speed: 1, markers };
  assert.equal(
    sleepRemainingSeconds({ kind: "chapter" }, 0, marked),
    27,
    "ends at the next marker",
  );
  assert.equal(
    sleepRemainingSeconds({ kind: "chapter" }, 0, { ...marked, position: 150 }),
    30,
    "the last marker ends with the file",
  );
  assert.equal(
    sleepRemainingSeconds({ kind: "chapter" }, 0, { ...marked, markers: markers.slice(0, 1) }),
    87,
    "one marker is one chapter",
  );
  assert.equal(sleepFadeLevel(null), 1);
  assert.equal(sleepFadeLevel(30), 1);
  assert.equal(sleepFadeLevel(5), 0.5);
  assert.equal(sleepFadeLevel(0), 0);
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

function bookPlayer(
  saved: progress.BookProgress | null = null,
  switches: Record<string, boolean> = {},
) {
  const calls: Array<{ command: string; args?: any }> = [];
  const saves: Array<{ entry: progress.BookProgress; settled: boolean; profileId?: string }> = [];
  const listening: Array<unknown[]> = [];
  const profile = { id: "p1" };
  let musicReleases = 0;
  let engineHandler: ((payload: any) => void) | null = null;
  const musicListeners = new Set<() => void>();
  const music = { phase: "playing", volume: 0.6 };
  const bar = evaluate("lib/music/bar-owner.ts", {});
  const player = evaluate("lib/audiobooks/book-mode/player.ts", {
    "./engine": {
      bookEngine: () => ({
        invoke: async (command: string, args?: any) => {
          calls.push({ command, args });
          if (command === "music_book_play") return args.speed;
          if (command === "music_book_chapters") return [];
          return null;
        },
        listen: async (handler: (payload: any) => void) => {
          engineHandler = handler;
        },
        filters: true,
      }),
    },
    react: { useSyncExternalStore: () => null },
    "@/lib/active-profile-id": { activeProfileId: () => profile.id },
    "../preferences": {
      audiobookSwitch: (name: string) => switches[name] === true,
      smartRewindSeconds: preferences.smartRewindSeconds,
    },
    "@/lib/media-session": { updateMediaControls: () => {} },
    "@/lib/music/bar-owner": bar,
    "@/lib/music/player": {
      getMusicState: () => music,
      subscribeMusic: (listener: () => void) => {
        musicListeners.add(listener);
        return () => musicListeners.delete(listener);
      },
      releaseMusicEngine: () => {
        musicReleases += 1;
        music.phase = "paused";
        for (const listener of musicListeners) listener();
      },
    },
    "../progress": { ...progress, readBookProgress: () => saved },
    "../progress-sync": {
      saveBookProgress: (
        entry: progress.BookProgress,
        settled: boolean,
        _now: number,
        profileId?: string,
      ) => saves.push({ entry, settled, profileId }),
    },
    "../stats": {
      noteListening: (...args: unknown[]) => listening.push(["note", ...args]),
      breakListening: () => listening.push(["break"]),
    },
    "./chapters": chapters,
    "./sleep-timer": sleepTimer,
  });
  const emit = (payload: Record<string, unknown>, chapterId = "s2") =>
    engineHandler?.({
      trackId: `audiobook:${book.id}:${chapterId}`,
      connectorId: "audiobook",
      ...payload,
    });
  const startMusic = () => {
    music.phase = "resolving";
    for (const listener of musicListeners) listener();
  };
  return {
    player,
    bar,
    calls,
    saves,
    listening,
    emit,
    startMusic,
    profile,
    releases: () => musicReleases,
  };
}

test("a book resumes its saved chapter and speed, pauses music and takes the bar", async () => {
  const saved = { ...progressEntry(), chapterId: "s2", chapterIndex: 1, offset: 65, speed: 2.25 };
  const { player, bar, calls, emit, releases } = bookPlayer(saved);
  await player.playBook(book);
  assert.equal(bar.getPlayerBarOwner(), "book");
  assert.equal(releases(), 1, "music hands over the engine");
  const play = calls.find((call) => call.command === "music_book_play");
  assert.equal(play?.args.track.id, "audiobook:librivox:42:s2");
  assert.equal(play?.args.speed, 2.25);
  assert.equal(play?.args.volume, 0.6);
  assert.equal(play?.args.bookId, "librivox:42", "a downloaded chapter is found by its ids");
  assert.equal(play?.args.chapterId, "s2");

  emit({ event: "file-loaded" });
  assert.deepEqual(
    calls.find((call) => call.command === "music_engine_seek")?.args,
    { position: 60 },
    "resume rewinds five seconds",
  );
  assert.equal(player.getBookModeState().phase, "playing");
});

test("pause saves at once, chapter ends advance, and music taking over parks the book", async () => {
  const { player, bar, calls, saves, emit, startMusic } = bookPlayer();
  await player.playBook(book);
  emit({ event: "file-loaded" }, "s1");
  emit({ event: "property-change", name: "time-pos", data: 42 }, "s1");
  emit({ event: "property-change", name: "pause", data: true }, "s1");
  assert.equal(player.getBookModeState().phase, "paused");
  const settled = saves.at(-1)!;
  assert.equal(settled.settled, true);
  assert.equal(settled.entry.offset, 42);
  assert.equal(settled.entry.chapterId, "s1");

  emit({ event: "property-change", name: "time-pos", data: 5 }, "other");
  assert.equal(player.getBookModeState().position, 42, "another chapter's events are ignored");

  emit({ event: "end-file", reason: "eof" }, "s1");
  await tick();
  const plays = calls.filter((call) => call.command === "music_book_play");
  assert.equal(plays.at(-1)?.args.track.id, "audiobook:librivox:42:s2");

  startMusic();
  assert.equal(bar.getPlayerBarOwner(), "music", "the last one started wins the bar");
  assert.equal(player.getBookModeState().phase, "paused");
  assert.equal(saves.at(-1)?.entry.chapterId, "s2");
  emit({ event: "property-change", name: "pause", data: false }, "s2");
  assert.equal(player.getBookModeState().phase, "paused", "a parked book ignores the engine");
});

test("speed is clamped to 3x and the end-of-chapter sleep timer pauses instead of advancing", async () => {
  const { player, calls, emit } = bookPlayer();
  await player.playBook(book);
  player.setBookSpeed(4);
  assert.equal(player.getBookModeState().speed, 3);
  assert.deepEqual(calls.find((call) => call.command === "music_book_speed")?.args, { speed: 3 });

  player.setBookSleepTimer("chapter");
  emit({ event: "end-file", reason: "eof" }, "s1");
  await tick();
  assert.equal(calls.filter((call) => call.command === "music_book_play").length, 1);
  assert.deepEqual(calls.at(-1), { command: "music_engine_pause", args: { paused: true } });
  assert.equal(player.getBookModeState().sleep, null);
  assert.equal(player.getBookModeState().phase, "paused");
});

test("closing the book stops the engine and returns the bar to music", async () => {
  const { player, bar, calls } = bookPlayer();
  await player.playBook(book);
  await player.closeBook();
  assert.equal(bar.getPlayerBarOwner(), "music");
  assert.equal(player.getBookModeState().book, null);
  assert.deepEqual(calls.at(-1), { command: "music_engine_stop", args: { unpause: false } });
});

test("closing a book that has not moved saves nothing, so a newer position elsewhere wins", async () => {
  const saved = { ...progressEntry(), chapterId: "s2", chapterIndex: 1, offset: 65, speed: 1 };
  const { player, saves, emit } = bookPlayer(saved);
  await player.playBook(book, { chapterIndex: 1, offset: 65 });
  emit({ event: "file-loaded" });
  emit({ event: "property-change", name: "time-pos", data: 65.4 });
  emit({ event: "property-change", name: "pause", data: true });
  await player.closeBook();
  assert.equal(saves.length, 0);

  const moved = bookPlayer(saved);
  await moved.player.playBook(book, { chapterIndex: 1, offset: 65 });
  moved.emit({ event: "file-loaded" });
  moved.emit({ event: "property-change", name: "time-pos", data: 90 });
  await moved.player.closeBook();
  assert.equal(moved.saves.at(-1)?.entry.offset, 90, "a real change still saves");
});

test("skip back crosses into the previous chapter file, and progress saves to the book's profile", async () => {
  const saved = { ...progressEntry(), chapterId: "s2", chapterIndex: 1, offset: 0 };
  const { player, calls, saves, emit, profile } = bookPlayer(saved);
  await player.playBook(book);
  emit({ event: "file-loaded" });
  emit({ event: "property-change", name: "time-pos", data: 4 });
  player.skipBook(-15);
  await tick();
  const play = calls.filter((call) => call.command === "music_book_play").at(-1);
  assert.equal(play?.args.track.id, "audiobook:librivox:42:s1");
  assert.equal(player.getBookModeState().chapterIndex, 0);
  assert.equal(player.getBookModeState().position, 589, "chapter one is 600 s long");
  assert.equal(saves.at(-1)?.profileId, "p1");

  profile.id = "p2";
  saves.length = 0;
  player.seekBook(30);
  emit({ event: "property-change", name: "pause", data: true }, "s1");
  assert.equal(saves.at(-1)?.profileId, "p1", "a profile switch never moves the book's progress");
});

test("play passes the speech filters, and smart rewind replays after a long pause", async () => {
  const { player, calls, emit } = bookPlayer(null, { voiceBoost: true, smartRewind: true });
  await player.playBook(book);
  assert.deepEqual(calls.find((call) => call.command === "music_book_play")?.args.filters, {
    voiceBoost: true,
    skipSilence: false,
  });
  emit({ event: "file-loaded" }, "s1");
  emit({ event: "property-change", name: "time-pos", data: 100 }, "s1");
  const realNow = Date.now;
  try {
    const pausedAt = realNow();
    Date.now = () => pausedAt;
    emit({ event: "property-change", name: "pause", data: true }, "s1");
    Date.now = () => pausedAt + 10 * 60_000;
    player.toggleBook();
  } finally {
    Date.now = realNow;
  }
  assert.deepEqual(calls.at(-2), { command: "music_engine_seek", args: { position: 85 } });
  assert.deepEqual(calls.at(-1), { command: "music_engine_pause", args: { paused: false } });
  assert.equal(preferences.smartRewindSeconds(10_000), 0, "a short pause resumes in place");
  assert.equal(preferences.smartRewindSeconds(2 * 3600_000), 30);
});

test("clock updates count toward listening stats only while playing, and pauses break them", async () => {
  const { player, listening, emit } = bookPlayer();
  await player.playBook(book);
  player.setBookSpeed(2);
  emit({ event: "file-loaded" }, "s1");
  listening.length = 0;
  emit({ event: "property-change", name: "time-pos", data: 12 }, "s1");
  assert.deepEqual(listening, [["note", "p1", book.id, 12, 2]]);
  emit({ event: "property-change", name: "pause", data: true }, "s1");
  assert.deepEqual(listening.at(-1), ["break"]);
  listening.length = 0;
  emit({ event: "property-change", name: "time-pos", data: 13 }, "s1");
  assert.deepEqual(listening, [], "a paused book adds no listening");
  player.seekBook(40);
  assert.deepEqual(listening.at(-1), ["break"], "a seek starts a new baseline");
});

function progressEntry(): progress.BookProgress {
  return {
    bookId: book.id,
    chapterId: "s1",
    chapterIndex: 0,
    offset: 0,
    percent: 0,
    speed: 1,
    finished: false,
    updatedAt: 1,
  };
}
