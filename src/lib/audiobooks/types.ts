// The shape every audiobook source returns, so the player and the screens never
// need to know where a book came from.

export type AudiobookSourceKind = "librivox";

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
};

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
  durationSec?: number;
  chapterCount?: number;
  /** Present only once the book's detail has been loaded. */
  chapters?: AudiobookChapter[];
  pageUrl?: string;
};
