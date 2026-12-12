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

const jf = await import("@/lib/audiobooks/jellyfin");
const plex = await import("@/lib/audiobooks/plex");
const files = await import("@/lib/audiobooks/server-file-progress");
const servers = await import("@/lib/audiobooks/servers");
const providers = await import("@/lib/audiobooks/server-providers");
const library = await import("@/lib/audiobooks/library");
const connections = await import("@/lib/media-server/connections");
const { activeProfileId } = await import("@/lib/active-profile-id");

type Server = import("@/lib/audiobooks/servers").AudiobookServer;

const JF = "http://192.168.1.30:8096";
const PLEX = "http://192.168.1.40:32400";

const jfServer: Server = {
  id: "j1",
  profileId: activeProfileId(),
  kind: "jellyfin",
  origin: JF,
  name: "Den",
  username: "naser",
  userId: "u1",
};
const plexServer: Server = {
  id: "p1",
  profileId: activeProfileId(),
  kind: "plex",
  origin: PLEX,
  name: "Attic",
  username: "",
};

function reset() {
  requests.length = 0;
  localStorage.clear();
  servers.saveAudiobookServer(jfServer, { accessToken: "jtok" });
  servers.saveAudiobookServer(plexServer, { accessToken: "ptok" });
}

function path(request: Request): string {
  const url = new URL(request.url);
  return url.pathname;
}

function query(request: Request): URLSearchParams {
  return new URL(request.url).searchParams;
}

// Jellyfin: folder "Dune" holds two parts; an author folder holds two single-file books.
const part1 = {
  Id: "f1",
  Name: "Part 1",
  Type: "AudioBook",
  ParentId: "dune",
  Album: "Dune",
  AlbumArtist: "Frank Herbert",
  IndexNumber: 1,
  RunTimeTicks: 200 * 10_000_000,
  DateCreated: "2026-01-02T00:00:00Z",
  People: [{ Name: "Scott Brick", Type: "Composer" }],
  UserData: { PlaybackPositionTicks: 0, Played: true, LastPlayedDate: "2026-02-01T10:00:00Z" },
};
const part2 = {
  Id: "f2",
  Name: "Part 2",
  Type: "AudioBook",
  ParentId: "dune",
  Album: "Dune",
  AlbumArtist: "Frank Herbert",
  IndexNumber: 2,
  RunTimeTicks: 400 * 10_000_000,
  DateCreated: "2026-01-02T00:00:00Z",
  Chapters: [
    { Name: "Book Two", StartPositionTicks: 0 },
    { Name: "Book Three", StartPositionTicks: 150 * 10_000_000 },
  ],
  UserData: {
    PlaybackPositionTicks: 60 * 10_000_000,
    Played: false,
    LastPlayedDate: "2026-02-01T11:00:00Z",
  },
};
const emma = {
  Id: "e1",
  Name: "Emma",
  Type: "AudioBook",
  ParentId: "austen",
  Album: "Emma",
  AlbumArtist: "Jane Austen",
  DateCreated: "2026-01-01T00:00:00Z",
};
const persuasion = { ...emma, Id: "p9", Name: "Persuasion", Album: "Persuasion" };
const loose = { ...emma, Id: "l1", Name: "Loose", Album: "", ParentId: "lib" };

test("Jellyfin files of one folder and album are one book; other files stand alone", () => {
  const groups = jf.groupJellyfinFiles([part2, emma, part1, persuasion, loose], new Set(["lib"]));
  assert.deepEqual(
    groups.map((group) => [group.folderId, group.files.map((file) => file.Id)]),
    [
      ["dune", ["f1", "f2"]],
      [undefined, ["e1"]],
      [undefined, ["p9"]],
      [undefined, ["l1"]],
    ],
  );
});

test("a Jellyfin folder book has one chapter per file, its markers and a signed stream link", () => {
  const book = jf.jellyfinBook(
    jfServer,
    { folderId: "dune", files: [part1, part2] },
    { Id: "dune", Name: "Dune (Unabridged)", ImageTags: { Primary: "tag1" } },
    "jtok",
  );
  assert.ok(book);
  assert.equal(book.id, "jellyfin:j1:dune");
  assert.equal(book.title, "Dune");
  assert.deepEqual(book.authors, ["Frank Herbert"]);
  assert.deepEqual(book.narrators, ["Scott Brick"]);
  assert.equal(book.durationSec, 600);
  assert.equal(book.cover, `${JF}/Items/dune/Images/Primary?tag=tag1&maxHeight=600&quality=90`);
  assert.equal(book.chapters?.length, 2);
  assert.equal(book.chapters![0].streamUrl, `${JF}/Audio/f1/stream?static=true&ApiKey=jtok`);
  assert.equal(book.chapters![0].marks, undefined);
  assert.deepEqual(book.chapters![1].marks, [
    { title: "Book Two", startSeconds: 0 },
    { title: "Book Three", startSeconds: 150 },
  ]);
  // Listed without a token, a book has no chapters, so no link can leak into the cache.
  assert.equal(jf.jellyfinBook(jfServer, { files: [emma] })?.chapters, undefined);
});

test("file positions become one book position", () => {
  const book = {
    id: "b",
    chapters: [
      { id: "a", index: 0, title: "", streamUrl: "", durationSec: 100, readers: [] },
      { id: "b", index: 1, title: "", streamUrl: "", durationSec: 100, readers: [] },
      { id: "c", index: 2, title: "", streamUrl: "", durationSec: 200, readers: [] },
    ],
  };
  const partway = files.bookProgressFromFiles(book, [
    { chapterId: "a", positionSec: 0, played: true, playedAt: 10 },
    { chapterId: "b", positionSec: 40, played: false, playedAt: 20 },
    { chapterId: "c", positionSec: 5, played: false, playedAt: 15 },
  ]);
  assert.equal(partway?.chapterId, "b");
  assert.equal(partway?.offset, 40);
  assert.equal(partway?.percent, 140 / 400);
  assert.equal(partway?.updatedAt, 20);
  const next = files.bookProgressFromFiles(book, [
    { chapterId: "a", positionSec: 0, played: true, playedAt: 10 },
  ]);
  assert.equal(next?.chapterId, "b");
  assert.equal(next?.offset, 0);
  assert.equal(next?.finished, false);
  const done = files.bookProgressFromFiles(book, [
    { chapterId: "c", positionSec: 0, played: true, playedAt: 30 },
  ]);
  assert.equal(done?.finished, true);
  assert.equal(done?.percent, 1);
  assert.equal(files.bookProgressFromFiles(book, []), null);
});

test("moving to another file marks the files passed heard, or clears them going back", () => {
  const book = {
    chapters: ["a", "b", "c", "d"].map((id, index) => ({
      id,
      index,
      title: "",
      streamUrl: "",
      readers: [],
    })),
  };
  const at = (chapterIndex: number, offset = 12) => ({
    chapterId: book.chapters[chapterIndex].id,
    chapterIndex,
    offset,
    finished: false,
  });
  assert.deepEqual(files.fileWritesFor(book, at(2), 0), [
    { chapterId: "a", positionSec: 0, played: true },
    { chapterId: "b", positionSec: 0, played: true },
    { chapterId: "c", positionSec: 12, played: false },
  ]);
  assert.deepEqual(files.fileWritesFor(book, at(1), 3), [
    { chapterId: "c", positionSec: 0, played: false },
    { chapterId: "d", positionSec: 0, played: false },
    { chapterId: "b", positionSec: 12, played: false },
  ]);
  assert.deepEqual(files.fileWritesFor(book, at(1)), [
    { chapterId: "b", positionSec: 12, played: false },
  ]);
  assert.deepEqual(files.fileWritesFor(book, { ...at(3), finished: true }, 3), [
    { chapterId: "d", positionSec: 0, played: true },
  ]);
});

test("Jellyfin opens a folder book with the server's position and pushes each file it moves through", async () => {
  reset();
  route = (request) => {
    const p = path(request);
    assert.match(request.headers?.Authorization ?? "", /Token="jtok"/);
    if (p === "/Users/u1/Items/dune")
      return { status: 200, body: { Id: "dune", Type: "Folder", Name: "Dune" } };
    if (p === "/Users/u1/Items" && query(request).get("ParentId") === "dune")
      return { status: 200, body: { Items: [part2, part1] } };
    if (p.startsWith("/UserItems/")) return { status: 204 };
    return { status: 404 };
  };
  const provider = providers.audiobookServerProvider("jellyfin");
  const book = await provider.detail(jfServer, "dune");
  assert.ok(book);
  assert.deepEqual(
    book.chapters?.map((chapter) => chapter.id),
    ["f1", "f2"],
  );
  const remote = await provider.progress(jfServer, book);
  assert.equal(remote?.chapterId, "f2");
  assert.equal(remote?.offset, 60);
  assert.equal(remote?.updatedAt, Date.parse("2026-02-01T11:00:00Z"));
  requests.length = 0;
  // Back to the first file: the second one is cleared so it no longer looks like the spot.
  await provider.pushProgress(jfServer, book, {
    ...remote!,
    chapterId: "f1",
    chapterIndex: 0,
    offset: 30,
    updatedAt: Date.parse("2026-02-02T00:00:00Z"),
  });
  const writes = requests.map((request) => ({
    path: path(request),
    user: query(request).get("userId"),
    body: JSON.parse(request.body!),
  }));
  assert.deepEqual(writes, [
    {
      path: "/UserItems/f2/UserData",
      user: "u1",
      body: { PlaybackPositionTicks: 0, Played: false, LastPlayedDate: "2026-02-01T23:59:59.000Z" },
    },
    {
      path: "/UserItems/f1/UserData",
      user: "u1",
      body: {
        PlaybackPositionTicks: 30 * 10_000_000,
        Played: false,
        LastPlayedDate: "2026-02-02T00:00:00.000Z",
      },
    },
  ]);
});

test("Jellyfin pages a books library newest first and names folder books from their folder", async () => {
  reset();
  const untitled = [
    { ...part1, Album: "", ParentId: "fold" },
    { ...part2, Album: "", ParentId: "fold" },
  ];
  route = (request) => {
    const q = query(request);
    if (path(request) === "/Users/u1/Views")
      return {
        status: 200,
        body: {
          Items: [
            { Id: "lib", Name: "Audiobooks", CollectionType: "books" },
            { Id: "mov", Name: "Movies", CollectionType: "movies" },
          ],
        },
      };
    if (q.get("ParentId") === "lib") {
      assert.equal(q.get("IncludeItemTypes"), "AudioBook");
      return { status: 200, body: { Items: [emma, ...untitled] } };
    }
    if (q.get("Ids") === "fold")
      return { status: 200, body: { Items: [{ Id: "fold", Name: "The Hobbit" }] } };
    return { status: 404 };
  };
  const provider = providers.audiobookServerProvider("jellyfin");
  assert.deepEqual(await provider.libraries(jfServer), [{ id: "lib", name: "Audiobooks" }]);
  const page = await provider.libraryPage(jfServer, "lib", 0);
  assert.deepEqual(
    page.map((book) => [book.id, book.title]),
    [
      ["jellyfin:j1:fold", "The Hobbit"],
      ["jellyfin:j1:e1", "Emma"],
    ],
  );
});

test("Jellyfin sign-in keeps the user id and token, and tells a wrong password apart", async () => {
  localStorage.clear();
  route = (request) => {
    if (path(request) === "/Users/AuthenticateByName") {
      const body = JSON.parse(request.body!);
      if (body.Pw !== "pw") return { status: 401 };
      return { status: 200, body: { AccessToken: "new", User: { Id: "u7", Name: "Naser" } } };
    }
    if (path(request) === "/System/Info/Public")
      return { status: 200, body: { ServerName: "Den" } };
    return { status: 404 };
  };
  const signed = await jf.signInToJellyfin(
    { origin: "http://192.168.1.30:8096", username: "naser", password: "pw" },
    activeProfileId(),
  );
  assert.equal(signed.kind, "jellyfin");
  assert.equal(signed.userId, "u7");
  assert.equal(signed.name, "Den");
  assert.deepEqual(servers.audiobookServerTokens(signed), { accessToken: "new" });
  await assert.rejects(
    jf.signInToJellyfin(
      { origin: "http://192.168.1.30:8096", username: "naser", password: "no" },
      activeProfileId(),
    ),
    (error: unknown) =>
      error instanceof servers.AudiobookServerSignInError && error.reason === "credentials",
  );
});

test("a server picked from Home servers uses that connection's token and address", () => {
  localStorage.clear();
  const connection = {
    id: "c1",
    profileId: activeProfileId(),
    provider: "jellyfin",
    name: "Den",
    origin: "http://10.0.0.5:8096",
    userId: "u1",
  } as import("@/lib/media-server/types").MediaServerConnection;
  connections.saveMediaServerConnection(connection, "home-token");
  const linked: Server = {
    ...jfServer,
    id: "l1",
    origin: "http://old:8096",
    linkedConnectionId: "c1",
  };
  servers.saveAudiobookServer(linked, { accessToken: "ignored" });
  const [listed] = servers.listAudiobookServers();
  assert.equal(listed.origin, "http://10.0.0.5:8096");
  assert.deepEqual(servers.audiobookServerTokens(listed), { accessToken: "home-token" });
  connections.removeMediaServerConnection("c1");
  assert.equal(servers.audiobookServerTokens(listed), null);
});

test("Plex shows Music libraries meant for audiobooks, or every Music library when none is", () => {
  assert.deepEqual(
    plex.plexAudiobookLibraries([
      { key: "1", title: "Music", type: "artist" },
      { key: "2", title: "Audiobooks", type: "artist" },
      { key: "3", title: "Books", type: "artist", agent: "tv.plex.agents.audnexus" },
      { key: "4", title: "Movies", type: "movie" },
    ]),
    [
      { id: "2", name: "Audiobooks" },
      { id: "3", name: "Books" },
    ],
  );
  assert.deepEqual(plex.plexAudiobookLibraries([{ key: "1", title: "Music", type: "artist" }]), [
    { id: "1", name: "Music" },
  ]);
});

const album = {
  ratingKey: "100",
  type: "album",
  title: "Dune",
  parentTitle: "Frank Herbert",
  thumb: "/library/metadata/100/thumb/1",
  summary: "Desert.",
  Genre: [{ tag: "Science Fiction" }],
  leafCount: 2,
};
const track = (ratingKey: string, index: number, extra: Record<string, unknown> = {}) => ({
  ratingKey,
  type: "track",
  parentRatingKey: "100",
  title: `Part ${index}`,
  originalTitle: "Scott Brick",
  index,
  duration: 200_000,
  Media: [{ Part: [{ key: `/library/parts/${ratingKey}/file.mp3` }] }],
  ...extra,
});

test("Plex opens an album as a book with the tracks' position and pushes through its routes", async () => {
  reset();
  route = (request) => {
    const p = path(request);
    assert.equal(request.headers?.["X-Plex-Token"], "ptok");
    if (p === "/library/metadata/100")
      return { status: 200, body: { MediaContainer: { Metadata: [album] } } };
    if (p === "/library/metadata/100/children")
      return {
        status: 200,
        body: {
          MediaContainer: {
            Metadata: [
              track("102", 2, { viewOffset: 45_000, lastViewedAt: 1_800_000_000 }),
              track("101", 1, { viewCount: 1, lastViewedAt: 1_700_000_000 }),
            ],
          },
        },
      };
    if (p.startsWith("/:/")) return { status: 200 };
    return { status: 404 };
  };
  const provider = providers.audiobookServerProvider("plex");
  const book = await provider.detail(plexServer, "100");
  assert.ok(book);
  assert.equal(book.id, "plex:p1:100");
  assert.deepEqual(book.authors, ["Frank Herbert"]);
  assert.deepEqual(book.narrators, ["Scott Brick"]);
  assert.equal(book.cover, `${PLEX}/library/metadata/100/thumb/1?X-Plex-Token=ptok`);
  assert.deepEqual(
    book.chapters?.map((chapter) => [chapter.id, chapter.index, chapter.streamUrl]),
    [
      ["101", 0, `${PLEX}/library/parts/101/file.mp3?X-Plex-Token=ptok`],
      ["102", 1, `${PLEX}/library/parts/102/file.mp3?X-Plex-Token=ptok`],
    ],
  );
  const remote = await provider.progress(plexServer, book);
  assert.equal(remote?.chapterId, "102");
  assert.equal(remote?.offset, 45);
  assert.equal(remote?.updatedAt, 1_800_000_000_000);
  requests.length = 0;
  await provider.pushProgress(plexServer, book, { ...remote!, offset: 90, finished: false });
  assert.deepEqual(
    requests.map((request) => [path(request), Object.fromEntries(query(request))]),
    [
      [
        "/:/progress",
        { key: "102", identifier: "com.plexapp.plugins.library", time: "90000", state: "stopped" },
      ],
    ],
  );
  requests.length = 0;
  await provider.pushProgress(plexServer, book, {
    ...remote!,
    chapterId: "101",
    chapterIndex: 0,
    offset: 10,
  });
  assert.deepEqual(
    requests.map((request) => path(request)),
    ["/:/unscrobble", "/:/progress", "/:/progress"],
  );
});

test("remembered Plex covers are stored without the token and get it back on reading", () => {
  reset();
  library.rememberAudiobook({
    id: "plex:p1:100",
    source: "plex",
    sourceBookId: "100",
    title: "Dune",
    authors: [],
    narrators: [],
    genres: [],
    cover: `${PLEX}/library/metadata/100/thumb/1?X-Plex-Token=ptok`,
    coverThumb: `${PLEX}/library/metadata/100/thumb/1?X-Plex-Token=ptok`,
  });
  assert.equal(localStorage.getItem("harbor.audiobooks.recent.v1")?.includes("ptok"), false);
  const [remembered] = library.readRememberedAudiobooks();
  assert.equal(remembered.cover, `${PLEX}/library/metadata/100/thumb/1?X-Plex-Token=ptok`);
});
