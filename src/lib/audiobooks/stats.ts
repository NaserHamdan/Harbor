import { activeProfileId } from "@/lib/active-profile-id";
import { durableSetItem } from "@/lib/durable-store";

/**
 * Listening stats per profile: real seconds listened per local day and per book, plus an
 * optional daily goal. Kept local and durable; there is no sync section for it.
 *
 * Real time is the chapter clock's advance divided by the speed, and never more than the
 * wall clock moved, so skip silence, seeks and a suspended machine do not inflate it.
 */
export type BookListening = { seconds: number; lastAt: number };

export type ListeningStats = {
  /** Local day `YYYY-MM-DD` to seconds listened. */
  days: Record<string, number>;
  books: Record<string, BookListening>;
  /** Daily goal in minutes; 0 is off. */
  goalMinutes: number;
};

export const STATS_KEY_PREFIX = "harbor.audiobooks.stats.v1";
export const STATS_MAX_DAYS = 400;
export const STATS_MAX_BOOKS = 300;
/** A day counts toward a streak once this much was heard. */
export const STREAK_MIN_SECONDS = 60;
export const GOAL_CHOICES = [0, 15, 30, 45, 60, 90, 120] as const;
/** Pending listening is written this often while playing, and on every break. */
export const STATS_FLUSH_INTERVAL_MS = 30_000;
/** Clock updates further apart than this are treated as a break, not listening. */
const MAX_STEP_MS = 60_000;
const MAX_ID_LENGTH = 300;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function emptyStats(): ListeningStats {
  return { days: {}, books: {}, goalMinutes: 0 };
}

export function normalizeStats(raw: unknown): ListeningStats {
  const out = emptyStats();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const v = raw as Record<string, unknown>;
  if (v.days && typeof v.days === "object" && !Array.isArray(v.days)) {
    for (const [day, seconds] of Object.entries(v.days as Record<string, unknown>))
      if (DAY_PATTERN.test(day) && finite(seconds) && seconds > 0) out.days[day] = seconds;
  }
  if (v.books && typeof v.books === "object" && !Array.isArray(v.books)) {
    for (const [bookId, entry] of Object.entries(v.books as Record<string, unknown>)) {
      if (!bookId || bookId.length > MAX_ID_LENGTH || !entry || typeof entry !== "object") continue;
      const e = entry as Record<string, unknown>;
      if (finite(e.seconds) && e.seconds > 0)
        out.books[bookId] = { seconds: e.seconds, lastAt: finite(e.lastAt) ? e.lastAt : 0 };
    }
  }
  if (finite(v.goalMinutes) && (GOAL_CHOICES as readonly number[]).includes(v.goalMinutes))
    out.goalMinutes = v.goalMinutes;
  return capStats(out);
}

/** Keeps the newest days and the most recently heard books. */
export function capStats(stats: ListeningStats): ListeningStats {
  const days = Object.keys(stats.days);
  const books = Object.keys(stats.books);
  if (days.length <= STATS_MAX_DAYS && books.length <= STATS_MAX_BOOKS) return stats;
  const out: ListeningStats = { days: {}, books: {}, goalMinutes: stats.goalMinutes };
  for (const day of days.sort().slice(-STATS_MAX_DAYS)) out.days[day] = stats.days[day];
  books.sort((a, b) => stats.books[b].lastAt - stats.books[a].lastAt);
  for (const id of books.slice(0, STATS_MAX_BOOKS)) out.books[id] = stats.books[id];
  return out;
}

/** The local calendar day of `time` as `YYYY-MM-DD`. */
export function dayKey(time: number): string {
  const date = new Date(time);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** The local day `offset` days before `time`'s day (DST-safe). */
export function dayKeyBefore(time: number, offset: number): string {
  const date = new Date(time);
  return dayKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset).getTime());
}

export function addListening(
  stats: ListeningStats,
  bookId: string,
  seconds: number,
  at: number,
): ListeningStats {
  if (!finite(seconds) || seconds <= 0 || !bookId) return stats;
  const day = dayKey(at);
  const book = stats.books[bookId];
  return capStats({
    ...stats,
    days: { ...stats.days, [day]: (stats.days[day] ?? 0) + seconds },
    books: { ...stats.books, [bookId]: { seconds: (book?.seconds ?? 0) + seconds, lastAt: at } },
  });
}

/**
 * Days in a row with at least a minute heard, ending today. Today not counting yet
 * keeps yesterday's streak alive until the day is over.
 */
export function currentStreak(stats: ListeningStats, now: number): number {
  const heard = (offset: number) =>
    (stats.days[dayKeyBefore(now, offset)] ?? 0) >= STREAK_MIN_SECONDS;
  let offset = heard(0) ? 0 : 1;
  let streak = 0;
  while (heard(offset)) {
    streak += 1;
    offset += 1;
  }
  return streak;
}

export function longestStreak(stats: ListeningStats): number {
  const days = Object.keys(stats.days)
    .filter((day) => stats.days[day] >= STREAK_MIN_SECONDS)
    .sort();
  let best = 0;
  let run = 0;
  let previous = "";
  for (const day of days) {
    const [y, m, d] = day.split("-").map(Number);
    run = previous && dayKey(new Date(y, m - 1, d - 1).getTime()) === previous ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return best;
}

export type ListeningSummary = {
  todaySeconds: number;
  /** Seconds per day for the last seven days, oldest first, today last. */
  week: { day: string; seconds: number }[];
  weekSeconds: number;
  totalSeconds: number;
  streak: number;
  longestStreak: number;
  goalMinutes: number;
  goalMet: boolean;
  topBooks: { bookId: string; seconds: number }[];
};

export function summarizeListening(
  stats: ListeningStats,
  now: number,
  topCount = 3,
): ListeningSummary {
  const week = Array.from({ length: 7 }, (_, index) => {
    const day = dayKeyBefore(now, 6 - index);
    return { day, seconds: stats.days[day] ?? 0 };
  });
  const todaySeconds = week[6].seconds;
  const topBooks = Object.entries(stats.books)
    .map(([bookId, entry]) => ({ bookId, seconds: entry.seconds }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, topCount);
  return {
    todaySeconds,
    week,
    weekSeconds: week.reduce((sum, entry) => sum + entry.seconds, 0),
    totalSeconds: Object.values(stats.days).reduce((sum, seconds) => sum + seconds, 0),
    streak: currentStreak(stats, now),
    longestStreak: longestStreak(stats),
    goalMinutes: stats.goalMinutes,
    goalMet: stats.goalMinutes > 0 && todaySeconds >= stats.goalMinutes * 60,
    topBooks,
  };
}

function storageKey(profileId: string): string {
  return `${STATS_KEY_PREFIX}.${profileId || "default"}`;
}

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function readListeningStats(profileId = activeProfileId()): ListeningStats {
  try {
    const raw = localStorage.getItem(storageKey(profileId));
    return raw ? normalizeStats(JSON.parse(raw)) : emptyStats();
  } catch {
    return emptyStats();
  }
}

function writeListeningStats(stats: ListeningStats, profileId: string): void {
  try {
    durableSetItem(storageKey(profileId), JSON.stringify(capStats(stats)));
  } catch {
    return;
  }
  notify();
}

export function setListeningGoal(minutes: number, profileId = activeProfileId()): void {
  const goal = (GOAL_CHOICES as readonly number[]).includes(minutes) ? minutes : 0;
  writeListeningStats({ ...readListeningStats(profileId), goalMinutes: goal }, profileId);
}

export function subscribeListeningStats(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

type Pending = { profileId: string; bookId: string; seconds: number; at: number };
type Baseline = { profileId: string; bookId: string; position: number; at: number };

export type ListeningSlice = Pending;
const flushListeners = new Set<(slice: ListeningSlice) => void>();

/** Hears each slice of listening as it is written, so a book's server can record it too. */
export function subscribeListeningFlush(listener: (slice: ListeningSlice) => void): () => void {
  flushListeners.add(listener);
  return () => flushListeners.delete(listener);
}

/**
 * Adds listening heard on another device (from a book's server) to `day`. Never reaches the
 * flush listeners, so it is not sent back.
 */
export function importListening(
  profileId: string,
  bookId: string,
  seconds: number,
  day: string,
  at: number,
): void {
  if (!DAY_PATTERN.test(day)) return;
  const [y, m, d] = day.split("-").map(Number);
  const when = dayKey(at) === day ? at : new Date(y, m - 1, d, 12).getTime();
  writeListeningStats(
    addListening(readListeningStats(profileId), bookId, seconds, when),
    profileId,
  );
}

let baseline: Baseline | null = null;
let pending: Pending | null = null;
let lastFlushAt = 0;

/** Writes the listening heard since the last flush. */
export function flushListening(): void {
  const entry = pending;
  pending = null;
  if (!entry || entry.seconds <= 0) return;
  writeListeningStats(
    addListening(readListeningStats(entry.profileId), entry.bookId, entry.seconds, entry.at),
    entry.profileId,
  );
  for (const listener of flushListeners) listener(entry);
}

/**
 * Called with each clock update while a book plays. The first update after a break only
 * sets the baseline; later ones count the real time between them.
 */
export function noteListening(
  profileId: string,
  bookId: string,
  position: number,
  speed: number,
  now = Date.now(),
): void {
  if (!finite(position)) return;
  const last = baseline;
  baseline = { profileId, bookId, position, at: now };
  if (!last || last.bookId !== bookId || last.profileId !== profileId) return;
  const wall = (now - last.at) / 1000;
  const heard = (position - last.position) / (finite(speed) && speed > 0 ? speed : 1);
  if (wall <= 0 || wall * 1000 > MAX_STEP_MS || heard <= 0) return;
  const seconds = Math.min(heard, wall);
  // A day change or another book closes the pending slice first.
  if (
    pending &&
    (pending.bookId !== bookId ||
      pending.profileId !== profileId ||
      dayKey(pending.at) !== dayKey(now))
  )
    flushListening();
  pending = pending
    ? { ...pending, seconds: pending.seconds + seconds, at: now }
    : { profileId, bookId, seconds, at: now };
  if (now - lastFlushAt >= STATS_FLUSH_INTERVAL_MS) {
    lastFlushAt = now;
    flushListening();
  }
}

/** A pause, seek, chapter change or close: the next update starts a new baseline. */
export function breakListening(): void {
  baseline = null;
  flushListening();
}
