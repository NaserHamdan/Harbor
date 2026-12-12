// The shape every audiobook source returns, so the player and the screens never
// need to know where a book came from.

export type AudiobookSourceKind = "librivox" | "local" | "audiobookshelf" | "jellyfin" | "plex";

export type AudiobookSource = {
  id: string;
  name: string;
  kind: AudiobookSourceKind;
  location: string;
};

export type AudiobookChapter = {
  /** Stable within its book; the progress store keys positions by it. */
  id: string;
  /** Zero-based play order. */
  index: number;
  /** Empty when the source has none; the UI then shows a numbered fallback. */
  title: string;
  streamUrl: string;
  durationSec?: number;
  readers: string[];
  /**
   * Chapter markers embedded in the file (M4B and chaptered MP3), known before playback
   * so the book page can list them. Only sources that read the file itself fill it in.
   */
  marks?: { title: string; startSeconds: number }[];
};

export type AudiobookSeriesEntry = { name: string; sequence?: string; id?: string };

export type Audiobook = {
  /** `<source kind>:<id at the source>`, unique across sources. */
  id: string;
  source: AudiobookSourceKind;
  sourceBookId: string;
  title: string;
  authors: string[];
  narrators: string[];
  description?: string;
  cover?: string;
  coverThumb?: string;
  language?: string;
  genres: string[];
  /**
   * Series the book belongs to, with its place in each when the source knows it. `id` is
   * the series' id at a server source, so its other books can be asked for.
   */
  series?: AudiobookSeriesEntry[];
  /** The server library holding the book, for sources that have several. */
  libraryId?: string;
  durationSec?: number;
  chapterCount?: number;
  /** Present only once the book's detail has been loaded. */
  chapters?: AudiobookChapter[];
  pageUrl?: string;
  /** Where the recorded text is published (LibriVox `url_text_source`), often Project Gutenberg. */
  textSource?: string;
  /** A LibriVox project still being recorded: listed, but with no files or cover yet. */
  recording?: boolean;
};
