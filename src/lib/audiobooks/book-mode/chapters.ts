import type { BookChapterMark, BookModeBook, BookModeChapter } from "./types";

/** Matches `AUDIOBOOK_CONNECTOR` in src-tauri/src/music/commands/book.rs. */
export const AUDIOBOOK_CONNECTOR = "audiobook";

/** Previous goes back to the start of the chapter until this far in, then to the one before. */
export const CHAPTER_RESTART_SECONDS = 3;

/** The playable chapters in play order; a chapter without a stream is skipped. */
export function chapterList(book: BookModeBook): BookModeChapter[] {
  return (book.chapters ?? [])
    .filter((chapter) => typeof chapter.streamUrl === "string" && chapter.streamUrl.trim() !== "")
    .slice()
    .sort((a, b) => a.index - b.index);
}

export function chapterTrackId(bookId: string, chapterId: string): string {
  return `${AUDIOBOOK_CONNECTOR}:${bookId}:${chapterId}`;
}

function durationLabel(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

/** The music engine's track shape for one chapter (Rust `MusicTrack`). */
export function chapterTrack(book: BookModeBook, chapter: BookModeChapter) {
  const seconds =
    typeof chapter.durationSec === "number" && Number.isFinite(chapter.durationSec)
      ? Math.max(0, Math.round(chapter.durationSec))
      : 0;
  return {
    id: chapterTrackId(book.id, chapter.id),
    connectorId: AUDIOBOOK_CONNECTOR,
    sourceId: null,
    playbackUrl: chapter.streamUrl,
    title: chapter.title,
    artist: book.authors.join(", "),
    album: book.title,
    artwork: book.cover ?? "",
    durationSeconds: seconds,
    durationLabel: durationLabel(seconds),
  };
}

/** Index of the embedded chapter marker playing at `position`, or -1 before the first. */
export function markerAt(markers: readonly BookChapterMark[], position: number): number {
  let found = -1;
  for (let index = 0; index < markers.length; index += 1) {
    if (markers[index].startSeconds <= position + 0.25) found = index;
    else break;
  }
  return found;
}

export type ChapterTarget =
  | { kind: "seek"; position: number }
  | { kind: "chapter"; index: number }
  | null;

/**
 * Next chapter: the next marker inside a chaptered file, otherwise the next file. A file
 * with a single marker or none is one chapter.
 */
export function nextChapterTarget(
  chapterCount: number,
  chapterIndex: number,
  markers: readonly BookChapterMark[],
  position: number,
): ChapterTarget {
  if (markers.length > 1) {
    const next = markers[markerAt(markers, position) + 1];
    if (next) return { kind: "seek", position: next.startSeconds };
  }
  return chapterIndex + 1 < chapterCount ? { kind: "chapter", index: chapterIndex + 1 } : null;
}

/** Previous chapter: back to the start of this one first, as music players do. */
export function previousChapterTarget(
  chapterIndex: number,
  markers: readonly BookChapterMark[],
  position: number,
): ChapterTarget {
  if (markers.length > 1) {
    const current = markerAt(markers, position);
    const start = current >= 0 ? markers[current].startSeconds : 0;
    if (position - start > CHAPTER_RESTART_SECONDS) return { kind: "seek", position: start };
    if (current > 0) return { kind: "seek", position: markers[current - 1].startSeconds };
  }
  if (position > CHAPTER_RESTART_SECONDS || chapterIndex === 0)
    return { kind: "seek", position: 0 };
  return { kind: "chapter", index: chapterIndex - 1 };
}
