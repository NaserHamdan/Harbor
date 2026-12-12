import type { Audiobook, AudiobookChapter } from "../types";

/** What book mode needs from a chapter; any source's `AudiobookChapter` fits. */
export type BookModeChapter = Pick<
  AudiobookChapter,
  "id" | "index" | "title" | "streamUrl" | "durationSec"
>;

/** What book mode needs from a book; an `Audiobook` with its chapters loaded fits. */
export type BookModeBook = Pick<Audiobook, "id" | "title" | "authors" | "cover"> & {
  chapters?: BookModeChapter[];
};

/** A chapter marker inside the playing file (M4B and chaptered MP3), from mpv. */
export type BookChapterMark = { title: string; startSeconds: number };

export type BookModePhase = "idle" | "loading" | "playing" | "paused" | "error";
