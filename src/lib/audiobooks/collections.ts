import { activeProfileId } from "@/lib/active-profile-id";
import { durableSetItem } from "@/lib/durable-store";
import { audiobookSummary, type AudiobookSummary } from "./library";
import type { Audiobook } from "./types";

/**
 * The listener's own collections of books, per profile, kept durably. A collection can hold
 * books from any source. One holding books from an Audiobookshelf server is mirrored as a
 * collection there (collection-sync.ts); `link` remembers which, and what both sides held
 * at the last sync, so a change on either side can be told apart from the other's.
 */
export type CollectionLink = {
  serverId: string;
  collectionId: string;
  libraryId: string;
  /** Item ids at the server, as of the last sync. */
  synced: string[];
  syncedName: string;
};

export type AudiobookCollection = {
  id: string;
  name: string;
  books: AudiobookSummary[];
  createdAt: number;
  updatedAt: number;
  /** Bumped by every local edit, so a sync running meanwhile does not undo it. */
  rev: number;
  link?: CollectionLink;
  /** Servers that refused to hold this collection (no permission); never asked again. */
  refused?: string[];
};

/** A linked collection deleted here, still to be deleted on its server. */
export type RemovedCollection = { serverId: string; collectionId: string };

export type CollectionStore = {
  collections: AudiobookCollection[];
  removed: RemovedCollection[];
};

export const COLLECTIONS_KEY_PREFIX = "harbor.audiobooks.collections.v1";
export const COLLECTIONS_MAX = 100;
export const COLLECTION_BOOKS_MAX = 500;
const NAME_MAX = 120;

const listeners = new Set<() => void>();
const editListeners = new Set<() => void>();

function storageKey(profileId: string): string {
  return `${COLLECTIONS_KEY_PREFIX}.${profileId || "default"}`;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function validSummary(value: unknown): value is AudiobookSummary {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.source === "string" &&
    typeof v.sourceBookId === "string" &&
    typeof v.title === "string" &&
    Array.isArray(v.authors)
  );
}

function normalizeLink(value: unknown): CollectionLink | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  if (
    typeof v.serverId !== "string" ||
    typeof v.collectionId !== "string" ||
    typeof v.libraryId !== "string"
  )
    return undefined;
  return {
    serverId: v.serverId,
    collectionId: v.collectionId,
    libraryId: v.libraryId,
    synced: strings(v.synced),
    syncedName: typeof v.syncedName === "string" ? v.syncedName : "",
  };
}

export function normalizeCollectionStore(raw: unknown): CollectionStore {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const collections: AudiobookCollection[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(v.collections) ? v.collections : []) {
    if (!entry || typeof entry !== "object") continue;
    const c = entry as Record<string, unknown>;
    if (typeof c.id !== "string" || !c.id || seen.has(c.id) || typeof c.name !== "string") continue;
    seen.add(c.id);
    const ids = new Set<string>();
    const books = (Array.isArray(c.books) ? c.books : [])
      .filter(validSummary)
      .filter((book) => !ids.has(book.id) && !!ids.add(book.id))
      .slice(0, COLLECTION_BOOKS_MAX);
    const link = normalizeLink(c.link);
    const refused = strings(c.refused);
    collections.push({
      id: c.id,
      name: c.name.slice(0, NAME_MAX),
      books,
      createdAt: finite(c.createdAt) ? c.createdAt : 0,
      updatedAt: finite(c.updatedAt) ? c.updatedAt : 0,
      rev: finite(c.rev) ? c.rev : 0,
      ...(link ? { link } : {}),
      ...(refused.length ? { refused } : {}),
    });
  }
  const removed = (Array.isArray(v.removed) ? v.removed : []).filter(
    (entry): entry is RemovedCollection =>
      !!entry &&
      typeof entry === "object" &&
      typeof (entry as RemovedCollection).serverId === "string" &&
      typeof (entry as RemovedCollection).collectionId === "string",
  );
  return { collections: collections.slice(0, COLLECTIONS_MAX), removed };
}

export function readCollectionStore(profileId = activeProfileId()): CollectionStore {
  try {
    const raw = localStorage.getItem(storageKey(profileId));
    return raw ? normalizeCollectionStore(JSON.parse(raw)) : { collections: [], removed: [] };
  } catch {
    return { collections: [], removed: [] };
  }
}

/** Saves the store as given; the sync uses it directly, so it does not count as an edit. */
export function writeCollectionStore(
  store: CollectionStore,
  profileId = activeProfileId(),
): boolean {
  try {
    durableSetItem(storageKey(profileId), JSON.stringify(store));
  } catch {
    return false;
  }
  for (const listener of listeners) listener();
  return true;
}

export function listAudiobookCollections(profileId = activeProfileId()): AudiobookCollection[] {
  return readCollectionStore(profileId).collections;
}

export function findAudiobookCollection(
  id: string,
  profileId = activeProfileId(),
): AudiobookCollection | null {
  return listAudiobookCollections(profileId).find((collection) => collection.id === id) ?? null;
}

export function subscribeAudiobookCollections(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Called after each local edit, so the sync can push it soon. */
export function subscribeAudiobookCollectionEdits(listener: () => void): () => void {
  editListeners.add(listener);
  return () => editListeners.delete(listener);
}

function edit(
  change: (store: CollectionStore, now: number) => CollectionStore | null,
  profileId = activeProfileId(),
): boolean {
  const next = change(readCollectionStore(profileId), Date.now());
  if (!next || !writeCollectionStore(next, profileId)) return false;
  for (const listener of editListeners) listener();
  return true;
}

function touch(collection: AudiobookCollection, now: number): AudiobookCollection {
  return { ...collection, updatedAt: now, rev: collection.rev + 1 };
}

function newId(now: number): string {
  return `c${now.toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function cleanCollectionName(name: string): string {
  return name.replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
}

/** A new collection, holding `books` when given; null when the name is empty or at the cap. */
export function createAudiobookCollection(
  name: string,
  books: (Audiobook | AudiobookSummary)[] = [],
  profileId = activeProfileId(),
): AudiobookCollection | null {
  const clean = cleanCollectionName(name);
  if (!clean) return null;
  let created: AudiobookCollection | null = null;
  edit((store, now) => {
    if (store.collections.length >= COLLECTIONS_MAX) return null;
    created = {
      id: newId(now),
      name: clean,
      books: books.slice(0, COLLECTION_BOOKS_MAX).map(audiobookSummary),
      createdAt: now,
      updatedAt: now,
      rev: 1,
    };
    return { ...store, collections: [...store.collections, created] };
  }, profileId);
  return created;
}

function update(
  id: string,
  change: (collection: AudiobookCollection, now: number) => AudiobookCollection | null,
  profileId = activeProfileId(),
): boolean {
  return edit((store, now) => {
    const current = store.collections.find((collection) => collection.id === id);
    if (!current) return null;
    const next = change(current, now);
    if (!next) return null;
    return {
      ...store,
      collections: store.collections.map((collection) =>
        collection.id === id ? touch(next, now) : collection,
      ),
    };
  }, profileId);
}

export function renameAudiobookCollection(id: string, name: string, profileId?: string): boolean {
  const clean = cleanCollectionName(name);
  if (!clean) return false;
  return update(
    id,
    (collection) => (collection.name === clean ? null : { ...collection, name: clean }),
    profileId,
  );
}

export function addToAudiobookCollection(
  id: string,
  book: Audiobook | AudiobookSummary,
  profileId?: string,
): boolean {
  return update(
    id,
    (collection) =>
      collection.books.some((entry) => entry.id === book.id) ||
      collection.books.length >= COLLECTION_BOOKS_MAX
        ? null
        : { ...collection, books: [...collection.books, audiobookSummary(book)] },
    profileId,
  );
}

export function removeFromAudiobookCollection(
  id: string,
  bookId: string,
  profileId?: string,
): boolean {
  return update(
    id,
    (collection) =>
      collection.books.some((entry) => entry.id === bookId)
        ? { ...collection, books: collection.books.filter((entry) => entry.id !== bookId) }
        : null,
    profileId,
  );
}

/** Deletes the collection here; a linked one is also deleted on its server at the next sync. */
export function deleteAudiobookCollection(id: string, profileId = activeProfileId()): boolean {
  return edit((store) => {
    const current = store.collections.find((collection) => collection.id === id);
    if (!current) return null;
    return {
      collections: store.collections.filter((collection) => collection.id !== id),
      removed: current.link
        ? [
            ...store.removed,
            { serverId: current.link.serverId, collectionId: current.link.collectionId },
          ]
        : store.removed,
    };
  }, profileId);
}

/** Ids of the collections holding the book. */
export function collectionsWithBook(
  collections: readonly AudiobookCollection[],
  bookId: string,
): Set<string> {
  return new Set(
    collections
      .filter((collection) => collection.books.some((book) => book.id === bookId))
      .map((collection) => collection.id),
  );
}
