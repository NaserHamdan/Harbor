import "./_localstorage-stub";
import assert from "node:assert/strict";
import test from "node:test";

type Request = { origin: string; url: string; method?: string; body?: string };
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
const collections = await import("@/lib/audiobooks/collections");
const sync = await import("@/lib/audiobooks/collection-sync");
const series = await import("@/lib/audiobooks/series");
const { activeProfileId } = await import("@/lib/active-profile-id");
const { DURABLE_PREFIXES } = await import("@/lib/durable-store");

type Summary = import("@/lib/audiobooks/library").AudiobookSummary;
type Store = import("@/lib/audiobooks/collections").CollectionStore;

const ORIGIN = "http://192.168.1.20:13378";
const server: import("@/lib/audiobooks/servers").AudiobookServer = {
  id: "s1",
  profileId: activeProfileId(),
  kind: "audiobookshelf",
  origin: ORIGIN,
  name: "Home",
  username: "naser",
};

function absBook(itemId: string, libraryId = "lib1"): Summary {
  return {
    id: `audiobookshelf:s1:${itemId}`,
    source: "audiobookshelf",
    sourceBookId: itemId,
    title: `Book ${itemId}`,
    authors: [],
    libraryId,
  };
}

const librivox: Summary = {
  id: "librivox:42",
  source: "librivox",
  sourceBookId: "42",
  title: "Emma",
  authors: ["Jane Austen"],
};

function remote(id: string, name: string, items: string[]) {
  return {
    id,
    libraryId: "lib1",
    name,
    books: items.map((item) => absBook(item)),
    createdAt: 10,
    updatedAt: 20,
  };
}

function linked(items: Summary[], synced: string[], name = "Faves", syncedName = name) {
  return {
    id: "c1",
    name,
    books: items,
    createdAt: 1,
    updatedAt: 1,
    rev: 3,
    link: { serverId: "s1", collectionId: "rc1", libraryId: "lib1", synced, syncedName },
  };
}

function reset() {
  requests.length = 0;
  localStorage.clear();
  servers.saveAudiobookServer(server, { accessToken: "access-1" });
}

test("series group by name, ignoring case and a leading article, in reading order", () => {
  const books: Summary[] = [
    { ...librivox, id: "a", title: "Three", series: [{ name: "The Expanse", sequence: "10" }] },
    { ...librivox, id: "b", title: "One", series: [{ name: "expanse", sequence: "2" }] },
    { ...librivox, id: "c", title: "Novella", series: [{ name: "Expanse", sequence: "2.5" }] },
    { ...librivox, id: "d", title: "Extra", series: [{ name: "Expanse" }] },
    { ...librivox, id: "e", title: "Alone", series: [{ name: "Solo", sequence: "1" }] },
  ];
  const shelves = series.groupSeries(books);
  assert.equal(shelves.length, 1, "a series of one book is not a shelf");
  assert.deepEqual(
    shelves[0].books.map((entry) => entry.book.id),
    ["b", "c", "a", "d"],
  );
  assert.equal(series.groupSeries(books, 1).length, 2);
  assert.deepEqual(
    series.seriesBooks(books, series.seriesKey("Solo")).map((entry) => entry.sequence),
    ["1"],
  );
});

test("collections are kept per profile in a durable key and edited in place", () => {
  reset();
  assert.ok(DURABLE_PREFIXES.includes(collections.COLLECTIONS_KEY_PREFIX));
  const created = collections.createAudiobookCollection("  Road  trip ", [librivox]);
  assert.ok(created);
  assert.equal(created.name, "Road trip");
  assert.equal(collections.createAudiobookCollection("   "), null);
  assert.ok(collections.addToAudiobookCollection(created.id, absBook("i1")));
  assert.equal(collections.addToAudiobookCollection(created.id, absBook("i1")), false);
  assert.ok(collections.renameAudiobookCollection(created.id, "Trip"));
  const stored = collections.findAudiobookCollection(created.id)!;
  assert.equal(stored.name, "Trip");
  assert.deepEqual(
    stored.books.map((book) => book.id),
    ["librivox:42", "audiobookshelf:s1:i1"],
  );
  assert.ok(stored.rev > created.rev);
  assert.ok(localStorage.getItem(`${collections.COLLECTIONS_KEY_PREFIX}.${activeProfileId()}`));
  assert.ok(collections.removeFromAudiobookCollection(created.id, "librivox:42"));
  assert.ok(collections.deleteAudiobookCollection(created.id));
  assert.deepEqual(collections.readCollectionStore(), { collections: [], removed: [] });
});

test("a book added or removed on either side reaches the other, keeping local books", () => {
  // Base: i1, i2. Here: removed i2, added i3. Server: added i4.
  const store: Store = {
    collections: [linked([absBook("i1"), librivox, absBook("i3")], ["i1", "i2"])],
    removed: [],
  };
  const plan = sync.planCollectionSync(store, server, [remote("rc1", "Faves", ["i1", "i2", "i4"])]);
  const [result] = plan.store.collections;
  assert.deepEqual(
    result.books.map((book) => book.id),
    ["audiobookshelf:s1:i1", "librivox:42", "audiobookshelf:s1:i3", "audiobookshelf:s1:i4"],
  );
  assert.deepEqual(result.link?.synced, ["i1", "i3", "i4"]);
  assert.deepEqual(plan.ops, [
    {
      type: "update",
      localId: "c1",
      collectionId: "rc1",
      add: ["i3"],
      remove: ["i2"],
      previous: { synced: ["i1", "i2"], syncedName: "Faves" },
    },
  ]);
});

test("a rename wins over the side that did not change, and nothing is pushed when in step", () => {
  const renamedThere = sync.planCollectionSync(
    { collections: [linked([absBook("i1")], ["i1"])], removed: [] },
    server,
    [remote("rc1", "Favourites", ["i1"])],
  );
  assert.equal(renamedThere.store.collections[0].name, "Favourites");
  assert.deepEqual(renamedThere.ops, []);
  const renamedHere = sync.planCollectionSync(
    { collections: [linked([absBook("i1")], ["i1"], "Best", "Faves")], removed: [] },
    server,
    [remote("rc1", "Faves", ["i1"])],
  );
  assert.equal(renamedHere.ops[0].type === "update" && renamedHere.ops[0].name, "Best");
});

test("server collections are imported, deleted ones go, and local deletes are pushed", () => {
  const plan = sync.planCollectionSync(
    {
      collections: [linked([absBook("i1")], ["i1"])],
      removed: [
        { serverId: "s1", collectionId: "gone" },
        { serverId: "s1", collectionId: "rc9" },
      ],
    },
    server,
    [remote("rc2", "Sci-fi", ["i5"]), remote("rc9", "Old", ["i6"])],
  );
  // rc1 vanished from the server and was unchanged here, so it goes.
  assert.deepEqual(
    plan.store.collections.map((entry) => [entry.name, entry.link?.collectionId]),
    [["Sci-fi", "rc2"]],
  );
  assert.deepEqual(plan.ops, [{ type: "delete", collectionId: "rc9" }]);
  assert.deepEqual(plan.store.removed, [{ serverId: "s1", collectionId: "rc9" }]);
});

test("a local collection is created on the server once it holds that server's books", () => {
  const local = {
    id: "c2",
    name: "Mixed",
    books: [librivox, absBook("i1"), absBook("i8", "lib2")],
    createdAt: 1,
    updatedAt: 1,
    rev: 1,
  };
  const plan = sync.planCollectionSync({ collections: [local], removed: [] }, server, []);
  assert.deepEqual(plan.ops, [
    { type: "create", localId: "c2", libraryId: "lib1", name: "Mixed", itemIds: ["i1"] },
  ]);
  const refused = sync.planCollectionSync(
    { collections: [{ ...local, refused: ["s1"] }], removed: [] },
    server,
    [],
  );
  assert.deepEqual(refused.ops, []);
});

test("an edit made while a sync runs survives it", () => {
  const before: Store = { collections: [linked([absBook("i1")], ["i1"])], removed: [] };
  const planned = sync.planCollectionSync(before, server, [remote("rc1", "Faves", ["i1", "i2"])]);
  const edited = linked([absBook("i1"), absBook("i7")], ["i1"]);
  const current: Store = { collections: [{ ...edited, rev: 4 }], removed: [] };
  const merged = sync.mergeSyncResult(before, planned.store, current);
  assert.deepEqual(
    merged.collections[0].books.map((book) => book.sourceBookId),
    ["i1", "i7"],
  );
  // The new base includes i2, so the next sync sees i2 as removed here only if it really was.
  assert.deepEqual(merged.collections[0].link?.synced, ["i1", "i2"]);
});

test("a sync talks to Audiobookshelf's collection routes", async () => {
  reset();
  const local = collections.createAudiobookCollection("Mine", [absBook("i1")])!;
  collections.createAudiobookCollection("Refused", [absBook("i2")]);
  const posts: { url: string; body: unknown }[] = [];
  route = (request) => {
    if (request.url.endsWith("/api/collections") && request.method === "POST") {
      const body = JSON.parse(request.body!) as { name: string };
      posts.push({ url: request.url, body });
      return body.name === "Refused" ? { status: 403 } : { status: 200, body: { id: "new1" } };
    }
    if (request.url.endsWith("/api/collections"))
      return {
        status: 200,
        body: {
          collections: [
            {
              id: "rc5",
              libraryId: "lib1",
              name: "From the web",
              lastUpdate: 99,
              books: [{ id: "i3", mediaType: "book", media: { metadata: { title: "Dune" } } }],
            },
          ],
        },
      };
    return { status: 404 };
  };
  await sync.syncAudiobookCollections(Date.now(), true);
  assert.deepEqual(posts[0].body, { libraryId: "lib1", name: "Mine", books: ["i1"] });
  const after = collections.listAudiobookCollections();
  assert.equal(after.find((entry) => entry.id === local.id)?.link?.collectionId, "new1");
  assert.deepEqual(after.find((entry) => entry.name === "Refused")?.refused, ["s1"]);
  const imported = after.find((entry) => entry.name === "From the web")!;
  assert.equal(imported.books[0].title, "Dune");
  assert.equal(imported.books[0].libraryId, "lib1");
  assert.ok(requests.every((request) => request.origin === ORIGIN));
});

test("server series and the series filter use Audiobookshelf's shapes", () => {
  const parsed = abs.audiobookshelfSeries(server, "lib1", {
    id: "ser1",
    name: " Discworld ",
    books: [
      {
        id: "i1",
        libraryId: "lib1",
        mediaType: "book",
        media: { metadata: { title: "Mort", seriesName: "Discworld #4" } },
      },
    ],
  });
  assert.equal(parsed?.name, "Discworld");
  assert.deepEqual(parsed?.books[0].series, [{ name: "Discworld", sequence: "4" }]);
  assert.equal(parsed?.books[0].libraryId, "lib1");
  assert.equal(abs.audiobookshelfSeries(server, "lib1", { id: "x" }), null);
  assert.equal(abs.seriesFilter("ser1"), `series.${Buffer.from("ser1").toString("base64")}`);
});
