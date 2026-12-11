/**
 * What book mode needs from a book. The fields match `Audiobook` and `AudiobookChapter`
 * in `../types.ts`, so a source's book plays without mapping; extra fields are ignored.
 */
export type BookModeChapter = {
  id: string;
  /** 0-based play order. */
  index: number;
  title: string;
  streamUrl: string;
  durationSec?: number;
};

export type BookModeBook = {
  id: string;
  title: string;
  authors: string[];
  cover?: string;
  chapters?: BookModeChapter[];
};

/** A chapter marker inside the playing file (M4B and chaptered MP3), from mpv. */
export type BookChapterMark = { title: string; startSeconds: number };

export type BookModePhase = "idle" | "loading" | "playing" | "paused" | "error";
