import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";
import { chapterRows, rowAt, rowProgress } from "@/lib/audiobooks/chapter-rows";
import type { LocalAudiobook, LocalAudiobookScan } from "@/lib/generated/audiobooks-ipc";

type Call = { cmd: string; args: unknown };
const calls: Call[] = [];
let reply: (args: unknown) => Promise<LocalAudiobookScan> = async () => scan([]);

(globalThis as unknown as { window: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: (cmd: string, args: unknown) => {
      calls.push({ cmd, args });
      return reply(args);
    },
    convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
    transformCallback: () => 0,
  },
};

const local = await import("@/lib/audiobooks/local");
const sources = await import("@/lib/audiobooks/sources");
const library = await import("@/lib/audiobooks/library");

function raw(id: string, patch: Partial<LocalAudiobook> = {}): LocalAudiobook {
  return {
    id,
    folder: "/books",
    path: `/books/${id}`,
    title: `Book ${id}`,
    authors: ["Frank Herbert"],
    narrators: ["Scott Brick"],
    description: null,
    genres: [],
    language: null,
    cover: null,
    durationSec: 120,
    chapters: [
      { id: "c1", title: "One", path: `/books/${id}/1.mp3`, durationSec: 60, marks: [] },
      { id: "c2", title: "Two", path: `/books/${id}/2.mp3`, durationSec: 60, marks: [] },
    ],
    ...patch,
  };
}

function scan(
  books: LocalAudiobook[],
  patch: Partial<LocalAudiobookScan> = {},
): LocalAudiobookScan {
  return { books, missingFolders: [], unreadable: 0, truncated: false, ...patch };
}

test("a scanned book becomes the shared shape, playing its files from their paths", () => {
  const book = local.localAudiobook(
    raw("abc", {
      cover: "/cache/covers/abc.jpg",
      description: "A desert planet.",
      chapters: [
        {
          id: "f1",
          title: "Dune",
          path: "/books/Dune.m4b",
          durationSec: 3725,
          marks: [
            { title: "Opening", startSeconds: 0 },
            { title: "Chapter 1", startSeconds: 905 },
          ],
        },
      ],
      durationSec: 3725,
    }),
    (path) => `file:${path}`,
  );
  assert.equal(book.id, "local:abc");
  assert.equal(book.source, "local");
  assert.equal(book.sourceBookId, "abc");
  assert.equal(book.cover, "file:/cache/covers/abc.jpg");
  assert.equal(book.description, "A desert planet.");
  assert.equal(book.language, undefined);
  assert.equal(book.chapterCount, 1);
  assert.deepEqual(book.chapters?.[0], {
    id: "f1",
    index: 0,
    title: "Dune",
    streamUrl: "/books/Dune.m4b",
    durationSec: 3725,
    readers: [],
    marks: [
      { title: "Opening", startSeconds: 0 },
      { title: "Chapter 1", startSeconds: 905 },
    ],
  });
});

test("unknown lengths stay unknown instead of reading as zero", () => {
  const book = local.localAudiobook(
    raw("x", {
      durationSec: 0,
      chapters: [{ id: "a", title: "", path: "/a.mp3", durationSec: 0, marks: [] }],
    }),
  );
  assert.equal(book.durationSec, undefined);
  assert.equal(book.chapters?.[0].durationSec, undefined);
  assert.equal(book.chapters?.[0].marks, undefined);
});

test("chapter rows list an M4B's markers and a plain file as one row", () => {
  const rows = chapterRows([
    {
      id: "m4b",
      index: 0,
      title: "Dune",
      streamUrl: "/books/Dune.m4b",
      durationSec: 1000,
      marks: [
        { title: "Two", startSeconds: 400 },
        { title: "One", startSeconds: 0 },
      ],
    },
    { id: "mp3", index: 1, title: "Epilogue", streamUrl: "/books/e.mp3", readers: ["Ann"] },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.key, row.fileIndex, row.start, row.durationSec, row.title]),
    [
      ["m4b:0", 0, 0, 400, "One"],
      ["m4b:1", 0, 400, 600, "Two"],
      ["mp3", 1, 0, undefined, "Epilogue"],
    ],
  );
  assert.deepEqual(rows[2].readers, ["Ann"]);

  assert.equal(rowAt(rows, 0, 10), 0);
  assert.equal(rowAt(rows, 0, 399.9), 1, "a marker just ahead already counts");
  assert.equal(rowAt(rows, 0, 900), 1);
  assert.equal(rowAt(rows, 1, 5), 2);
  assert.equal(rowAt(rows, 4, 0), -1);
  assert.equal(rowProgress(rows[1], 550), 0.25);
  assert.equal(rowProgress(rows[2], 30), 0, "unknown length shows no bar");
});

test("adding a folder is idempotent and names it after its last segment", () => {
  localStorage.clear();
  assert.equal(sources.folderName("C:\\Users\\me\\Audiobooks\\"), "Audiobooks");
  assert.equal(sources.folderName("/home/me/Books"), "Books");
  assert.ok(sources.addAudiobookFolder("/home/me/Books"));
  assert.ok(sources.addAudiobookFolder(" /home/me/Books "));
  assert.equal(sources.addAudiobookFolder("  "), false);
  const folders = sources.listAudiobookFolders();
  assert.equal(folders.length, 1);
  assert.equal(folders[0].name, "Books");
  assert.equal(folders[0].kind, "local");
  // LibriVox stays on: the saved list keeps it alongside the new folder.
  assert.ok(sources.hasAudiobookLibriVox());
});

test("scans pass every folder, join a running scan and resolve book pages", async () => {
  localStorage.clear();
  calls.length = 0;
  let release: () => void = () => {};
  reply = (args) =>
    new Promise((resolve) => {
      release = () =>
        resolve(
          scan(
            (args as { args: { folders: string[] } }).args.folders.length > 1
              ? [raw("a"), raw("b", { title: "Dune Messiah" })]
              : [raw("a")],
            { unreadable: 2 },
          ),
        );
    });
  sources.addAudiobookFolder("/books");
  sources.addAudiobookFolder("/more");
  const first = local.scanLocalAudiobooks();
  const second = local.scanLocalAudiobooks();
  assert.equal(first, second, "the same folders share one scan");
  assert.equal(local.getLocalLibrary().scanning, true);
  release();
  const done = await first;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "audiobooks_local_scan");
  assert.deepEqual(calls[0].args, { args: { folders: ["/books", "/more"] } });
  assert.equal(done.scanning, false);
  assert.equal(done.unreadable, 2);
  assert.deepEqual(
    done.books.map((book) => book.id),
    ["local:a", "local:b"],
  );

  const page = await library.loadAudiobook("local:b");
  assert.equal(page?.title, "Dune Messiah");
  assert.equal(calls.length, 1, "a book page reuses the finished scan");
  assert.equal(await library.loadAudiobook("local:gone"), null);

  assert.deepEqual(
    local.searchLocalAudiobooks(done.books, "brick b").map((book) => book.id),
    ["local:a", "local:b"],
  );
  assert.deepEqual(
    local.searchLocalAudiobooks(done.books, "MESSIAH dune").map((book) => book.id),
    ["local:b"],
  );
});

test("removing a folder rescans the rest, and the last one empties the shelf", async () => {
  calls.length = 0;
  reply = async () => scan([raw("a")]);
  const folder = sources.listAudiobookFolders().find((source) => source.location === "/more");
  assert.ok(folder);
  sources.removeAudiobookSource(folder.id);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].args, { args: { folders: ["/books"] } });
  assert.deepEqual(
    local.getLocalLibrary().books.map((book) => book.id),
    ["local:a"],
  );

  const last = sources.listAudiobookFolders()[0];
  sources.removeAudiobookSource(last.id);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls.length, 1, "no folders means no native call");
  assert.deepEqual(local.getLocalLibrary().books, []);
});

test("a failed scan keeps the error for the folders panel and fails the book page", async () => {
  localStorage.clear();
  reply = async () => {
    throw new Error("FFmpeg was not found");
  };
  sources.addAudiobookFolder("/broken");
  const result = await local.scanLocalAudiobooks();
  assert.equal(result.error, "FFmpeg was not found");
  assert.equal(result.scanning, false);
  await assert.rejects(library.loadAudiobook("local:a"), /FFmpeg was not found/);
});

test("remembered folder books stay valid for Continue Listening", () => {
  localStorage.clear();
  library.rememberAudiobook(local.localAudiobook(raw("a")));
  assert.deepEqual(
    library.readRememberedAudiobooks().map((book) => [book.id, book.source]),
    [["local:a", "local"]],
  );
});
