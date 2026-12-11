import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";
import {
  bookPercent,
  capProgress,
  isBookFinished,
  mergeProgress,
  normalizeProgress,
  readBookProgress,
  resumePoint,
  writeBookProgress,
  type BookProgress,
} from "@/lib/audiobooks/progress";

const chapters = [
  { id: "c1", durationSec: 600 },
  { id: "c2", durationSec: 300 },
  { id: "c3", durationSec: 100 },
];

function entry(patch: Partial<BookProgress> = {}): BookProgress {
  return {
    bookId: "librivox:1",
    chapterId: "c2",
    chapterIndex: 1,
    offset: 120,
    percent: 0.72,
    speed: 1.5,
    finished: false,
    updatedAt: 1000,
    ...patch,
  };
}

test("sync merge keeps the newest position per book and books only one side has", () => {
  const local = {
    "librivox:1": entry({ updatedAt: 2000, offset: 50 }),
    "librivox:2": entry({ bookId: "librivox:2" }),
  };
  const incoming = {
    "librivox:1": entry({ updatedAt: 1500, offset: 999 }),
    "librivox:3": entry({ bookId: "librivox:3", updatedAt: 3000 }),
  };
  const merged = mergeProgress(local, incoming);
  assert.equal(merged["librivox:1"].offset, 50, "the older remote position loses");
  assert.ok(merged["librivox:2"] && merged["librivox:3"]);
  const newer = mergeProgress(local, { "librivox:1": entry({ updatedAt: 2500, offset: 7 }) });
  assert.equal(newer["librivox:1"].offset, 7, "the newer remote position wins");
});

test("malformed synced values are dropped or clamped, never trusted", () => {
  const map = normalizeProgress({
    good: { chapterId: "c1", offset: -5, percent: 4, speed: 9, updatedAt: 1 },
    noChapter: { offset: 1 },
    junk: "text",
    [""]: { chapterId: "c1" },
  });
  assert.deepEqual(Object.keys(map), ["good"]);
  assert.equal(map.good.offset, 0);
  assert.equal(map.good.percent, 1);
  assert.equal(map.good.speed, 3);
  assert.deepEqual(normalizeProgress([1, 2]), {});
  assert.deepEqual(normalizeProgress(null), {});
});

test("the cap keeps the most recently listened books", () => {
  const map = Object.fromEntries(
    [1, 2, 3].map((n) => [`b${n}`, entry({ bookId: `b${n}`, updatedAt: n })]),
  );
  assert.deepEqual(Object.keys(capProgress(map, 2)).sort(), ["b2", "b3"]);
});

test("book percent spans chapters and falls back to chapter count without lengths", () => {
  assert.equal(bookPercent(chapters, 0, 0), 0);
  assert.equal(bookPercent(chapters, 1, 150), 0.75);
  assert.equal(bookPercent(chapters, 2, 100), 1);
  assert.equal(bookPercent([{ id: "a" }, { id: "b" }], 1, 30), 0.5);
  assert.equal(bookPercent([], 0, 10), 0);
});

test("a book is finished past 97% or at the end of its last chapter", () => {
  assert.equal(isBookFinished(chapters, 1, 299), false);
  assert.equal(isBookFinished(chapters, 2, 71), true, "97% of 1000 s is 970 s");
  assert.equal(isBookFinished(chapters, 2, 60), false);
  const unknown = [{ id: "a" }, { id: "b" }];
  assert.equal(isBookFinished(unknown, 1, 100), false, "no length known yet");
  assert.equal(isBookFinished(unknown, 1, 499, 500), true, "mpv's measured length ends it");
  assert.equal(isBookFinished(unknown, 0, 499, 500), false, "only the last chapter can end a book");
});

test("resume rewinds five seconds and finds the chapter by id before index", () => {
  assert.deepEqual(resumePoint(chapters, null), { chapterIndex: 0, offset: 0 });
  assert.deepEqual(resumePoint(chapters, entry()), { chapterIndex: 1, offset: 115 });
  assert.deepEqual(resumePoint(chapters, entry({ offset: 2 })), { chapterIndex: 1, offset: 0 });
  assert.deepEqual(resumePoint(chapters, entry({ chapterId: "gone", chapterIndex: 2 })), {
    chapterIndex: 2,
    offset: 115,
  });
  assert.deepEqual(resumePoint(chapters, entry({ chapterId: "gone", chapterIndex: 9 })), {
    chapterIndex: 2,
    offset: 0,
  });
  assert.deepEqual(resumePoint(chapters, entry({ finished: true })), {
    chapterIndex: 0,
    offset: 0,
  });
});

test("progress is stored per profile", () => {
  writeBookProgress(entry(), "kid");
  assert.equal(readBookProgress("librivox:1", "kid")?.offset, 120);
  assert.equal(readBookProgress("librivox:1", "parent"), null);
});
