import { useSyncExternalStore } from "react";
import { activeProfileId } from "@/lib/active-profile-id";
import { updateMediaControls } from "@/lib/media-session";
import { getPlayerBarOwner, registerBookTransport, setPlayerBarOwner } from "@/lib/music/bar-owner";
import { getMusicState, releaseMusicEngine, subscribeMusic } from "@/lib/music/player";
import { bookPercent, isBookFinished, readBookProgress, resumePoint } from "../progress";
import { saveBookProgress } from "../progress-sync";
import { audiobookSwitch, smartRewindSeconds } from "../preferences";
import { breakListening, noteListening } from "../stats";
import {
  AUDIOBOOK_CONNECTOR,
  chapterList,
  chapterTrack,
  chapterTrackId,
  markerAt,
  nextChapterTarget,
  previousChapterTarget,
  type ChapterTarget,
} from "./chapters";
import { bookEngine, type BookEngineEvent } from "./engine";
import {
  sleepFadeLevel,
  sleepRemainingSeconds,
  startSleepTimer,
  type SleepTimer,
  type SleepTimerChoice,
} from "./sleep-timer";
import type { BookChapterMark, BookModeBook, BookModePhase } from "./types";

export const SKIP_BACK_SECONDS = 15;
export const SKIP_FORWARD_SECONDS = 30;
/** Position is saved this often while playing, and on every pause. */
export const PROGRESS_SAVE_INTERVAL_MS = 10_000;
/** Positions this close to the saved one count as unchanged. */
const UNCHANGED_OFFSET_SECONDS = 1;
export const BOOK_SPEED_MIN = 0.5;
export const BOOK_SPEED_MAX = 3;

export type BookModeState = {
  book: BookModeBook | null;
  chapterIndex: number;
  phase: BookModePhase;
  /** Seconds into the playing file. */
  position: number;
  duration: number;
  speed: number;
  /** Chapter markers embedded in the playing file; empty when chapters are separate files. */
  markers: BookChapterMark[];
  markerIndex: number;
  sleep: SleepTimer | null;
  finished: boolean;
  error: string | null;
};

const IDLE: BookModeState = {
  book: null,
  chapterIndex: 0,
  phase: "idle",
  position: 0,
  duration: 0,
  speed: 1,
  markers: [],
  markerIndex: -1,
  sleep: null,
  finished: false,
  error: null,
};

type EngineEvent = BookEngineEvent;

function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return bookEngine().invoke<T>(command, args);
}

let state: BookModeState = IDLE;
const listeners = new Set<() => void>();
/** The engine holds this book's chapter; false once music or a close took it away. */
let primed = false;
let pendingSeek: number | null = null;
let request = 0;
let lastSavedAt = 0;
let sleepTicker: ReturnType<typeof setInterval> | null = null;
let faded = false;
let wired: Promise<void> | null = null;
let mediaKey = "";
/** The profile the book was started in: its progress always saves there. */
let bookProfile = "";
let pausedAt = 0;

function publish(patch: Partial<BookModeState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
  publishMediaSession();
}

export function getBookModeState(): BookModeState {
  return state;
}

export function subscribeBookMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBookMode(): BookModeState {
  return useSyncExternalStore(subscribeBookMode, getBookModeState, getBookModeState);
}

function clampSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  return Math.min(BOOK_SPEED_MAX, Math.max(BOOK_SPEED_MIN, Math.round(speed * 100) / 100));
}

function currentChapter() {
  return state.book ? (chapterList(state.book)[state.chapterIndex] ?? null) : null;
}

function currentTrackId(): string | null {
  const chapter = currentChapter();
  return state.book && chapter ? chapterTrackId(state.book.id, chapter.id) : null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function saveProgress(settled: boolean): void {
  const book = state.book;
  const chapter = currentChapter();
  if (!book || !chapter) return;
  lastSavedAt = Date.now();
  // A chapter without a known length borrows the one mpv measured.
  const chapters = chapterList(book).map((item, index) =>
    index === state.chapterIndex && !item.durationSec && state.duration > 0
      ? { ...item, durationSec: state.duration }
      : item,
  );
  const finished =
    state.finished || isBookFinished(chapters, state.chapterIndex, state.position, state.duration);
  // A save that changes nothing keeps the old time, so closing or switching away from a
  // paused book never outdates a position another device has saved since.
  const saved = readBookProgress(book.id, bookProfile || undefined);
  if (
    saved &&
    saved.chapterId === chapter.id &&
    Math.abs(saved.offset - state.position) < UNCHANGED_OFFSET_SECONDS &&
    saved.finished === finished &&
    saved.speed === state.speed
  ) {
    return;
  }
  saveBookProgress(
    {
      bookId: book.id,
      chapterId: chapter.id,
      chapterIndex: state.chapterIndex,
      offset: state.position,
      percent: finished ? 1 : bookPercent(chapters, state.chapterIndex, state.position),
      speed: state.speed,
      finished,
      updatedAt: lastSavedAt,
    },
    settled,
    lastSavedAt,
    bookProfile || undefined,
  );
}

/** Plays `book` from its saved position, or from `start` when given. */
export async function playBook(
  book: BookModeBook,
  start?: { chapterIndex: number; offset: number },
): Promise<void> {
  const chapters = chapterList(book);
  if (chapters.length === 0) throw new Error("This audiobook has no chapters to play.");
  if (state.book && state.book.id !== book.id) saveProgress(true);
  bookProfile = activeProfileId();
  pausedAt = 0;
  const saved = readBookProgress(book.id);
  const point = start ?? resumePoint(chapters, saved);
  publish({
    book,
    speed: clampSpeed(saved?.speed ?? (state.book?.id === book.id ? state.speed : 1)),
    finished: false,
  });
  await startChapter(Math.min(Math.max(0, point.chapterIndex), chapters.length - 1), point.offset);
}

async function startChapter(index: number, offset: number): Promise<void> {
  const book = state.book;
  const chapter = book ? chapterList(book)[index] : null;
  if (!book || !chapter) return;
  const token = ++request;
  breakListening();
  await wire();
  if (token !== request) return;
  setPlayerBarOwner("book");
  releaseMusicEngine();
  primed = false;
  pendingSeek = offset > 0.5 ? offset : null;
  restoreVolume();
  publish({
    chapterIndex: index,
    phase: "loading",
    position: Math.max(0, offset),
    duration: chapter.durationSec ?? 0,
    markers: [],
    markerIndex: -1,
    finished: false,
    error: null,
  });
  try {
    const applied = await invoke<number>("music_book_play", {
      track: chapterTrack(book, chapter),
      speed: state.speed,
      volume: getMusicState().volume,
      filters: bookFilters(),
      // A downloaded chapter plays from disk; the engine looks it up by these ids.
      bookId: book.id,
      chapterId: chapter.id,
    });
    if (token !== request) return;
    primed = true;
    if (Number.isFinite(applied)) publish({ speed: applied });
  } catch (error) {
    if (token !== request) return;
    publish({ phase: "error", error: errorText(error) });
  }
}

function bookFilters(): { voiceBoost: boolean; skipSilence: boolean } {
  return { voiceBoost: audiobookSwitch("voiceBoost"), skipSilence: audiobookSwitch("skipSilence") };
}

/** Applies voice boost and skip silence to the playing chapter after a switch changes. */
export function refreshBookFilters(): void {
  if (!state.book || !primed || getPlayerBarOwner() !== "book") return;
  void invoke("music_book_filters", { filters: bookFilters() }).catch(() => {});
}

/** Seconds smart rewind replays on resume, or 0 when it is off or the pause was short. */
function rewindOnResume(): number {
  if (!pausedAt || !audiobookSwitch("smartRewind")) return 0;
  return Math.min(state.position, smartRewindSeconds(Date.now() - pausedAt));
}

export function toggleBook(): void {
  if (!state.book || state.phase === "loading") return;
  if (state.phase === "playing") {
    void invoke("music_engine_pause", { paused: true }).catch(() => {});
    return;
  }
  const rewind = state.finished ? 0 : rewindOnResume();
  pausedAt = 0;
  if (!primed || state.phase === "error" || getPlayerBarOwner() !== "book") {
    void startChapter(state.chapterIndex, state.finished ? 0 : state.position - rewind);
    return;
  }
  if (rewind > 0) seekBook(state.position - rewind);
  void invoke("music_engine_pause", { paused: false }).catch(() => {});
}

export function seekBook(position: number): void {
  if (!state.book || !Number.isFinite(position)) return;
  const limit = state.duration > 0 ? state.duration : Infinity;
  const target = Math.min(Math.max(0, position), limit);
  publish({ position: target, finished: false });
  breakListening();
  if (primed) void invoke("music_engine_seek", { position: target }).catch(() => {});
  else pendingSeek = target;
}

/**
 * Skip back 15 s or forward 30 s by default. Skipping back past the start of a chapter
 * that is its own file lands that far into the end of the previous one.
 */
export function skipBook(seconds: number): void {
  const book = state.book;
  const target = state.position + seconds;
  if (book && seconds < 0 && target < 0 && state.markers.length === 0 && state.chapterIndex > 0) {
    const previous = chapterList(book)[state.chapterIndex - 1];
    if (previous?.durationSec) {
      saveProgress(true);
      void startChapter(state.chapterIndex - 1, Math.max(0, previous.durationSec + target));
      return;
    }
  }
  seekBook(target);
}

function goTo(target: ChapterTarget): void {
  if (!target) return;
  if (target.kind === "seek") seekBook(target.position);
  else {
    saveProgress(true);
    void startChapter(target.index, 0);
  }
}

export function nextBookChapter(): void {
  if (!state.book) return;
  const count = chapterList(state.book).length;
  goTo(nextChapterTarget(count, state.chapterIndex, state.markers, state.position));
}

export function previousBookChapter(): void {
  if (!state.book) return;
  goTo(previousChapterTarget(state.chapterIndex, state.markers, state.position));
}

export function playBookChapter(index: number): void {
  if (!state.book || index < 0 || index >= chapterList(state.book).length) return;
  saveProgress(true);
  void startChapter(index, 0);
}

/**
 * Plays from `start` seconds into chapter file `index`: a seek when that file is already
 * loaded (a marker inside an M4B), otherwise that file from there.
 */
export function playBookAt(index: number, start: number): void {
  if (!state.book || index < 0 || index >= chapterList(state.book).length) return;
  if (index === state.chapterIndex && primed && state.phase !== "error") {
    seekBook(start);
    if (state.phase === "paused") toggleBook();
    return;
  }
  saveProgress(true);
  void startChapter(index, Math.max(0, start));
}

export function setBookSpeed(speed: number): void {
  if (!state.book) return;
  const next = clampSpeed(speed);
  publish({ speed: next });
  saveProgress(true);
  if (!primed) return;
  void invoke<number>("music_book_speed", { speed: next })
    .then((applied) => {
      if (Number.isFinite(applied) && applied !== state.speed) publish({ speed: applied });
    })
    .catch(() => {});
}

/** 15, 30, 45 or 60 minutes, "chapter" for the end of this chapter, or null to cancel. */
export function setBookSleepTimer(choice: SleepTimerChoice | null): void {
  const timer = choice == null ? null : startSleepTimer(choice, Date.now());
  if (sleepTicker) clearInterval(sleepTicker);
  sleepTicker = timer ? setInterval(tickSleep, 1000) : null;
  restoreVolume();
  publish({ sleep: timer });
}

function restoreVolume(): void {
  if (!faded) return;
  faded = false;
  void invoke("music_engine_set_volume", { volume: getMusicState().volume }).catch(() => {});
}

function stopForSleep(): void {
  breakListening();
  void invoke("music_engine_pause", { paused: true })
    .catch(() => {})
    .finally(() => restoreVolume());
  if (sleepTicker) clearInterval(sleepTicker);
  sleepTicker = null;
  publish({ sleep: null });
}

function tickSleep(): void {
  const timer = state.sleep;
  if (!timer) return;
  const remaining = sleepRemainingSeconds(timer, Date.now(), state);
  if (state.phase !== "playing" || !primed) {
    if (timer.kind === "minutes" && remaining === 0) setBookSleepTimer(null);
    return;
  }
  if (timer.kind === "minutes" && remaining === 0) {
    stopForSleep();
    return;
  }
  // A chapter that is its own file ends on its end-file event (onChapterEnd); one marked
  // inside a longer file ends when playback reaches the next marker.
  if (timer.kind === "chapter" && state.markers.length > 1 && remaining === 0) {
    saveProgress(true);
    stopForSleep();
    publish({ phase: "paused" });
    return;
  }
  const level = sleepFadeLevel(remaining);
  if (level < 1) {
    faded = true;
    void invoke("music_engine_set_volume", { volume: getMusicState().volume * level }).catch(
      () => {},
    );
  }
}

function onChapterEnd(): void {
  breakListening();
  if (state.sleep?.kind === "chapter") {
    saveProgress(true);
    stopForSleep();
    publish({ phase: "paused" });
    return;
  }
  const count = state.book ? chapterList(state.book).length : 0;
  if (state.chapterIndex + 1 < count) {
    saveProgress(true);
    void startChapter(state.chapterIndex + 1, 0);
    return;
  }
  publish({ phase: "paused", finished: true, position: state.duration || state.position });
  saveProgress(true);
}

function loadMarkers(token: number): void {
  void invoke<BookChapterMark[]>("music_book_chapters")
    .then((marks) => {
      if (token !== request || !Array.isArray(marks)) return;
      const markers = marks.length > 1 ? marks : [];
      publish({ markers, markerIndex: markerAt(markers, state.position) });
    })
    .catch(() => {});
}

export function handleBookEngineEvent(payload: EngineEvent): void {
  if (payload.connectorId !== AUDIOBOOK_CONNECTOR || !state.book) return;
  if (!payload.trackId || payload.trackId !== currentTrackId()) return;
  if (getPlayerBarOwner() !== "book") return;
  if (payload.event === "property-change") {
    const data = payload.data;
    if (payload.name === "time-pos" && typeof data === "number") {
      const bookId = state.book.id;
      publish({ position: data });
      if (state.phase === "playing") {
        noteListening(bookProfile, bookId, data, state.speed);
        if (Date.now() - lastSavedAt >= PROGRESS_SAVE_INTERVAL_MS) saveProgress(false);
      }
    } else if (payload.name === "duration" && typeof data === "number" && data > 0) {
      publish({ duration: data });
    } else if (payload.name === "pause" && typeof data === "boolean") {
      if (state.phase === "error" || state.phase === "idle") return;
      publish({ phase: data ? "paused" : "playing" });
      if (data) {
        breakListening();
        pausedAt = Date.now();
        saveProgress(true);
      }
    } else if (payload.name === "chapter" && typeof data === "number") {
      publish({ markerIndex: data });
    }
    return;
  }
  if (payload.event === "file-loaded") {
    if (pendingSeek != null) {
      const position = pendingSeek;
      pendingSeek = null;
      void invoke("music_engine_seek", { position }).catch(() => {});
    }
    if (state.phase === "loading") publish({ phase: "playing" });
    loadMarkers(request);
    return;
  }
  if (
    payload.event === "player-failure" ||
    (payload.event === "end-file" && payload.reason === "error")
  ) {
    primed = false;
    publish({
      phase: "error",
      error:
        payload.reason && payload.reason !== "error"
          ? payload.reason
          : "This chapter could not play.",
    });
    return;
  }
  if (payload.event === "end-file" && payload.reason === "eof") onChapterEnd();
}

/** Music started while the book held the bar: the book steps aside, keeping its place. */
function yieldToMusic(): void {
  saveProgress(true);
  breakListening();
  request += 1;
  primed = false;
  pendingSeek = null;
  if (sleepTicker) clearInterval(sleepTicker);
  sleepTicker = null;
  faded = false;
  publish({ phase: state.phase === "idle" ? "idle" : "paused", sleep: null });
  setPlayerBarOwner("music");
}

/** Stops the book and gives the bar back to music. */
export async function closeBook(): Promise<void> {
  if (!state.book) return;
  saveProgress(true);
  breakListening();
  request += 1;
  if (sleepTicker) clearInterval(sleepTicker);
  sleepTicker = null;
  const holding = primed && getPlayerBarOwner() === "book";
  primed = false;
  pendingSeek = null;
  restoreVolume();
  state = IDLE;
  for (const listener of listeners) listener();
  setPlayerBarOwner("music");
  if (holding) await invoke("music_engine_stop", { unpause: false }).catch(() => {});
}

function bookKey(action: string): void {
  const playing = state.phase === "playing";
  switch (action) {
    case "playpause":
      toggleBook();
      return;
    case "play":
      if (!playing) toggleBook();
      return;
    case "pause":
    case "stop":
      if (playing) toggleBook();
      return;
    case "next":
      nextBookChapter();
      return;
    case "previous":
      previousBookChapter();
      return;
    case "back":
      skipBook(-SKIP_BACK_SECONDS);
      return;
    case "forward":
      skipBook(SKIP_FORWARD_SECONDS);
      return;
    default:
  }
}

function publishMediaSession(force = false): void {
  const book = state.book;
  if (!book || getPlayerBarOwner() !== "book") {
    mediaKey = "";
    return;
  }
  const chapter = currentChapter();
  const playing = state.phase === "playing";
  const key = `${book.id}|${state.chapterIndex}|${playing ? 1 : 0}|${Math.round(state.duration)}`;
  if (!force && key === mediaKey) return;
  mediaKey = key;
  updateMediaControls(
    playing,
    chapter?.title || book.title,
    book.authors.join(", "),
    book.cover?.startsWith("https://") ? book.cover : null,
    state.duration || null,
    state.position,
    getMusicState().volume,
    "music",
    book.title,
  );
}

/** Listens to the engine and to music once, the first time a book plays. */
function wire(): Promise<void> {
  if (wired) return wired;
  registerBookTransport({ key: bookKey, publish: () => publishMediaSession(true) });
  // Another profile never inherits the loaded book or writes into its progress.
  if (typeof window !== "undefined") {
    window.addEventListener("harbor:active-profile-changed", () => {
      if (state.book && activeProfileId() !== bookProfile) void closeBook();
    });
    window.addEventListener("pagehide", () => breakListening());
  }
  let musicPhase = getMusicState().phase;
  subscribeMusic(() => {
    const phase = getMusicState().phase;
    const was = musicPhase;
    musicPhase = phase;
    const starting = phase === "playing" || phase === "resolving";
    const wasStarting = was === "playing" || was === "resolving";
    if (starting && !wasStarting && getPlayerBarOwner() === "book") yieldToMusic();
  });
  wired = bookEngine()
    .listen(handleBookEngineEvent)
    .catch((error) => {
      wired = null;
      throw error;
    });
  return wired;
}
