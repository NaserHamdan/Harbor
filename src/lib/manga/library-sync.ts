import { listMangaSources, type MangaSource } from "./sources";
import {
  decodeMangaId,
  encodeMangaId,
  isDigits,
  makeClient,
  makeServer,
} from "./sources/suwayomi/model";
import { gqlLibrary, gqlSetMangaInLibrary } from "./sources/suwayomi/graphql";
import {
  mergeServerLibrary,
  type LibraryMergeResult,
  type ServerLibraryTitle,
  type SyncFav,
} from "./library-sync-merge";

const SEEN_PREFIX = "harbor.manga.library-seen.v1.";
const PENDING_PREFIX = "harbor.manga.library-pending.v1.";
const AGG_SEP = "::";

type PendingChange = { inLibrary: boolean; sourceId: string };

function seenKey(pid: string, sourceId: string): string {
  return `${SEEN_PREFIX}${pid}.${sourceId}`;
}

function loadSeen(pid: string, sourceId: string): Set<string> | null {
  try {
    const raw = localStorage.getItem(seenKey(pid, sourceId));
    if (raw == null) return null;
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? new Set(arr.filter((v) => typeof v === "string")) : null;
  } catch {
    return null;
  }
}

function saveSeen(pid: string, sourceId: string, seen: Set<string>): void {
  try {
    localStorage.setItem(seenKey(pid, sourceId), JSON.stringify([...seen]));
  } catch {
    /* the next sync starts from the union again, which never unstars anything */
  }
}

function loadPending(pid: string): Record<string, PendingChange> {
  try {
    const parsed = JSON.parse(localStorage.getItem(PENDING_PREFIX + pid) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function savePending(pid: string, pending: Record<string, PendingChange>): void {
  try {
    localStorage.setItem(PENDING_PREFIX + pid, JSON.stringify(pending));
  } catch {
    /* best effort */
  }
}

/** Records a star change that still has to reach its server. */
export function markLibraryChangePending(
  pid: string,
  favId: string,
  inLibrary: boolean,
  sourceId: string,
): void {
  const pending = loadPending(pid);
  pending[favId] = { inLibrary, sourceId };
  savePending(pid, pending);
}

export function clearLibraryChangePending(pid: string, favId: string, inLibrary: boolean): void {
  const pending = loadPending(pid);
  // A newer opposite change may have been recorded while this one was in flight.
  if (pending[favId]?.inLibrary !== inLibrary) return;
  delete pending[favId];
  savePending(pid, pending);
}

function serverMangaId(favId: string): string | null {
  const at = favId.indexOf(AGG_SEP);
  const parsed = decodeMangaId(at >= 0 ? favId.slice(at + AGG_SEP.length) : favId);
  return parsed && isDigits(parsed.mangaId) ? parsed.mangaId : null;
}

/** Replaces the profile's stars when `fn` returns a new map; runs synchronously. */
export type FavoritesUpdate = (
  fn: (current: Map<string, SyncFav>) => Map<string, SyncFav>,
) => boolean;

async function syncSource(
  pid: string,
  source: MangaSource,
  update: FavoritesUpdate,
): Promise<{ added: number; removed: number }> {
  const server = makeServer(source.baseUrl);
  const client = makeClient(server);

  const pending = loadPending(pid);
  for (const [favId, change] of Object.entries(pending)) {
    if (change.sourceId !== source.id) continue;
    const mangaId = serverMangaId(favId);
    if (!mangaId) {
      clearLibraryChangePending(pid, favId, change.inLibrary);
      continue;
    }
    const ok = await gqlSetMangaInLibrary(client, mangaId, change.inLibrary).catch(() => false);
    if (ok) clearLibraryChangePending(pid, favId, change.inLibrary);
  }

  const nodes = await gqlLibrary(client);
  const titles: ServerLibraryTitle[] = [];
  for (const node of nodes) {
    if (node?.id == null || node?.sourceId == null) continue;
    const mangaId = String(node.id);
    const at = Number(node.inLibraryAt);
    titles.push({
      id: `${source.id}${AGG_SEP}${encodeMangaId(String(node.sourceId), mangaId)}`,
      title: String(node.title ?? "Untitled"),
      cover: `${server.base}/api/v1/manga/${mangaId}/thumbnail`,
      addedAt: Number.isFinite(at) && at > 0 ? at * 1000 : undefined,
    });
  }

  let result: LibraryMergeResult | null = null;
  const stillPending = new Set(
    Object.entries(loadPending(pid))
      .filter(([, change]) => change.sourceId === source.id)
      .map(([id]) => id),
  );
  const applied = update((current) => {
    result = mergeServerLibrary({
      sourceId: source.id,
      local: current,
      server: titles,
      lastSeen: loadSeen(pid, source.id),
      pending: stillPending,
      now: Date.now(),
    });
    return result.added || result.removed ? result.next : current;
  });
  const merged = result as LibraryMergeResult | null;
  if (!applied || !merged) return { added: 0, removed: 0 };

  const seen = new Set(merged.seen);
  for (const favId of merged.toAdd) {
    const mangaId = serverMangaId(favId);
    const ok = mangaId
      ? await gqlSetMangaInLibrary(client, mangaId, true).catch(() => false)
      : false;
    if (ok) seen.add(favId);
    else markLibraryChangePending(pid, favId, true, source.id);
  }
  saveSeen(pid, source.id, seen);
  return { added: merged.added, removed: merged.removed };
}

let running: Promise<void> | null = null;
let again = false;

/** Two-way sync of the profile's stars with every Suwayomi server's library. */
export function syncStarsWithServers(pid: string, update: FavoritesUpdate): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        const sources = listMangaSources().filter(
          (source) => source.kind === "suwayomi" && !!source.baseUrl,
        );
        for (const source of sources) {
          try {
            const { added, removed } = await syncSource(pid, source, update);
            if (added || removed)
              console.info("[manga-library-sync]", source.id, { added, removed });
          } catch (error) {
            // An unreachable server changes nothing; the next sync tries again.
            console.warn("[manga-library-sync] skipped", source.id, error);
          }
        }
      } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

const requestListeners = new Set<() => void>();

/** Asks the mounted favorites provider to sync now (e.g. when the Library opens). */
export function requestMangaLibrarySync(): void {
  for (const listener of requestListeners) listener();
}

export function onMangaLibrarySyncRequest(listener: () => void): () => void {
  requestListeners.add(listener);
  return () => requestListeners.delete(listener);
}
