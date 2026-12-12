import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";
import type { AudiobookDownloads } from "@/lib/generated/audiobook-downloads-ipc";
import type { Audiobook } from "@/lib/audiobooks/types";

const calls: Array<{ cmd: string; args: unknown }> = [];
let list: AudiobookDownloads = { books: [], totalBytes: 0 };

(globalThis as unknown as { window: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd: string, args: unknown) => {
      calls.push({ cmd, args });
      if (cmd === "audiobooks_downloads_list") return list;
      return null;
    },
    convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
    transformCallback: () => 0,
  },
};

const downloads = await import("@/lib/audiobooks/downloads");

const book: Audiobook = {
  id: "librivox:42",
  source: "librivox",
  sourceBookId: "42",
  title: "The Book",
  authors: ["Ann Author"],
  narrators: [],
  genres: [],
  cover: "https://archive.org/cover.jpg",
  chapters: [
    { id: "s2", index: 1, title: "Two", streamUrl: "https://archive.org/2.mp3", readers: [] },
    { id: "s1", index: 0, title: "One", streamUrl: "https://archive.org/1.mp3", readers: [] },
  ],
};

function saved(patch: Partial<AudiobookDownloads["books"][number]> = {}) {
  return {
    bookId: book.id,
    title: book.title,
    chapterCount: 2,
    chaptersDone: 1,
    bytes: 5_000_000,
    downloading: false,
    cover: null,
    book: JSON.stringify(book),
    ...patch,
  };
}

test("only books whose chapters all stream can be downloaded", () => {
  assert.equal(downloads.canDownloadAudiobook(book), true);
  assert.equal(downloads.canDownloadAudiobook({ ...book, source: "local" }), false);
  assert.equal(downloads.canDownloadAudiobook({ ...book, recording: true }), false);
  assert.equal(downloads.canDownloadAudiobook({ ...book, chapters: [] }), false);
  const mixed = {
    ...book,
    chapters: [...book.chapters!, { ...book.chapters![0], id: "s3", streamUrl: "/books/3.mp3" }],
  };
  assert.equal(downloads.canDownloadAudiobook(mixed), false);
});

test("download arguments list chapters in play order and keep the book for offline use", () => {
  const args = downloads.downloadArgs(book);
  assert.equal(args.bookId, "librivox:42");
  assert.equal(args.cover, "https://archive.org/cover.jpg");
  assert.deepEqual(
    args.chapters.map((chapter) => chapter.id),
    ["s1", "s2"],
  );
  assert.equal(JSON.parse(args.book).id, book.id);
  assert.equal(downloads.downloadArgs({ ...book, cover: "asset://x.jpg" }).cover, null);
});

test("events move progress and the list keeps the last error", () => {
  let state = downloads.mergeDownloadList(
    { books: {}, totalBytes: 0, loaded: false },
    { books: [saved({ downloading: true })], totalBytes: 5_000_000 },
  );
  assert.equal(state.loaded, true);
  state = downloads.applyDownloadEvent(state, {
    bookId: book.id,
    phase: "downloading",
    chapterCount: 2,
    chaptersDone: 1,
    received: 50,
    total: 100,
    error: null,
  });
  const entry = state.books[book.id];
  assert.equal(downloads.downloadFraction(entry), 0.75);
  assert.equal(downloads.isDownloadComplete(entry), false);

  state = downloads.applyDownloadEvent(state, {
    bookId: book.id,
    phase: "failed",
    chapterCount: 2,
    chaptersDone: 1,
    received: 0,
    total: null,
    error: "HTTP 503",
  });
  assert.equal(state.books[book.id].downloading, false);
  assert.equal(state.books[book.id].error, "HTTP 503");
  state = downloads.mergeDownloadList(state, { books: [saved()], totalBytes: 5_000_000 });
  assert.equal(state.books[book.id].error, "HTTP 503", "a reread keeps the failure");

  const unknown = downloads.applyDownloadEvent(state, {
    bookId: "librivox:7",
    phase: "done",
    chapterCount: 1,
    chaptersDone: 1,
    received: 0,
    total: null,
    error: null,
  });
  assert.equal(unknown, state);
  assert.equal(
    downloads.isDownloadComplete(
      downloads.mergeDownloadList(state, {
        books: [saved({ chaptersDone: 2 })],
        totalBytes: 1,
      }).books[book.id],
    ),
    true,
  );
});

test("a saved copy opens offline with its local cover, and a bad one is refused", async () => {
  const copy = downloads.savedAudiobook(saved({ cover: "/cache/cover.jpg" }));
  assert.equal(copy?.title, "The Book");
  assert.equal(copy?.cover, `asset://localhost/${encodeURIComponent("/cache/cover.jpg")}`);
  assert.equal(copy?.chapters?.[0].streamUrl, "https://archive.org/2.mp3");
  assert.equal(downloads.savedAudiobook(saved({ book: "{" })), null);
  assert.equal(downloads.savedAudiobook(saved({ bookId: "librivox:7" })), null);
  assert.equal(downloads.savedAudiobook(null), null);

  list = { books: [saved()], totalBytes: 5_000_000 };
  const offline = await downloads.offlineAudiobook(book.id);
  assert.equal(offline?.id, book.id);
  assert.ok(calls.some((call) => call.cmd === "audiobooks_downloads_list"));
  assert.equal(await downloads.offlineAudiobook("librivox:7"), null);
});

test("delete and cancel name the book", async () => {
  await downloads.cancelAudiobookDownload(book.id);
  await downloads.deleteAudiobookDownload(book.id);
  const named = calls.filter((call) => call.cmd !== "audiobooks_downloads_list");
  assert.deepEqual(named.slice(-2), [
    { cmd: "audiobooks_download_cancel", args: { args: { bookId: book.id } } },
    { cmd: "audiobooks_download_delete", args: { args: { bookId: book.id } } },
  ]);
});

test("sizes read in megabytes, then gigabytes", () => {
  assert.equal(downloads.downloadSizeLabel(340_000_000, "en-US"), "340 MB");
  assert.equal(downloads.downloadSizeLabel(1_250_000_000, "en-US"), "1.3 GB");
  assert.equal(downloads.downloadSizeLabel(-5, "en-US"), "0 MB");
});
