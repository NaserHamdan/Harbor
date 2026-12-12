import type { BookProgress } from "./progress";

/**
 * "Previously on": a reminder of where the listener was before they resume a book they
 * have been away from. The part that needs no model is built here: where they stopped,
 * when, and a replay of the last minutes. A spoken-word summary of what happened needs
 * a summarizer outside this repo; it plugs in through `setRecapSummarizer`.
 */

/** Away at least this long before a recap is offered. */
export const RECAP_MIN_AWAY_MS = 24 * 60 * 60 * 1000;
/** "Replay the last minutes" goes back this far, staying inside the chapter. */
export const RECAP_REPLAY_SECONDS = 120;

export type RecapChapter = { id: string; title: string };

export type BookRecap = {
  chapterIndex: number;
  chapterTitle: string;
  /** When the listener last stopped, the listening device's clock. */
  lastListenedAt: number;
  /** Where "Replay the last minutes" starts. */
  replayFrom: { chapterIndex: number; offset: number };
};

export function bookRecap(
  chapters: readonly RecapChapter[],
  progress: BookProgress | null,
  now: number,
): BookRecap | null {
  if (!progress || progress.finished || chapters.length === 0) return null;
  if (!Number.isFinite(progress.updatedAt) || now - progress.updatedAt < RECAP_MIN_AWAY_MS)
    return null;
  // Nothing has been heard yet worth recapping.
  if (progress.chapterIndex === 0 && progress.offset < RECAP_REPLAY_SECONDS / 4) return null;
  const byId = chapters.findIndex((chapter) => chapter.id === progress.chapterId);
  const chapterIndex =
    byId >= 0 ? byId : Math.min(Math.max(0, progress.chapterIndex), chapters.length - 1);
  return {
    chapterIndex,
    chapterTitle: chapters[chapterIndex]?.title ?? "",
    lastListenedAt: progress.updatedAt,
    replayFrom: { chapterIndex, offset: Math.max(0, progress.offset - RECAP_REPLAY_SECONDS) },
  };
}

export type RecapRequest = {
  bookId: string;
  title: string;
  authors: string[];
  chapterIndex: number;
  chapterTitle: string;
  /** Seconds into the chapter where the listener stopped; nothing after it may be told. */
  offset: number;
};

/** Returns a short spoiler-free summary of the story up to the request's position, or null. */
export type RecapSummarizer = (
  request: RecapRequest,
  signal: AbortSignal,
) => Promise<string | null>;

let summarizer: RecapSummarizer | null = null;

/** Nothing in this repo registers one yet; see the PR notes for what it needs. */
export function setRecapSummarizer(next: RecapSummarizer | null): void {
  summarizer = next;
}

export function recapSummarizer(): RecapSummarizer | null {
  return summarizer;
}

export const RECAP_SUMMARY_MAX = 1200;

/** A summarizer's answer, trimmed to plain text of a readable length. */
export function cleanRecapSummary(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.length > RECAP_SUMMARY_MAX ? `${clean.slice(0, RECAP_SUMMARY_MAX - 1)}…` : clean;
}
