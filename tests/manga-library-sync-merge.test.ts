import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeServerLibrary,
  type LibraryMergeInput,
  type SyncFav,
} from "../src/lib/manga/library-sync-merge.ts";

const SRC = "custom-suwayomi-http-localhost-4567";
const id = (n: number) => `${SRC}::ext~${n}`;
const fav = (n: number, patch: Partial<SyncFav> = {}): SyncFav => ({
  id: id(n),
  title: `Title ${n}`,
  sourceId: SRC,
  addedAt: n,
  ...patch,
});
const server = (...ns: number[]) => ns.map((n) => ({ id: id(n), title: `Title ${n}` }));
const run = (patch: Partial<LibraryMergeInput>) =>
  mergeServerLibrary({
    sourceId: SRC,
    local: new Map(),
    server: [],
    lastSeen: null,
    pending: new Set(),
    now: 10_000_000_000,
    ...patch,
  });

test("first sync keeps every star and pulls every server title", () => {
  const local = new Map([fav(1), fav(2)].map((f) => [f.id, f]));
  const result = run({ local, server: server(2, 3, 4) });
  assert.deepEqual([...result.next.keys()].sort(), [id(1), id(2), id(3), id(4)].sort());
  assert.equal(result.added, 2);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.toAdd, [id(1)]);
  assert.deepEqual([...result.seen].sort(), [id(2), id(3), id(4)].sort());
});

test("a title removed on the server is unstarred once it was seen there", () => {
  const local = new Map([fav(1), fav(2)].map((f) => [f.id, f]));
  const result = run({ local, server: server(2), lastSeen: new Set([id(1), id(2)]) });
  assert.deepEqual([...result.next.keys()], [id(2)]);
  assert.equal(result.removed, 1);
  assert.deepEqual(result.toAdd, []);
});

test("a star that never reached the server is sent again, not dropped", () => {
  const local = new Map([fav(1), fav(2)].map((f) => [f.id, f]));
  const result = run({ local, server: server(2), lastSeen: new Set([id(2)]) });
  assert.ok(result.next.has(id(1)));
  assert.deepEqual(result.toAdd, [id(1)]);
});

test("pending local changes are left alone in both directions", () => {
  // Unstarred here while the server was down: the server still lists it.
  const unstarred = run({
    server: server(5),
    lastSeen: new Set([id(5)]),
    pending: new Set([id(5)]),
  });
  assert.equal(unstarred.next.has(id(5)), false);
  assert.equal(unstarred.added, 0);
  // Starred here while the server was down: not on the server yet, but seen before.
  const local = new Map([[id(6), fav(6)]]);
  const starred = run({ local, server: [], lastSeen: new Set([id(6)]), pending: new Set([id(6)]) });
  assert.ok(starred.next.has(id(6)));
  assert.equal(starred.removed, 0);
  assert.deepEqual(starred.toAdd, []);
});

test("stars from other sources are never touched", () => {
  const other: SyncFav = { id: "mangadex::abc", title: "Other", sourceId: "mangadex", addedAt: 1 };
  const result = run({ local: new Map([[other.id, other]]), server: [], lastSeen: new Set() });
  assert.deepEqual([...result.next.values()], [other]);
  assert.deepEqual(result.toAdd, []);
});

test("pulled titles keep the server's library time and existing stars are unchanged", () => {
  const mine = fav(2, { title: "My title", cover: "x" });
  const result = run({
    local: new Map([[mine.id, mine]]),
    server: [
      { id: id(3), title: "Title 3", addedAt: 1234 },
      { id: id(2), title: "Server" },
    ],
  });
  assert.equal(result.next.get(id(3))?.addedAt, 1234);
  assert.equal(result.next.get(id(3))?.sourceId, SRC);
  assert.deepEqual(result.next.get(id(2)), mine);
});
