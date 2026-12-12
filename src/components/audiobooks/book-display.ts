import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { chapterList } from "@/lib/audiobooks/book-mode/chapters";
import type { BookModeState } from "@/lib/audiobooks/book-mode/player";
import { sleepRemainingSeconds } from "@/lib/audiobooks/book-mode/sleep-timer";
import { chapterRows, rowAt } from "@/lib/audiobooks/chapter-rows";

export const BOOK_SPEEDS = [0.5, 0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

export function speedLabel(speed: number): string {
  return `${Number(speed.toFixed(2))}×`;
}

/** Seconds until the sleep timer stops playback, refreshed every second while it runs. */
export function useSleepRemaining(state: BookModeState): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!state.sleep) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state.sleep]);
  return state.sleep ? sleepRemainingSeconds(state.sleep, now, state) : null;
}

/**
 * A scrubber's shown position: the dragged value until the player catches up with it, then
 * the live one again.
 */
export function useScrub(state: BookModeState) {
  const [scrub, setScrub] = useState<number | null>(null);
  useEffect(() => setScrub(null), [state.book?.id, state.chapterIndex]);
  useEffect(() => {
    if (scrub !== null && Math.abs(state.position - scrub) < 1.5) setScrub(null);
  }, [scrub, state.position]);
  return [scrub, setScrub] as const;
}

/** What the dock and the now-playing view both show about the loaded book. */
export function useBookDisplay(state: BookModeState, scrub: number | null) {
  const t = useT();
  const book = state.book;
  const chapters = book ? chapterList(book) : [];
  const chapter = chapters[state.chapterIndex];
  const marker = state.markerIndex >= 0 ? state.markers[state.markerIndex] : undefined;
  const chapterTitle =
    marker?.title ||
    chapter?.title ||
    t("audiobooks.chapterNumber", { number: state.chapterIndex + 1 });
  const duration = Math.max(state.duration || chapter?.durationSec || 0, 1);
  const position = Math.max(0, Math.min(scrub ?? state.position, duration));
  // The playing file's markers come from mpv, so a chaptered file lists them even when
  // its source could not.
  const rows = chapterRows(
    chapters.map((item, index) =>
      index === state.chapterIndex && state.markers.length > 1
        ? { ...item, marks: state.markers }
        : item,
    ),
  );
  return {
    chapters,
    chapter,
    chapterTitle,
    duration,
    position,
    percent: `${(position / duration) * 100}%`,
    rows,
    currentRow: rowAt(rows, state.chapterIndex, state.position),
    hasNext: state.chapterIndex + 1 < chapters.length || state.markers.length > 1,
    loading: state.phase === "loading",
    playing: state.phase === "playing",
  };
}
