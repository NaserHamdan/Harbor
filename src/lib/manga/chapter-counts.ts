import { useEffect, useMemo, useSyncExternalStore } from "react";
import { activeMangaSourceId } from "./sources";
import { makeClient, makeServer } from "./sources/suwayomi/model";
import { suwayomiTargetFor } from "./suwayomi-target";
import { gqlChapterCounts, type SuwayomiChapterCounts } from "./sources/suwayomi/graphql";
import { subscribeSuwayomiProgressPushed } from "./sources/suwayomi/progress-events";
import { subscribeMangaLibraryChanged } from "./library-events";

export type MangaChapterCounts = SuwayomiChapterCounts;

type MangaRef = { id: string; sourceId?: string };
type Target = { base: string; mangaId: number };

const BATCH = 200;
const FLUSH_DELAY_MS = 30;
const FOCUS_REFRESH_MS = 30_000;
const PROGRESS_REFRESH_MS = 2_000;

// Keyed by server and server manga id, so the same extension id on two servers never collides.
const cache = new Map<string, MangaChapterCounts>();
const fetchedAt = new Map<string, number>();
const inflight = new Set<string>();
const queue = new Map<string, Set<number>>();
const listeners = new Set<() => void>();
let version = 0;
let staleBefore = 0;
let flushTimer = 0;
let lastInvalidate = 0;
let progressTimer = 0;
let wired = false;

const keyOf = (t: Target) => `${t.base}|${t.mangaId}`;

function targetOf(manga: MangaRef): Target | null {
  const sourceId = manga.sourceId || activeMangaSourceId();
  return suwayomiTargetFor({ id: manga.id, sourceId: sourceId === "all" ? undefined : sourceId });
}

function notify(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function invalidate(): void {
  lastInvalidate = Date.now();
  staleBefore = lastInvalidate;
  notify();
}

function wireRefreshTriggers(): void {
  if (wired) return;
  wired = true;
  window.addEventListener("focus", () => {
    if (Date.now() - lastInvalidate >= FOCUS_REFRESH_MS) invalidate();
  });
  subscribeMangaLibraryChanged(invalidate);
  subscribeSuwayomiProgressPushed(() => {
    window.clearTimeout(progressTimer);
    progressTimer = window.setTimeout(invalidate, PROGRESS_REFRESH_MS);
  });
}

function subscribe(listener: () => void): () => void {
  wireRefreshTriggers();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function flush(): Promise<void> {
  flushTimer = 0;
  const work = [...queue];
  queue.clear();
  await Promise.all(
    work.map(async ([base, idSet]) => {
      const ids = [...idSet];
      const client = makeClient(makeServer(base));
      for (let i = 0; i < ids.length; i += BATCH) {
        const slice = ids.slice(i, i + BATCH);
        const counts = await gqlChapterCounts(client, slice).catch(() => null);
        const now = Date.now();
        for (const mangaId of slice) {
          const key = keyOf({ base, mangaId });
          inflight.delete(key);
          if (!counts) continue;
          fetchedAt.set(key, now);
          const c = counts.get(mangaId);
          if (c) cache.set(key, c);
        }
      }
    }),
  );
  notify();
}

function request(target: Target): void {
  const key = keyOf(target);
  if (inflight.has(key) || (fetchedAt.get(key) ?? -1) >= staleBefore) return;
  inflight.add(key);
  const ids = queue.get(target.base) ?? new Set<number>();
  ids.add(target.mangaId);
  queue.set(target.base, ids);
  if (!flushTimer) flushTimer = window.setTimeout(() => void flush(), FLUSH_DELAY_MS);
}

function useVersion(): number {
  return useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  );
}

/** Total and unread chapters of one title on its Suwayomi server; undefined elsewhere. */
export function useChapterCountsFor(manga: MangaRef): MangaChapterCounts | undefined {
  const v = useVersion();
  const { id, sourceId } = manga;
  const target = useMemo(() => targetOf({ id, sourceId }), [id, sourceId]);
  useEffect(() => {
    if (target) request(target);
  }, [target, v]);
  return target ? cache.get(keyOf(target)) : undefined;
}

/** Counts for a list of titles, keyed by each title's id. */
export function useMangaChapterCounts(
  items: readonly MangaRef[],
): ReadonlyMap<string, MangaChapterCounts> {
  const v = useVersion();
  const targets = useMemo(() => items.map((item) => [item.id, targetOf(item)] as const), [items]);
  useEffect(() => {
    for (const [, target] of targets) if (target) request(target);
  }, [targets, v]);
  return useMemo(() => {
    const out = new Map<string, MangaChapterCounts>();
    for (const [id, target] of targets) {
      const c = target ? cache.get(keyOf(target)) : undefined;
      if (c) out.set(id, c);
    }
    return out;
  }, [targets, v]);
}

const UNREAD_ONLY_KEY = "harbor.manga.unread-only.v1";
const unreadOnlyListeners = new Set<() => void>();

function readUnreadOnly(): boolean {
  try {
    return localStorage.getItem(UNREAD_ONLY_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribeUnreadOnly(listener: () => void): () => void {
  unreadOnlyListeners.add(listener);
  return () => unreadOnlyListeners.delete(listener);
}

export function setMangaUnreadOnly(enabled: boolean): void {
  try {
    localStorage.setItem(UNREAD_ONLY_KEY, enabled ? "1" : "0");
  } catch {
    /* listeners still update this session */
  }
  for (const listener of unreadOnlyListeners) listener();
}

/** Shared "unread only" filter for the Library page and Browse. */
export function useMangaUnreadOnly(): boolean {
  return useSyncExternalStore(subscribeUnreadOnly, readUnreadOnly, () => false);
}

/** Keeps titles with unread chapters; titles without known counts stay visible. */
export function filterUnread<T extends { id: string }>(
  items: readonly T[],
  counts: ReadonlyMap<string, MangaChapterCounts>,
): T[] {
  return items.filter((item) => (counts.get(item.id)?.unread ?? 1) > 0);
}
