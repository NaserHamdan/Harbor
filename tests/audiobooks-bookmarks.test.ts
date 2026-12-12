import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";
import {
  addBookmark,
  BOOKMARK_NOTE_MAX,
  bookmarksStorageKey,
  bookmarkTarget,
  normalizeBookmarks,
  readBookmarks,
  removeBookmark,
  subscribeBookmarks,
  updateBookmarkNote,
} from "@/lib/audiobooks/bookmarks";
import { DURABLE_PREFIXES } from "@/lib/durable-store";

const spot = { bookId: "librivox:1", chapterId: "c2", chapterIndex: 1, offset: 75.6 };

test("bookmarks are kept per profile, in listening order, with a trimmed note", () => {
  const later = addBookmark({ ...spot, offset: 300, note: "  twist  " }, "p1");
  const earlier = addBookmark({ ...spot, chapterId: "c1", chapterIndex: 0, offset: 10 }, "p1");
  assert.ok(later && earlier);
  assert.equal(later.note, "twist");
  assert.equal(later.offset, 300);
  assert.deepEqual(
    readBookmarks(spot.bookId, "p1").map((item) => item.id),
    [earlier.id, later.id],
  );
  assert.deepEqual(readBookmarks(spot.bookId, "p2"), [], "another profile sees none");
  assert.equal(bookmarksStorageKey("p1"), "harbor.audiobooks.bookmarks.v1.p1");
});

test("a note can be edited and a bookmark deleted, and listeners hear both", () => {
  let calls = 0;
  const stop = subscribeBookmarks(() => {
    calls += 1;
  });
  const added = addBookmark(spot, "p3");
  assert.ok(added);
  assert.equal(added.offset, 75, "the spot is saved in whole seconds");
  assert.ok(updateBookmarkNote(spot.bookId, added.id, "x".repeat(900), "p3"));
  assert.equal(readBookmarks(spot.bookId, "p3")[0].note.length, BOOKMARK_NOTE_MAX);
  assert.ok(removeBookmark(spot.bookId, added.id, "p3"));
  assert.equal(removeBookmark(spot.bookId, added.id, "p3"), false);
  assert.deepEqual(readBookmarks(spot.bookId, "p3"), []);
  assert.equal(calls, 3);
  stop();
});

test("stored values are cleaned, never trusted", () => {
  const map = normalizeBookmarks({
    "librivox:1": [
      { id: "a", chapterId: "c1", chapterIndex: -3, offset: -1, note: 5, createdAt: 2 },
      { id: "a", chapterId: "c1" },
      { id: "b" },
      "junk",
    ],
    "": [{ id: "c", chapterId: "c1" }],
    other: "text",
  });
  assert.deepEqual(Object.keys(map), ["librivox:1"]);
  assert.equal(map["librivox:1"].length, 1);
  const [only] = map["librivox:1"];
  assert.equal(only.chapterIndex, 0);
  assert.equal(only.offset, 0);
  assert.equal(only.note, "");
  assert.equal(only.updatedAt, 2);
  assert.deepEqual(normalizeBookmarks([1]), {});
});

test("a bookmark finds its chapter by id first, then by index", () => {
  const chapters = [{ id: "c1" }, { id: "c2" }, { id: "c3" }];
  assert.deepEqual(bookmarkTarget(chapters, { chapterId: "c3", chapterIndex: 0, offset: 9 }), {
    chapterIndex: 2,
    offset: 9,
  });
  assert.deepEqual(bookmarkTarget(chapters, { chapterId: "gone", chapterIndex: 1, offset: 4 }), {
    chapterIndex: 1,
    offset: 4,
  });
  assert.equal(bookmarkTarget(chapters, { chapterId: "gone", chapterIndex: 7, offset: 4 }), null);
});

test("bookmarks survive a cleared WebView", () => {
  assert.ok(DURABLE_PREFIXES.includes("harbor.audiobooks.bookmarks.v1"));
});
