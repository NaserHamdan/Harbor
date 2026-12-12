import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";
import {
  addListening,
  breakListening,
  currentStreak,
  dayKey,
  flushListening,
  longestStreak,
  normalizeStats,
  noteListening,
  readListeningStats,
  setListeningGoal,
  summarizeListening,
  STATS_MAX_DAYS,
  type ListeningStats,
} from "@/lib/audiobooks/stats";

const NOON = new Date(2026, 11, 12, 12, 0, 0).getTime();
const DAY = 24 * 3600_000;

function withDays(days: Record<string, number>): ListeningStats {
  return { days, books: {}, goalMinutes: 0 };
}

test("normalize drops bad days, books and goals, and caps the day count", () => {
  const stats = normalizeStats({
    days: { "2026-12-12": 120, nope: 5, "2026-12-11": -3 },
    books: { "librivox:1": { seconds: 90, lastAt: 7 }, "": { seconds: 1 }, x: { seconds: 0 } },
    goalMinutes: 17,
  });
  assert.deepEqual(stats.days, { "2026-12-12": 120 });
  assert.deepEqual(stats.books, { "librivox:1": { seconds: 90, lastAt: 7 } });
  assert.equal(stats.goalMinutes, 0);

  const many: Record<string, number> = {};
  for (let i = 0; i < STATS_MAX_DAYS + 20; i += 1) many[dayKey(NOON - i * DAY)] = 60;
  const capped = normalizeStats({ days: many });
  assert.equal(Object.keys(capped.days).length, STATS_MAX_DAYS);
  assert.ok(capped.days[dayKey(NOON)], "the newest days are kept");
});

test("streaks count days with a minute heard, and today not counting yet keeps yesterday's", () => {
  const stats = withDays({
    [dayKey(NOON - DAY)]: 600,
    [dayKey(NOON - 2 * DAY)]: 60,
    [dayKey(NOON - 3 * DAY)]: 30,
    [dayKey(NOON - 10 * DAY)]: 60,
    [dayKey(NOON - 11 * DAY)]: 60,
    [dayKey(NOON - 12 * DAY)]: 60,
  });
  assert.equal(currentStreak(stats, NOON), 2);
  assert.equal(currentStreak(addListening(stats, "b", 90, NOON), NOON), 3);
  assert.equal(currentStreak(stats, NOON + 2 * DAY), 0, "a missed day ends it");
  assert.equal(longestStreak(stats), 3);
});

test("the summary has seven days ending today, the goal and the most listened books", () => {
  let stats: ListeningStats = { ...withDays({}), goalMinutes: 30 };
  stats = addListening(stats, "a", 20 * 60, NOON);
  stats = addListening(stats, "b", 5 * 60, NOON - DAY);
  stats = addListening(stats, "a", 15 * 60, NOON - 8 * DAY);
  const summary = summarizeListening(stats, NOON);
  assert.equal(summary.week.length, 7);
  assert.equal(summary.week[6].day, dayKey(NOON));
  assert.equal(summary.todaySeconds, 1200);
  assert.equal(summary.weekSeconds, 1500);
  assert.equal(summary.totalSeconds, 2400);
  assert.equal(summary.goalMet, false);
  assert.deepEqual(
    summary.topBooks.map((entry) => entry.bookId),
    ["a", "b"],
  );
  assert.equal(summarizeListening(addListening(stats, "b", 600, NOON), NOON).goalMet, true);
});

test("listening counts clock advance over speed, capped by the wall clock, per profile", () => {
  breakListening();
  noteListening("p1", "book", 100, 2, NOON);
  noteListening("p1", "book", 120, 2, NOON + 10_000);
  // Skip silence or a seek moves the clock faster than real time.
  noteListening("p1", "book", 200, 1, NOON + 15_000);
  // A long gap is a break, not listening.
  noteListening("p1", "book", 210, 1, NOON + 200_000);
  noteListening("p1", "book", 205, 1, NOON + 201_000);
  breakListening();
  const stats = readListeningStats("p1");
  assert.equal(stats.days[dayKey(NOON)], 15);
  assert.equal(stats.books.book.seconds, 15);
  assert.deepEqual(readListeningStats("p2").days, {});

  noteListening("p1", "other", 0, 1, NOON + 300_000);
  noteListening("p1", "other", 5, 1, NOON + 305_000);
  flushListening();
  assert.equal(readListeningStats("p1").books.other.seconds, 5);
});

test("the daily goal is stored per profile and only accepts the offered choices", () => {
  setListeningGoal(45, "p3");
  assert.equal(readListeningStats("p3").goalMinutes, 45);
  setListeningGoal(44, "p3");
  assert.equal(readListeningStats("p3").goalMinutes, 0);
});
