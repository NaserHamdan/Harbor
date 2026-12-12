import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";

type Request = {
  origin: string;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};
type Reply = { status: number; body?: unknown };

const requests: Request[] = [];
let route: (request: Request) => Reply = () => ({ status: 404 });

(globalThis as unknown as { window: unknown }).window = {
  __TAURI_INTERNALS__: {
    invoke: async (cmd: string, payload: { args: Request }) => {
      if (cmd !== "media_server_request") throw new Error(`unexpected ${cmd}`);
      requests.push(payload.args);
      const reply = route(payload.args);
      return {
        status: reply.status,
        headers: {},
        body: reply.body === undefined ? "" : JSON.stringify(reply.body),
      };
    },
    transformCallback: () => 0,
  },
  addEventListener: () => {},
  removeEventListener: () => {},
};

const abs = await import("@/lib/audiobooks/audiobookshelf");
const servers = await import("@/lib/audiobooks/servers");
const sync = await import("@/lib/audiobooks/server-sync");
const progressSync = await import("@/lib/audiobooks/progress-sync");
const progress = await import("@/lib/audiobooks/progress");
const library = await import("@/lib/audiobooks/library");
const { activeProfileId } = await import("@/lib/active-profile-id");

const ORIGIN = "http://192.168.1.20:13378";
const ITEM = "li_1";

const server: import("@/lib/audiobooks/servers").AudiobookServer = {
  id: "s1",
  profileId: activeProfileId(),
  kind: "audiobookshelf",
  origin: ORIGIN,
  name: "Home",
  username: "naser",
};

// Two files; the book's chapters: one inside file 1, two inside file 2.
const expandedItem = {
  id: ITEM,
  mediaType: "book",
  updatedAt: 1700,
  media: {
    coverPath: "/metadata/items/li_1/cover.jpg",
    duration: 600,
    metadata: {
      title: "Dune",
      authors: [{ id: "a1", name: "Frank Herbert" }],
      narrators: ["Scott Brick", "Simon Vance"],
      series: [{ id: "se1", name: "Dune", sequence: "1" }],
      genres: ["Science Fiction"],
      description: "A desert planet.",
      language: "English",
    },
    tracks: [
      { index: 1, ino: "111", startOffset: 0, duration: 200, title: "Part 1.mp3" },
      { index: 2, ino: "222", startOffset: 200, duration: 400, title: "Part 2.mp3" },
    ],
    chapters: [
      { id: 0, title: "Book One", start: 0, end: 200 },
      { id: 1, title: "Book Two", start: 200, end: 350 },
      { id: 2, title: "Book Three", start: 350, end: 600 },
    ],
  },
};

function reset(
  tokens: import("@/lib/audiobooks/servers").ServerTokens | null = {
    accessToken: "access-1",
    refreshToken: "refresh-1",
  },
) {
  requests.length = 0;
  localStorage.clear();
  if (tokens) servers.saveAudiobookServer(server, tokens);
}

test("an expanded item becomes the shared shape with files as chapters and book chapters as marks", () => {
  const book = abs.audiobookshelfBook(server, expandedItem, "tok");
  assert.ok(book);
  assert.equal(book.id, "audiobookshelf:s1:li_1");
  assert.equal(book.source, "audiobookshelf");
  assert.deepEqual(book.authors, ["Frank Herbert"]);
  assert.deepEqual(book.narrators, ["Scott Brick", "Simon Vance"]);
  assert.deepEqual(book.series, [{ name: "Dune", sequence: "1", id: "se1" }]);
  assert.equal(book.cover, `${ORIGIN}/api/items/li_1/cover?ts=1700`);
  assert.equal(book.chapters?.length, 2);
  const [one, two] = book.chapters!;
  assert.equal(one.id, "111");
  assert.equal(one.title, "Book One");
  assert.equal(one.streamUrl, `${ORIGIN}/api/items/li_1/file/111?token=tok`);
  assert.equal(one.marks, undefined);
  assert.deepEqual(two.marks, [
    { title: "Book Two", startSeconds: 0 },
    { title: "Book Three", startSeconds: 150 },
  ]);
  assert.equal(two.title, "Part 2.mp3");
});

test("a minified list item has no chapters and splits its joined names", () => {
  const book = abs.audiobookshelfBook(server, {
    id: "li_2",
    mediaType: "book",
    media: {
      metadata: {
        title: "Emma",
        authorName: "Jane Austen, Someone Else",
        narratorName: "Kate Reading",
        seriesName: "Classics #4",
      },
      numTracks: 3,
    },
  });
  assert.ok(book);
  assert.equal(book.chapters, undefined);
  assert.equal(book.chapterCount, 3);
  assert.equal(book.cover, undefined);
  assert.deepEqual(book.authors, ["Jane Austen", "Someone Else"]);
  assert.deepEqual(book.series, [{ name: "Classics", sequence: "4" }]);
});

test("podcasts and items without a title are skipped", () => {
  assert.equal(
    abs.audiobookshelfBook(server, {
      id: "p",
      mediaType: "podcast",
      media: { metadata: { title: "x" } },
    }),
    null,
  );
  assert.equal(abs.audiobookshelfBook(server, { id: "q", media: { metadata: {} } }), null);
});

test("positions convert between the server's book time and Harbor's file and offset", () => {
  const book = abs.audiobookshelfBook(server, expandedItem, "tok")!;
  const remote = abs.progressFromServer(book, {
    libraryItemId: ITEM,
    currentTime: 260,
    progress: 260 / 600,
    isFinished: false,
    lastUpdate: 5000,
  });
  assert.ok(remote);
  assert.equal(remote.chapterId, "222");
  assert.equal(remote.chapterIndex, 1);
  assert.equal(remote.offset, 60);
  assert.equal(remote.updatedAt, 5000);
  assert.deepEqual(abs.progressToServer(book, remote), {
    currentTime: 260,
    duration: 600,
    progress: 260 / 600,
    isFinished: false,
  });
  assert.equal(abs.progressFromServer(book, { currentTime: 0, isFinished: false }), null);
  assert.equal(abs.progressFromServer(book, { currentTime: 10, episodeId: "e" }), null);
});

test("signing in with a password keeps both tokens and names the server by its host", async () => {
  reset(null);
  route = (request) => {
    if (request.url.endsWith("/login")) {
      assert.equal(request.headers?.["x-return-tokens"], "true");
      assert.deepEqual(JSON.parse(request.body!), { username: "naser", password: "pw" });
      return {
        status: 200,
        body: { user: { id: "u1", username: "naser", accessToken: "a", refreshToken: "r" } },
      };
    }
    return { status: 404 };
  };
  const signed = await abs.signInToAudiobookshelf(
    { origin: "192.168.1.20:13378/", username: "naser", password: "pw" },
    activeProfileId(),
  );
  assert.equal(signed.origin, ORIGIN);
  assert.equal(signed.name, "192.168.1.20:13378");
  assert.deepEqual(servers.audiobookServerTokens(signed), { accessToken: "a", refreshToken: "r" });
  assert.deepEqual(servers.listAudiobookServers(), [signed]);
  // The token is a secret: never in the server list itself.
  assert.equal(localStorage.getItem("harbor.audiobooks.servers.v1")?.includes('"a"'), false);
});

test("a rejected password and a dead server fail differently", async () => {
  reset(null);
  route = () => ({ status: 401 });
  await assert.rejects(
    abs.signInToAudiobookshelf({ origin: ORIGIN, username: "x", password: "y" }, "p"),
    (error: unknown) =>
      error instanceof abs.AudiobookshelfSignInError && error.reason === "credentials",
  );
  route = () => {
    throw new Error("connection refused");
  };
  await assert.rejects(
    abs.signInToAudiobookshelf({ origin: ORIGIN, apiKey: "k" }, "p"),
    (error: unknown) =>
      error instanceof abs.AudiobookshelfSignInError && error.reason === "unreachable",
  );
  assert.equal(servers.listAudiobookServers("p").length, 0);
});

test("an expired access token is refreshed once and the request retried", async () => {
  reset();
  route = (request) => {
    if (request.url.endsWith("/auth/refresh")) {
      assert.equal(request.headers?.["x-refresh-token"], "refresh-1");
      return {
        status: 200,
        body: { user: { accessToken: "access-2", refreshToken: "refresh-2" } },
      };
    }
    if (request.url.endsWith("/api/libraries")) {
      if (request.headers?.Authorization !== "Bearer access-2") return { status: 401 };
      return {
        status: 200,
        body: {
          libraries: [
            { id: "l1", name: "Books", mediaType: "book" },
            { id: "l2", name: "Pods", mediaType: "podcast" },
          ],
        },
      };
    }
    return { status: 404 };
  };
  const provider = abs.audiobookshelfProvider;
  assert.deepEqual(await provider.libraries(server), [{ id: "l1", name: "Books" }]);
  assert.deepEqual(servers.audiobookServerTokens(server), {
    accessToken: "access-2",
    refreshToken: "refresh-2",
  });
  assert.equal(requests.filter((r) => r.url.endsWith("/auth/refresh")).length, 1);
});

test("a refused refresh marks the server signed out", async () => {
  reset();
  route = () => ({ status: 401 });
  await assert.rejects(
    abs.audiobookshelfProvider.libraries(server),
    abs.AudiobookshelfSignedOutError,
  );
  assert.equal(servers.listAudiobookServers()[0].signedOut, true);
});

test("opening a server book takes the server's newer position, and saves push back", async () => {
  reset();
  let patched: unknown = null;
  route = (request) => {
    if (request.url.endsWith(`/api/items/${ITEM}?expanded=1`))
      return { status: 200, body: expandedItem };
    if (request.url.endsWith(`/api/me/progress/${ITEM}`)) {
      if (request.method === "PATCH") {
        patched = JSON.parse(request.body!);
        return { status: 200 };
      }
      return {
        status: 200,
        body: {
          libraryItemId: ITEM,
          currentTime: 260,
          progress: 0.43,
          isFinished: false,
          lastUpdate: 9000,
        },
      };
    }
    return { status: 404 };
  };
  const id = "audiobookshelf:s1:li_1";
  // An older local position loses to the server's.
  progress.writeBookProgress({
    bookId: id,
    chapterId: "111",
    chapterIndex: 0,
    offset: 50,
    percent: 0.08,
    speed: 1.5,
    finished: false,
    updatedAt: 8000,
  });
  const book = await library.loadAudiobook(id);
  assert.ok(book?.chapters?.[0].streamUrl.includes("token=access-1"));
  const merged = progress.readBookProgress(id)!;
  assert.equal(merged.chapterId, "222");
  assert.equal(merged.offset, 60);
  assert.equal(merged.speed, 1.5, "the listener's speed is kept");

  progressSync.saveBookProgress({ ...merged, offset: 100, updatedAt: 10_000 }, true, 10_000);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(patched, { currentTime: 300, duration: 600, progress: 0.5, isFinished: false });
});

test("a newer local position is kept when the book opens", async () => {
  reset();
  route = (request) => {
    if (request.url.endsWith("?expanded=1")) return { status: 200, body: expandedItem };
    if (request.url.endsWith(`/api/me/progress/${ITEM}`))
      return { status: 200, body: { libraryItemId: ITEM, currentTime: 260, lastUpdate: 100 } };
    return { status: 404 };
  };
  const id = "audiobookshelf:s1:li_1";
  progress.writeBookProgress({
    bookId: id,
    chapterId: "111",
    chapterIndex: 0,
    offset: 50,
    percent: 0.08,
    speed: 1,
    finished: false,
    updatedAt: 8000,
  });
  await library.loadAudiobook(id);
  assert.equal(progress.readBookProgress(id)?.offset, 50);
});

test("pulling the server's list loads books another device moved", async () => {
  reset();
  route = (request) => {
    if (request.url.endsWith("/api/me"))
      return {
        status: 200,
        body: { mediaProgress: [{ libraryItemId: ITEM, currentTime: 260, lastUpdate: 9000 }] },
      };
    if (request.url.endsWith("?expanded=1")) return { status: 200, body: expandedItem };
    if (request.url.endsWith(`/api/me/progress/${ITEM}`))
      return { status: 200, body: { libraryItemId: ITEM, currentTime: 260, lastUpdate: 9000 } };
    return { status: 404 };
  };
  const books = await sync.pullServerProgress(0, true);
  assert.deepEqual(
    books.map((book) => book.id),
    ["audiobookshelf:s1:li_1"],
  );
  assert.equal(progress.readBookProgress("audiobookshelf:s1:li_1")?.chapterIndex, 1);
  // Nothing new on the next pull: no book is fetched again.
  requests.length = 0;
  await sync.pullServerProgress(0, true);
  assert.equal(requests.filter((r) => r.url.includes("expanded")).length, 0);
});

test("server book ids round-trip and other ids are not server ids", () => {
  assert.deepEqual(servers.parseServerBookId("audiobookshelf:s1:li:1"), {
    kind: "audiobookshelf",
    serverId: "s1",
    itemId: "li:1",
  });
  assert.equal(servers.parseServerBookId("librivox:123"), null);
  assert.equal(servers.parseServerBookId("local:abc"), null);
});
