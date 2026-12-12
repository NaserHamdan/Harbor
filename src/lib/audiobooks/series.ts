import type { AudiobookSummary } from "./library";

/**
 * Books grouped by series. Folder books carry their series from tags or the folder layout;
 * server books from the server's own series. LibriVox's feed has no series field.
 */
export type SeriesShelfBook = { book: AudiobookSummary; sequence?: string };

export type SeriesShelf = {
  /** `seriesKey(name)`, so the same series written two ways is one shelf. */
  key: string;
  name: string;
  books: SeriesShelfBook[];
};

/** Case, spacing and a leading article do not make a different series. */
export function seriesKey(name: string): string {
  return name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/^(the|a|an)\s+/, "")
    .replace(/[\s_]+/g, " ")
    .trim();
}

function sequenceNumber(sequence: string | undefined): number | null {
  if (!sequence) return null;
  const match = /\d+(?:\.\d+)?/.exec(sequence);
  return match ? Number(match[0]) : null;
}

/** Numbered books in order (`2` before `10`, `1.5` between), unnumbered ones last. */
export function compareSequence(a: string | undefined, b: string | undefined): number {
  const left = sequenceNumber(a);
  const right = sequenceNumber(b);
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left - right || (a ?? "").localeCompare(b ?? "", undefined, { numeric: true });
}

export function sequenceIn(
  book: Pick<AudiobookSummary, "series">,
  key: string,
): string | undefined {
  return book.series?.find((entry) => seriesKey(entry.name) === key)?.sequence;
}

/** The book's place in the series, then its title, for a stable order. */
function sortShelf(books: SeriesShelfBook[]): SeriesShelfBook[] {
  return [...books].sort(
    (a, b) =>
      compareSequence(a.sequence, b.sequence) ||
      a.book.title.localeCompare(b.book.title, undefined, { numeric: true }),
  );
}

/**
 * Every series among the books, by name. A series needs `min` books here to be a shelf, so
 * a lone tagged book does not crowd the screen.
 */
export function groupSeries(books: readonly AudiobookSummary[], min = 2): SeriesShelf[] {
  const shelves = new Map<string, SeriesShelf>();
  for (const book of books) {
    const seen = new Set<string>();
    for (const entry of book.series ?? []) {
      const key = seriesKey(entry.name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const shelf = shelves.get(key) ?? { key, name: entry.name.trim(), books: [] };
      shelf.books.push({ book, ...(entry.sequence ? { sequence: entry.sequence } : {}) });
      shelves.set(key, shelf);
    }
  }
  return [...shelves.values()]
    .filter((shelf) => shelf.books.length >= min)
    .map((shelf) => ({ ...shelf, books: sortShelf(shelf.books) }))
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

/** The books of one series among `books`, in series order. */
export function seriesBooks(books: readonly AudiobookSummary[], key: string): SeriesShelfBook[] {
  return sortShelf(
    books.flatMap((book) => {
      const entry = book.series?.find((item) => seriesKey(item.name) === key);
      return entry ? [{ book, ...(entry.sequence ? { sequence: entry.sequence } : {}) }] : [];
    }),
  );
}
