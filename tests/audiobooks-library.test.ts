import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";
import {
  bookSecondsLeft,
  continueListening,
  durationParts,
  readRememberedAudiobooks,
  rememberAudiobook,
  withRemembered,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import type { BookProgress } from "@/lib/audiobooks/progress";

function book(id: string, title = id): AudiobookSummary {
  return {
    id,
    source: "librivox",
    sourceBookId: id.split(":")[1] ?? id,
    title,
    authors: ["Jane Austen"],
  };
}

function progress(bookId: string, patch: Partial<BookProgress> = {}): BookProgress {
  return {
    bookId,
    chapterId: "c1",
    chapterIndex: 0,
    offset: 30,
    percent: 0.1,
    speed: 1,
    finished: false,
    updatedAt: 1,
    ...patch,
  };
}

test("continueListening keeps started, unfinished books, newest first", () => {
  const map = {
    "librivox:1": progress("librivox:1", { updatedAt: 10 }),
    "librivox:2": progress("librivox:2", { updatedAt: 30 }),
    "librivox:3": progress("librivox:3", { finished: true, updatedAt: 40 }),
    "librivox:4": progress("librivox:4", { offset: 0, chapterIndex: 0, updatedAt: 50 }),
    "librivox:5": progress("librivox:5", { offset: 0, chapterIndex: 2, updatedAt: 20 }),
  };
  const { entries, missing } = continueListening(map, [
    book("librivox:1"),
    book("librivox:2"),
    book("librivox:3"),
    book("librivox:4"),
  ]);
  assert.deepEqual(
    entries.map((entry) => entry.book.id),
    ["librivox:2", "librivox:1"],
  );
  assert.deepEqual(missing, ["librivox:5"]);
});

test("continueListening stops at its cap before looking up details", () => {
  const map = Object.fromEntries(
    Array.from({ length: 5 }, (_, index) => [
      `librivox:${index}`,
      progress(`librivox:${index}`, { updatedAt: index }),
    ]),
  );
  const { entries, missing } = continueListening(map, [book("librivox:4")], 2);
  assert.deepEqual(
    entries.map((entry) => entry.book.id),
    ["librivox:4"],
  );
  assert.deepEqual(missing, ["librivox:3"]);
});

test("withRemembered puts the book first without duplicates and keeps the cap", () => {
  const list = [book("librivox:1"), book("librivox:2"), book("librivox:3")];
  const next = withRemembered(list, book("librivox:2", "Renamed"), 2);
  assert.deepEqual(
    next.map((entry) => [entry.id, entry.title]),
    [
      ["librivox:2", "Renamed"],
      ["librivox:1", "librivox:1"],
    ],
  );
});

test("rememberAudiobook stores only the summary fields and drops invalid entries on read", () => {
  localStorage.setItem("harbor.audiobooks.recent.v1", JSON.stringify([{ id: 4 }]));
  rememberAudiobook({
    ...book("librivox:9", "Emma"),
    narrators: ["Reader"],
    genres: [],
    chapters: [],
  } as AudiobookSummary);
  const stored = readRememberedAudiobooks();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].title, "Emma");
  assert.equal("chapters" in stored[0], false);
});

test("bookSecondsLeft counts from the saved chapter and offset", () => {
  const chapters = [
    { id: "c1", durationSec: 600 },
    { id: "c2", durationSec: 300 },
    { id: "c3", durationSec: 100 },
  ];
  assert.equal(bookSecondsLeft(chapters, null), 1000);
  assert.equal(bookSecondsLeft(chapters, progress("b", { chapterId: "c2", offset: 100 })), 300);
  // A chapter id that changed falls back to the saved index.
  assert.equal(
    bookSecondsLeft(chapters, progress("b", { chapterId: "gone", chapterIndex: 2, offset: 40 })),
    60,
  );
  assert.equal(bookSecondsLeft(chapters, progress("b", { finished: true })), 0);
  assert.equal(bookSecondsLeft([{ id: "c1" }, { id: "c2", durationSec: 30 }], null), null);
});

test("durationParts rounds to whole minutes", () => {
  assert.deepEqual(durationParts(3 * 3600 + 12 * 60 + 40), { hours: 3, minutes: 13 });
  assert.deepEqual(durationParts(59), { hours: 0, minutes: 1 });
  assert.deepEqual(durationParts(-5), { hours: 0, minutes: 0 });
});
