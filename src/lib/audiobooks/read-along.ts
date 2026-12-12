import { readEpubChapter, parseEpub, type EpubBook } from "@/lib/ebook/epub";
import { gutendexDetail, gutendexEpub } from "@/lib/ebook/gutendex";
import { chapterList } from "./book-mode/chapters";
import { gutenbergIdFromUrl, isBoilerplateChapter, matchChapters } from "./read-along-match";
import type { Audiobook } from "./types";

export { gutenbergIdFromUrl } from "./read-along-match";

export type ReadAlongChapter = { title: string; path: string };

export type ReadAlong = {
  gutenbergId: string;
  /** The text's chapters, Gutenberg's header and license left out. */
  chapters: ReadAlongChapter[];
  /** Per playable chapter of the recording (play order), the text chapters it reads. */
  sections: number[][];
  /** The plain text of one text chapter, paragraphs separated by blank lines. */
  text: (chapter: number) => string;
};

/** The Gutenberg ebook a LibriVox book was read from, when its text source names one. */
export function readAlongId(book: Pick<Audiobook, "source" | "textSource">): string | undefined {
  return book.source === "librivox" ? gutenbergIdFromUrl(book.textSource) : undefined;
}

// The license banner Gutenberg wraps around the text, which can sit inside a chapter.
function withoutBanner(text: string): string {
  const start = text.match(/\*{3}\s*START OF (?:THE|THIS) PROJECT GUTENBERG[^*]*\*{3}/i);
  const from = start ? start.index! + start[0].length : 0;
  const end = text.slice(from).search(/\*{3}\s*END OF (?:THE|THIS) PROJECT GUTENBERG/i);
  return text.slice(from, end >= 0 ? from + end : undefined).trim();
}

export function buildReadAlong(
  gutenbergId: string,
  epub: Pick<EpubBook, "chapters"> & Partial<EpubBook>,
  sectionTitles: readonly string[],
): ReadAlong {
  const chapters = epub.chapters
    .filter((chapter) => !isBoilerplateChapter(chapter.title))
    .map(({ title, path }) => ({ title, path }));
  const texts = new Map<number, string>();
  return {
    gutenbergId,
    chapters,
    sections: matchChapters(
      sectionTitles,
      chapters.map((chapter) => chapter.title),
    ),
    text: (index) => {
      const chapter = chapters[index];
      if (!chapter) return "";
      let text = texts.get(index);
      if (text === undefined) {
        text = withoutBanner(readEpubChapter(epub as EpubBook, chapter.path));
        texts.set(index, text);
      }
      return text;
    },
  };
}

const epubs = new Map<string, Promise<EpubBook>>();
const EPUB_CACHE_LIMIT = 4;

function gutenbergEpub(id: string): Promise<EpubBook> {
  let pending = epubs.get(id);
  if (!pending) {
    pending = gutendexDetail(id).then(async (detail) => {
      if (!detail?.epubUrl) throw new Error("This book has no EPUB edition.");
      return parseEpub(await gutendexEpub(detail.epubUrl));
    });
    epubs.set(id, pending);
    void pending.catch(() => {
      if (epubs.get(id) === pending) epubs.delete(id);
    });
    if (epubs.size > EPUB_CACHE_LIMIT) {
      const oldest = epubs.keys().next().value;
      if (oldest !== undefined) epubs.delete(oldest);
    }
  }
  return pending;
}

/** The book's Gutenberg text lined up with its chapters, or null when it has none. */
export async function loadReadAlong(book: Audiobook): Promise<ReadAlong | null> {
  const id = readAlongId(book);
  if (!id) return null;
  const epub = await gutenbergEpub(id);
  return buildReadAlong(
    id,
    epub,
    chapterList(book).map((chapter) => chapter.title),
  );
}
