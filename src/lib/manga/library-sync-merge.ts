/**
 * Pure merge between Harbor's starred manga and one Suwayomi server's library.
 *
 * The server's library is the source of truth for titles that live on it. Harbor
 * remembers which titles it last saw on each server (`lastSeen`) so it can tell
 * "removed on the server" (unstar here) from "starred here but never reached the
 * server" (send it again). `pending` holds local star/unstar changes that have not
 * reached the server yet; those titles are left alone until they do.
 */

export type SyncFav = {
  id: string;
  title: string;
  altTitle?: string;
  cover?: string;
  sourceId?: string;
  addedAt: number;
};

export type ServerLibraryTitle = {
  id: string;
  title: string;
  cover?: string;
  /** When it entered the server library, in ms. */
  addedAt?: number;
};

export type LibraryMergeInput = {
  /** Harbor source id of the server, e.g. `custom-suwayomi-http-localhost-4567`. */
  sourceId: string;
  local: ReadonlyMap<string, SyncFav>;
  /** Server titles with ids already qualified as Harbor favorite ids (`sourceId::...`). */
  server: readonly ServerLibraryTitle[];
  /** Favorite ids seen on this server at the last successful sync; null before the first one. */
  lastSeen: ReadonlySet<string> | null;
  /** Favorite ids with a local change still waiting to reach the server. */
  pending: ReadonlySet<string>;
  now: number;
};

export type LibraryMergeResult = {
  next: Map<string, SyncFav>;
  /** Starred here, never on the server: add them there. */
  toAdd: string[];
  added: number;
  removed: number;
  /** Ids on the server now; add the `toAdd` ids that reach it before saving as `lastSeen`. */
  seen: Set<string>;
};

export function mergeServerLibrary(input: LibraryMergeInput): LibraryMergeResult {
  const prefix = `${input.sourceId}::`;
  const next = new Map(input.local);
  const serverIds = new Set(input.server.map((title) => title.id));
  const toAdd: string[] = [];
  let added = 0;
  let removed = 0;

  input.server.forEach((title, index) => {
    if (next.has(title.id) || input.pending.has(title.id)) return;
    next.set(title.id, {
      id: title.id,
      title: title.title,
      cover: title.cover,
      sourceId: input.sourceId,
      // Without the server's own time, older than any star made in Harbor.
      addedAt: title.addedAt ?? input.now - 1_000_000_000 - index,
    });
    added += 1;
  });

  for (const fav of input.local.values()) {
    if (!fav.id.startsWith(prefix) || serverIds.has(fav.id) || input.pending.has(fav.id)) continue;
    if (input.lastSeen?.has(fav.id)) {
      next.delete(fav.id);
      removed += 1;
    } else {
      toAdd.push(fav.id);
    }
  }

  return { next, toAdd, added, removed, seen: serverIds };
}
