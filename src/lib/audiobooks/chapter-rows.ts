import type { BookModeChapter } from "./book-mode/types";
import type { AudiobookChapter } from "./types";

/**
 * One line in a book's chapter list. A file with embedded chapter markers (an M4B) lists
 * each marker; any other file is one line. Playback still goes file by file, so a row
 * names the file (`fileIndex`, its play-order index) and where in it the chapter starts.
 */
export type ChapterRow = {
  key: string;
  fileIndex: number;
  start: number;
  durationSec?: number;
  /** Empty when the source has none; the UI then shows a numbered fallback. */
  title: string;
  readers: string[];
};

type RowChapter = BookModeChapter & Partial<Pick<AudiobookChapter, "marks" | "readers">>;

/** Markers sit at most this far after the position and still count as reached. */
const MARK_SLACK_SECONDS = 0.25;

export function chapterRows(chapters: readonly RowChapter[]): ChapterRow[] {
  const rows: ChapterRow[] = [];
  chapters.forEach((chapter, fileIndex) => {
    const readers = chapter.readers ?? [];
    const marks = (chapter.marks ?? [])
      .filter((mark) => Number.isFinite(mark.startSeconds) && mark.startSeconds >= 0)
      .slice()
      .sort((a, b) => a.startSeconds - b.startSeconds);
    if (marks.length < 2) {
      rows.push({
        key: chapter.id,
        fileIndex,
        start: 0,
        durationSec: chapter.durationSec,
        title: chapter.title,
        readers,
      });
      return;
    }
    marks.forEach((mark, index) => {
      const end = marks[index + 1]?.startSeconds ?? chapter.durationSec;
      rows.push({
        key: `${chapter.id}:${index}`,
        fileIndex,
        start: mark.startSeconds,
        durationSec:
          end !== undefined && end > mark.startSeconds ? end - mark.startSeconds : undefined,
        title: mark.title,
        readers,
      });
    });
  });
  return rows;
}

/** The row playing at `position` seconds into file `fileIndex`, or -1 when none is. */
export function rowAt(rows: readonly ChapterRow[], fileIndex: number, position: number): number {
  let found = -1;
  rows.forEach((row, index) => {
    if (row.fileIndex !== fileIndex) return;
    if (found < 0 || row.start <= position + MARK_SLACK_SECONDS) found = index;
  });
  return found;
}

/** How far into `row` the listener is, 0 to 1; 0 when its length is unknown. */
export function rowProgress(row: ChapterRow, position: number): number {
  if (!row.durationSec || row.durationSec <= 0) return 0;
  return Math.min(1, Math.max(0, (position - row.start) / row.durationSec));
}
