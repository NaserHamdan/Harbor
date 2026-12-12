import { activeProfileId } from "@/lib/active-profile-id";
import {
  readCollectionStore,
  subscribeAudiobookCollectionEdits,
  writeCollectionStore,
  type AudiobookCollection,
  type CollectionStore,
} from "./collections";
import type { AudiobookSummary } from "./library";
import { parseServerBookId } from "./server-ids";
import { audiobookServerProvider } from "./server-providers";
import {
  listAudiobookServers,
  type AudiobookServer,
  type AudiobookServerCollection,
} from "./servers";

/**
 * Two-way collections with the listener's Audiobookshelf servers. Each sync reads the
 * server's collections and, per linked collection, compares both sides with what they held
 * at the last sync: a book added or removed on one side is added or removed on the other,
 * a rename on either side wins over the older name (this device's when both renamed).
 * Collections made on the server appear here; a collection made here is created on the
 * server once it holds one of that server's books. Books from other sources stay local.
 */

export type CollectionOp =
  | { type: "create"; localId: string; libraryId: string; name: string; itemIds: string[] }
  | {
      type: "update";
      localId: string;
      collectionId: string;
      name?: string;
      add: string[];
      remove: string[];
      /** The link's base before this sync, restored when the push fails. */
      previous: { synced: string[]; syncedName: string };
    }
  | { type: "delete"; collectionId: string };

export type CollectionPlan = { store: CollectionStore; ops: CollectionOp[] };

/** The server item id when the book is on `server` (and in `libraryId` when given). */
function itemOn(
  book: AudiobookSummary,
  server: Pick<AudiobookServer, "id" | "kind">,
  libraryId?: string,
): string | null {
  const parsed = parseServerBookId(book.id);
  if (!parsed || parsed.kind !== server.kind || parsed.serverId !== server.id) return null;
  if (libraryId && book.libraryId && book.libraryId !== libraryId) return null;
  return parsed.itemId;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

/** Plans one server's sync from the local store and the server's current collections. */
export function planCollectionSync(
  store: CollectionStore,
  server: Pick<AudiobookServer, "id" | "kind">,
  remote: readonly AudiobookServerCollection[],
  now = Date.now(),
): CollectionPlan {
  const ops: CollectionOp[] = [];
  const remoteById = new Map(remote.map((entry) => [entry.id, entry]));
  const removed = store.removed.filter((entry) => {
    if (entry.serverId !== server.id) return true;
    if (!remoteById.has(entry.collectionId)) return false;
    ops.push({ type: "delete", collectionId: entry.collectionId });
    return true;
  });
  const deleted = new Set(
    store.removed
      .filter((entry) => entry.serverId === server.id)
      .map((entry) => entry.collectionId),
  );
  const linked = new Set<string>();
  const collections: AudiobookCollection[] = [];

  for (const collection of store.collections) {
    const link = collection.link;
    if (!link || link.serverId !== server.id) {
      collections.push(collection);
      continue;
    }
    linked.add(link.collectionId);
    const mine = collection.books.flatMap((book) => itemOn(book, server, link.libraryId) ?? []);
    const theirs = remoteById.get(link.collectionId);
    if (!theirs) {
      // Deleted on the server. Unchanged here: delete it here too. Changed here meanwhile:
      // keep this device's version as a local collection and stop mirroring it.
      const changed = collection.name !== link.syncedName || !sameSet(mine, link.synced);
      const others = collection.books.filter((book) => !itemOn(book, server));
      if (!changed && others.length === 0) continue;
      const { link: _gone, ...rest } = collection;
      collections.push({
        ...rest,
        books: changed ? collection.books : others,
        refused: [...new Set([...(collection.refused ?? []), server.id])],
      });
      continue;
    }
    const base = new Set(link.synced);
    const local = new Set(mine);
    const remoteIds = theirs.books.flatMap((book) => itemOn(book, server) ?? []);
    const remoteSet = new Set(remoteIds);
    const keep = (id: string) =>
      local.has(id) !== base.has(id) ? local.has(id) : remoteSet.has(id);
    const remoteBooks = new Map(theirs.books.map((book) => [itemOn(book, server), book]));
    // This device's order, with the server's fresher titles and covers, then books the
    // server gained since the last sync.
    const books = collection.books.flatMap((book) => {
      const id = itemOn(book, server, link.libraryId);
      if (id === null) return [book];
      if (!keep(id)) return [];
      return [remoteBooks.get(id) ?? book];
    });
    for (const id of remoteIds)
      if (!local.has(id) && keep(id)) books.push(remoteBooks.get(id) as AudiobookSummary);
    const name = collection.name !== link.syncedName ? collection.name : theirs.name;
    const kept = books.flatMap((book) => itemOn(book, server, link.libraryId) ?? []);
    const add = kept.filter((id) => !remoteSet.has(id));
    const remove = remoteIds.filter((id) => !kept.includes(id));
    if (add.length > 0 || remove.length > 0 || name !== theirs.name)
      ops.push({
        type: "update",
        localId: collection.id,
        collectionId: theirs.id,
        ...(name !== theirs.name ? { name } : {}),
        add,
        remove,
        previous: { synced: link.synced, syncedName: link.syncedName },
      });
    collections.push({
      ...collection,
      name,
      books,
      link: { ...link, synced: kept, syncedName: name },
    });
  }

  // Collections made on the server, or on another device that syncs with it.
  for (const theirs of remote) {
    if (linked.has(theirs.id) || deleted.has(theirs.id)) continue;
    const ids = theirs.books.flatMap((book) => itemOn(book, server) ?? []);
    collections.push({
      id: `${server.id}-${theirs.id}`,
      name: theirs.name,
      books: theirs.books,
      createdAt: theirs.createdAt || now,
      updatedAt: theirs.updatedAt || now,
      rev: 0,
      link: {
        serverId: server.id,
        collectionId: theirs.id,
        libraryId: theirs.libraryId,
        synced: ids,
        syncedName: theirs.name,
      },
    });
  }

  // Local collections that now hold this server's books, created there in the library
  // of the first of them.
  for (const collection of collections) {
    if (collection.link || collection.refused?.includes(server.id)) continue;
    const first = collection.books.find((book) => itemOn(book, server));
    const libraryId = first?.libraryId;
    if (!first || !libraryId) continue;
    const itemIds = collection.books.flatMap((book) => itemOn(book, server, libraryId) ?? []);
    ops.push({ type: "create", localId: collection.id, libraryId, name: collection.name, itemIds });
  }

  return { store: { collections, removed }, ops };
}

/**
 * Lays the sync's result over the store as it is now, so an edit made while the sync was
 * talking to the server survives: an edited collection keeps its content and takes only
 * the new link, and its difference is pushed by the next sync.
 */
export function mergeSyncResult(
  before: CollectionStore,
  planned: CollectionStore,
  current: CollectionStore,
): CollectionStore {
  const beforeById = new Map(before.collections.map((entry) => [entry.id, entry]));
  const plannedById = new Map(planned.collections.map((entry) => [entry.id, entry]));
  const currentIds = new Set(current.collections.map((entry) => entry.id));
  const collections: AudiobookCollection[] = [];
  for (const now of current.collections) {
    const was = beforeById.get(now.id);
    const plan = plannedById.get(now.id);
    const untouched = !!was && was.rev === now.rev;
    if (!plan) {
      // The plan dropped it (deleted on the server); keep it only if edited meanwhile.
      if (!untouched && was) collections.push(now);
      else if (!was) collections.push(now);
      continue;
    }
    if (untouched) collections.push(plan);
    else {
      const { link: _old, refused: _refused, ...rest } = now;
      collections.push({
        ...rest,
        ...(plan.link ? { link: plan.link } : {}),
        ...(plan.refused ? { refused: plan.refused } : {}),
      });
    }
  }
  for (const plan of planned.collections)
    if (!beforeById.has(plan.id) && !currentIds.has(plan.id)) collections.push(plan);
  const beforeRemoved = new Set(
    before.removed.map((entry) => `${entry.serverId}\n${entry.collectionId}`),
  );
  const added = current.removed.filter(
    (entry) => !beforeRemoved.has(`${entry.serverId}\n${entry.collectionId}`),
  );
  return { collections, removed: [...planned.removed, ...added] };
}

function patchCollection(
  store: CollectionStore,
  localId: string,
  change: (collection: AudiobookCollection) => AudiobookCollection,
): CollectionStore {
  return {
    ...store,
    collections: store.collections.map((entry) => (entry.id === localId ? change(entry) : entry)),
  };
}

/** Runs the plan's server calls and returns the store with their outcome applied. */
async function runPlan(server: AudiobookServer, plan: CollectionPlan): Promise<CollectionStore> {
  const provider = audiobookServerProvider(server.kind);
  let store = plan.store;
  for (const op of plan.ops) {
    if (op.type === "delete") {
      const outcome = await provider.deleteCollection?.(server, op.collectionId).then(
        () => "done" as const,
        (error: unknown) => (isRefusal(error) ? ("refused" as const) : ("failed" as const)),
      );
      // A refused delete (no permission) is not retried; the collection stays hidden here.
      if (outcome === "done")
        store = {
          ...store,
          removed: store.removed.filter(
            (entry) => entry.serverId !== server.id || entry.collectionId !== op.collectionId,
          ),
        };
      continue;
    }
    if (op.type === "update") {
      const ok = await provider.updateCollection?.(server, op.collectionId, op).then(
        () => true,
        () => false,
      );
      if (!ok)
        store = patchCollection(store, op.localId, (entry) =>
          entry.link ? { ...entry, link: { ...entry.link, ...op.previous } } : entry,
        );
      continue;
    }
    if (!provider.createCollection) continue;
    try {
      const created = await provider.createCollection(server, op);
      store = patchCollection(store, op.localId, (entry) => ({
        ...entry,
        link: {
          serverId: server.id,
          collectionId: created.id,
          libraryId: op.libraryId,
          synced: op.itemIds,
          syncedName: op.name,
        },
      }));
    } catch (error) {
      if (isRefusal(error))
        store = patchCollection(store, op.localId, (entry) => ({
          ...entry,
          refused: [...new Set([...(entry.refused ?? []), server.id])],
        }));
    }
  }
  return store;
}

function isRefusal(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 403;
}

/** Collections sync at most this often on their own; an edit syncs soon after. */
export const COLLECTION_SYNC_INTERVAL_MS = 5 * 60_000;
const EDIT_DELAY_MS = 1500;
let running: Promise<void> | null = null;
let again = false;
let lastSyncAt = -Infinity;
let editTimer: ReturnType<typeof setTimeout> | null = null;
let wired = false;

async function syncServer(server: AudiobookServer, profileId: string): Promise<void> {
  const provider = audiobookServerProvider(server.kind);
  if (!provider.collections) return;
  const remote = await provider.collections(server);
  const before = readCollectionStore(profileId);
  const plan = planCollectionSync(before, server, remote);
  const after = plan.ops.length > 0 ? await runPlan(server, plan) : plan.store;
  writeCollectionStore(mergeSyncResult(before, after, readCollectionStore(profileId)), profileId);
}

/** Syncs every signed-in server's collections; a call during a sync queues one more. */
export function syncAudiobookCollections(now = Date.now(), force = false): Promise<void> {
  wire();
  if (running) {
    if (force) again = true;
    return running;
  }
  if (!force && now - lastSyncAt < COLLECTION_SYNC_INTERVAL_MS) return Promise.resolve();
  lastSyncAt = now;
  const profileId = activeProfileId();
  const servers = listAudiobookServers(profileId).filter((server) => !server.signedOut);
  running = (async () => {
    // One server at a time: each one reads the store the previous one wrote.
    for (const server of servers) await syncServer(server, profileId).catch(() => {});
  })().finally(() => {
    running = null;
    if (again) {
      again = false;
      void syncAudiobookCollections(Date.now(), true);
    }
  });
  return running;
}

function wire(): void {
  if (wired) return;
  wired = true;
  subscribeAudiobookCollectionEdits(() => {
    if (editTimer) clearTimeout(editTimer);
    editTimer = setTimeout(() => {
      editTimer = null;
      if (listAudiobookServers().some((server) => !server.signedOut))
        void syncAudiobookCollections(Date.now(), true);
    }, EDIT_DELAY_MS);
  });
}
