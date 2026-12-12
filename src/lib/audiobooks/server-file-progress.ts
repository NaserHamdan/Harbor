import type { BookProgress } from "./progress";
import type { Audiobook } from "./types";

/**
 * Jellyfin and Plex keep a position per audio file, not per book. These helpers turn
 * the files' positions into Harbor's one book position and back, so both providers
 * read and write a multi-file book the same way.
 */

/** One file's state at the server; `playedAt` is when it last changed, in ms. */
export type ServerFileProgress = {
  chapterId: string;
  positionSec: number;
  played: boolean;
  playedAt: number;
};

/** What to write to one file at the server. */
export type ServerFileWrite = { chapterId: string; positionSec: number; played: boolean };

function lengthOf(book: Pick<Audiobook, "chapters" | "durationSec">): number {
  const chapters = book.chapters ?? [];
  return (
    chapters.reduce((sum, chapter) => sum + (chapter.durationSec ?? 0), 0) || book.durationSec || 0
  );
}

/**
 * The book position the files describe: the file paused part way through most recently,
 * else the file after the last one heard to its end. Null when nothing was heard.
 */
export function bookProgressFromFiles(
  book: Pick<Audiobook, "id" | "chapters" | "durationSec">,
  files: readonly ServerFileProgress[],
  speed = 1,
): BookProgress | null {
  const chapters = book.chapters ?? [];
  if (chapters.length === 0) return null;
  const indexOf = new Map(chapters.map((chapter, index) => [chapter.id, index]));
  const known = files.filter((file) => indexOf.has(file.chapterId));
  if (known.length === 0) return null;
  const updatedAt = Math.max(0, ...known.map((file) => file.playedAt));
  const partway = known
    .filter((file) => !file.played && file.positionSec > 0)
    .sort(
      (a, b) =>
        b.playedAt - a.playedAt ||
        (indexOf.get(b.chapterId) as number) - (indexOf.get(a.chapterId) as number),
    )[0];
  let index: number;
  let offset = 0;
  let finished = false;
  if (partway) {
    index = indexOf.get(partway.chapterId) as number;
    offset = partway.positionSec;
  } else {
    const heard = known.filter((file) => file.played);
    if (heard.length === 0) return null;
    const last = Math.max(...heard.map((file) => indexOf.get(file.chapterId) as number));
    finished = last === chapters.length - 1;
    index = finished ? last : last + 1;
  }
  const total = lengthOf(book);
  let before = 0;
  for (let i = 0; i < index; i += 1) before += chapters[i].durationSec ?? 0;
  return {
    bookId: book.id,
    chapterId: chapters[index].id,
    chapterIndex: index,
    offset,
    percent: finished ? 1 : total > 0 ? Math.min(1, (before + offset) / total) : 0,
    speed,
    finished,
    updatedAt,
  };
}

/** Files moved past are marked heard at most this many per push. */
const MAX_SPAN = 60;

/**
 * The writes one saved position needs: the current file's position, plus, after a move
 * to another file, the files in between marked heard (forward) or cleared (back), so the
 * server never keeps an older file looking like the place to resume.
 */
export function fileWritesFor(
  book: Pick<Audiobook, "chapters">,
  entry: Pick<BookProgress, "chapterId" | "chapterIndex" | "offset" | "finished">,
  previousIndex?: number,
): ServerFileWrite[] {
  const chapters = book.chapters ?? [];
  if (chapters.length === 0) return [];
  const byId = chapters.findIndex((chapter) => chapter.id === entry.chapterId);
  const index = byId >= 0 ? byId : Math.min(entry.chapterIndex, chapters.length - 1);
  const writes: ServerFileWrite[] = [];
  if (previousIndex !== undefined && previousIndex !== index && previousIndex < chapters.length) {
    const forward = previousIndex < index;
    const from = forward ? Math.max(previousIndex, index - MAX_SPAN) : index + 1;
    const to = forward ? index - 1 : Math.min(previousIndex, index + MAX_SPAN);
    for (let i = from; i <= to; i += 1)
      writes.push({ chapterId: chapters[i].id, positionSec: 0, played: forward });
  }
  writes.push({
    chapterId: chapters[index].id,
    positionSec: entry.finished ? 0 : Math.max(0, entry.offset),
    played: entry.finished,
  });
  return writes;
}
