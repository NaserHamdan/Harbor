// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import test from "node:test";
import "./_localstorage-stub";
import { librivoxDetail, librivoxList } from "./fixtures/librivox";

// Off Harbor's own site a browser build fetches the feed directly, which is what this checks.
const testWindow = ((globalThis as { window?: object }).window ??= new EventTarget());
if (!("location" in testWindow)) Object.assign(testWindow, { location: { hostname: "app.test" } });

const librivox = await import("../src/lib/audiobooks/librivox.ts");
const sources = await import("../src/lib/audiobooks/sources.ts");

type Reply = { status?: number; body: unknown };

function mockFeed(reply: (url: URL) => Reply) {
  const original = globalThis.fetch;
  const calls: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    calls.push(url);
    const { status = 200, body } = reply(url);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

test("latest asks the feed for one page of newest JSON records with covers", async () => {
  const feed = mockFeed(() => ({ body: librivoxList }));
  try {
    await librivox.libriVoxLatest(64);
    const [call] = feed.calls;
    assert.equal(call.origin + call.pathname, "https://librivox.org/api/feed/audiobooks");
    assert.equal(call.searchParams.get("format"), "json");
    assert.equal(call.searchParams.get("coverart"), "1");
    assert.equal(call.searchParams.get("sort_order"), "desc");
    assert.equal(call.searchParams.get("since"), "1", "only finished books");
    assert.equal(call.searchParams.get("limit"), String(librivox.LIBRIVOX_PAGE_SIZE));
    assert.equal(call.searchParams.get("offset"), "64");
    assert.equal(call.searchParams.get("extended"), null, "lists skip the heavy section data");
  } finally {
    feed.restore();
  }
});

test("list records map to the shared book shape and drop entries without an id", async () => {
  const feed = mockFeed(() => ({ body: librivoxList }));
  try {
    const books = await librivox.libriVoxLatest(0);
    assert.deepEqual(
      books.map((book) => book.id),
      ["librivox:52", "librivox:7"],
    );
    const [emma, poems] = books;
    assert.equal(emma.source, "librivox");
    assert.equal(emma.sourceBookId, "52");
    assert.deepEqual(emma.authors, ["Jane Austen"]);
    assert.equal(emma.description, "Emma Woodhouse is handsome, clever & rich.\n\nSecond line.");
    assert.equal(emma.cover, "https://archive.org/download/emma_solo_librivox/emma_1001.jpg");
    assert.equal(emma.pageUrl, "https://librivox.org/emma-by-jane-austen/");
    assert.equal(emma.durationSec, 112530);
    assert.equal(emma.chapterCount, 55);
    assert.equal(emma.chapters, undefined, "chapters load with the detail only");
    assert.deepEqual(poems.authors, ["Anonymous"]);
    assert.equal(poems.description, undefined);
    assert.equal(poems.durationSec, undefined);
  } finally {
    feed.restore();
  }
});

test("detail returns chapters in section order with playable https links", async () => {
  const feed = mockFeed(() => ({ body: librivoxDetail }));
  try {
    const book = await librivox.libriVoxDetail("librivox:52");
    const call = feed.calls[0];
    assert.equal(call.searchParams.get("id"), "52");
    assert.equal(call.searchParams.get("extended"), "1");
    assert.ok(book);
    assert.deepEqual(
      book.chapters?.map((chapter) => [chapter.id, chapter.index, chapter.title]),
      [
        ["902", 0, "Chapter 1"],
        ["903", 1, "Chapter 2"],
        ["904", 2, ""],
      ],
      "a section with no file anywhere is left out",
    );
    const [one, two, three] = book.chapters!;
    assert.equal(
      one.streamUrl,
      "https://www.archive.org/download/emma_solo_librivox/emma_01_austen_64kb.mp3",
    );
    assert.equal(
      two.streamUrl,
      "https://archive.org/download/emma_solo_librivox/emma_02_austen_64kb.mp3",
      "an empty listen_url falls back to the archive.org item and file name",
    );
    assert.equal(one.durationSec, 1830);
    assert.equal(two.durationSec, 1205);
    assert.equal(three.durationSec, undefined);
    assert.deepEqual(one.readers, ["Sherry Crowther"]);
    assert.deepEqual(book.narrators, ["Sherry Crowther", "Kara Shallenberg"]);
    assert.deepEqual(book.genres, ["General Fiction", "Romance"]);
    assert.equal(book.chapterCount, 3);
  } finally {
    feed.restore();
  }
});

test("detail rejects ids that are not LibriVox numbers without a request", async () => {
  const feed = mockFeed(() => ({ body: librivoxDetail }));
  try {
    assert.equal(await librivox.libriVoxDetail("gutendex:52"), null);
    assert.equal(await librivox.libriVoxDetail("52&title=x"), null);
    assert.equal(feed.calls.length, 0);
  } finally {
    feed.restore();
  }
});

test("search merges title and author matches without duplicates", async () => {
  const feed = mockFeed((url) => ({
    body: url.searchParams.has("title")
      ? librivoxList
      : {
          books: [
            librivoxList.books[2],
            { ...librivoxList.books[0], id: "99", title: "Persuasion" },
          ],
        },
  }));
  try {
    const books = await librivox.libriVoxSearch("  austen ", 0);
    assert.deepEqual(
      feed.calls.map((call) => call.searchParams.get("title") ?? call.searchParams.get("author")),
      ["^austen", "austen"],
    );
    assert.deepEqual(
      books.map((book) => book.id),
      ["librivox:52", "librivox:7", "librivox:99"],
    );
  } finally {
    feed.restore();
  }
});

test("books being recorded are marked and can be included in the latest list", async () => {
  const feed = mockFeed(() => ({
    body: {
      books: [
        { ...librivoxList.books[0], url_zip_file: "https://archive.org/compress/x.zip" },
        { ...librivoxList.books[2], url_zip_file: "" },
      ],
    },
  }));
  try {
    const books = await librivox.libriVoxLatest(0, undefined, true);
    assert.equal(feed.calls[0].searchParams.get("since"), null, "no catalogue filter");
    assert.deepEqual(
      books.map((book) => book.recording),
      [undefined, true],
    );
  } finally {
    feed.restore();
  }
});

test("title search is a prefix match that ignores a leading article", async () => {
  const feed = mockFeed(() => ({ body: { books: [] } }));
  try {
    await librivox.libriVoxSearch("The Adventures", 0);
    await librivox.libriVoxSearch("an", 0);
    assert.deepEqual(
      feed.calls
        .map((call) => call.searchParams.get("title"))
        .filter((title): title is string => title !== null),
      ["^Adventures", "^an"],
    );
  } finally {
    feed.restore();
  }
});

test("an empty search shows the latest books", async () => {
  const feed = mockFeed(() => ({ body: librivoxList }));
  try {
    await librivox.libriVoxSearch("   ", 0);
    assert.equal(feed.calls.length, 1);
    assert.equal(feed.calls[0].searchParams.get("sort_order"), "desc");
  } finally {
    feed.restore();
  }
});

test("no matches is an empty page, while server errors still throw", async () => {
  let status = 404;
  const feed = mockFeed(() => ({ status, body: { error: "Audiobooks could not be found" } }));
  try {
    assert.deepEqual(await librivox.libriVoxSearch("zzzz", 0), []);
    assert.equal(await librivox.libriVoxDetail("123456789"), null);
    status = 429;
    await assert.rejects(librivox.libriVoxLatest(0), /LibriVox 429/);
  } finally {
    feed.restore();
  }
});

test("durations read as seconds or clock time and reject junk", () => {
  assert.equal(librivox.parseLibriVoxDuration("01:02:03"), 3723);
  assert.equal(librivox.parseLibriVoxDuration("12:30"), 750);
  assert.equal(librivox.parseLibriVoxDuration(" 95 "), 95);
  assert.equal(librivox.parseLibriVoxDuration(42), 42);
  assert.equal(librivox.parseLibriVoxDuration("0"), undefined);
  assert.equal(librivox.parseLibriVoxDuration("ab:cd"), undefined);
  assert.equal(librivox.parseLibriVoxDuration("1:2:3:4"), undefined);
  assert.equal(librivox.parseLibriVoxDuration(null), undefined);
});

test("LibriVox is on by default and stays removed once removed", () => {
  localStorage.removeItem("harbor.audiobooks.sources.v1");
  assert.deepEqual(
    sources.listAudiobookSources().map((source) => source.id),
    ["librivox"],
  );
  assert.equal(sources.hasAudiobookLibriVox(), true);

  let changes = 0;
  const unsubscribe = sources.subscribeAudiobookSources(() => changes++);
  sources.removeAudiobookSource("librivox");
  assert.deepEqual(sources.listAudiobookSources(), []);
  assert.equal(sources.hasAudiobookLibriVox(), false);

  assert.equal(sources.addAudiobookLibriVox(), true);
  assert.equal(sources.addAudiobookLibriVox(), true);
  assert.deepEqual(
    sources.listAudiobookSources().map((source) => source.kind),
    ["librivox"],
    "adding twice keeps one entry",
  );
  unsubscribe();
  assert.equal(changes, 2);
});

test("a damaged source list reads as empty rather than throwing", () => {
  localStorage.setItem("harbor.audiobooks.sources.v1", "{not json");
  assert.deepEqual(sources.listAudiobookSources(), []);
  localStorage.setItem(
    "harbor.audiobooks.sources.v1",
    JSON.stringify([{ id: "x", name: "X", kind: "spotify", location: "x" }, null]),
  );
  assert.deepEqual(sources.listAudiobookSources(), []);
  localStorage.removeItem("harbor.audiobooks.sources.v1");
});
