// Concrete modules, never the @/lib/profile-sync barrel: the barrel re-exports the sync
// runner, which imports this module's registration through layout-sync/register.
import { markSectionDirty } from "@/lib/profile-sync/scheduler";
import { registerSection } from "@/lib/profile-sync/sections";
import type { SectionAdapter } from "@/lib/profile-sync/types";
import {
  mergeProgress,
  normalizeProgress,
  readBookProgressMap,
  replaceBookProgressMap,
  writeBookProgress,
  type BookProgress,
} from "./progress";

/** While a book plays, the account hears about it at most this often. */
export const SYNC_PUSH_INTERVAL_MS = 60_000;

let lastMarkedAt = -Infinity;

/**
 * Per-book merge, newest position wins (progress.ts). Applying a pulled value never marks
 * the section dirty, so two devices cannot echo the same position back and forth.
 */
export const audiobookProgressSection: SectionAdapter = {
  read: (profileId) => {
    const map = readBookProgressMap(profileId);
    return Object.keys(map).length > 0 ? map : null;
  },
  write: (profileId, value) => replaceBookProgressMap(normalizeProgress(value), profileId),
  merge: (local, incoming) => mergeProgress(local, incoming),
};

export function registerAudiobookProgressSection(): void {
  registerSection("audiobooks", audiobookProgressSection);
}

/**
 * Saves a position locally every time and queues it for the account on pause, chapter
 * change, finish or close (`settled`), otherwise at most once a minute.
 */
export function saveBookProgress(
  entry: BookProgress,
  settled: boolean,
  now = Date.now(),
  profileId?: string,
): void {
  if (!writeBookProgress(entry, profileId)) return;
  if (!settled && now - lastMarkedAt < SYNC_PUSH_INTERVAL_MS) return;
  lastMarkedAt = now;
  markSectionDirty("audiobooks");
}
