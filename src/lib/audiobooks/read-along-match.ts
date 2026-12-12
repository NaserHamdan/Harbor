// Lines a recording's sections up with the chapters of its source text by title.
// Chapter-level only: a section maps to whole text chapters, never to a spot inside one.

/** A Project Gutenberg ebook number from a LibriVox `url_text_source` link. */
export function gutenbergIdFromUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return undefined;
  }
  if (!/(^|\.)gutenberg\.(org|net)$/i.test(parsed.hostname)) return undefined;
  const path = parsed.pathname;
  const id =
    path.match(/^\/(?:ebooks|etext)\/(\d+)(?:[./]|$)/i)?.[1] ??
    path.match(/^\/(?:files|cache\/epub)\/(\d+)(?:\/|$)/i)?.[1] ??
    // Old links name the book with a query: /etext?no=1661 or ebooks.php?id=1661.
    parsed.searchParams.get("no") ??
    parsed.searchParams.get("id") ??
    undefined;
  return id && /^\d+$/.test(id) && Number(id) > 0 ? String(Number(id)) : undefined;
}

// Front and back matter of a Gutenberg ebook that no recording reads as a chapter.
const BOILERPLATE =
  /project gutenberg|gutenberg license|full license|^\s*(table of )?contents\s*$|transcriber'?s? notes?|^\s*colophon\s*$|^\s*title page\s*$|^\s*imprint\s*$/i;

export function isBoilerplateChapter(title: string): boolean {
  return BOILERPLATE.test(title);
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
  seventh: 7,
  eighth: 8,
  ninth: 9,
  tenth: 10,
  eleventh: 11,
  twelfth: 12,
};

// Words that introduce a number ("Chapter IV", "Book the Second") and say nothing by themselves.
const MARKERS = new Set([
  "chapter",
  "chapters",
  "ch",
  "chap",
  "book",
  "books",
  "part",
  "parts",
  "volume",
  "vol",
  "section",
  "sections",
  "canto",
  "letter",
  "stave",
  "act",
  "scene",
  "no",
  "number",
]);

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "and",
  "in",
  "to",
  "on",
  "at",
  "for",
  "with",
  "by",
  "from",
  "is",
  "or",
]);

const ROMAN = /^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/;
const ROMAN_VALUES: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
const ROMAN_MAX = 200;
const RANGE_MAX = 60;

function romanValue(token: string): number | undefined {
  if (!token || !ROMAN.test(token)) return undefined;
  let total = 0;
  for (let index = 0; index < token.length; index += 1) {
    const value = ROMAN_VALUES[token[index]];
    const next = ROMAN_VALUES[token[index + 1]] ?? 0;
    total += value < next ? -value : value;
  }
  return total > 0 && total <= ROMAN_MAX ? total : undefined;
}

// Markers of the level above a chapter. Their numbers are kept apart, so "Book 2, Chapter 1"
// is chapter 1 of book 2 and never chapter 2.
const OUTER_MARKERS = new Set(["book", "books", "part", "parts", "volume", "vol"]);

export type TitleKey = {
  /** Chapter-level numbers, with ranges ("Chapters 3-5") spelled out. */
  numbers: Set<number>;
  /** Book, part and volume numbers. */
  outer: Set<number>;
  /** Content words, without markers, numbers and stopwords. */
  words: Set<string>;
  /** The title had an explicit range or list of chapter numbers ("Chapters 3-5", "1 & 2"). */
  range: boolean;
};

export function titleKey(title: string): TitleKey {
  const tokens = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/(\d)\s*[-\u2013\u2014]\s*(\d)/g, "$1 through $2")
    .replace(/\b([ivxlc]+)\s*[-\u2013\u2014]\s*([ivxlc]+)\b/g, "$1 through $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const numbers: number[] = [];
  const outer: number[] = [];
  const words = new Set<string>();
  let range = false;
  let afterMarker = false;
  let lastWasNumber = false;
  // Whether the marker in force is a book/part/volume one.
  let outerLevel = false;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    let value: number | undefined;
    if (/^\d+$/.test(token)) value = Number(token);
    else if (NUMBER_WORDS[token] !== undefined && (afterMarker || index === 0))
      value = NUMBER_WORDS[token];
    // Roman numerals count after a marker, as the whole title, or leading the title; a
    // leading lone "I" is taken for the pronoun.
    else if (afterMarker || tokens.length === 1 || (index === 0 && token.length > 1))
      value = romanValue(token);
    if (value !== undefined) {
      const list = outerLevel ? outer : numbers;
      const previous = tokens[index - 1];
      const start = lastWasNumber || afterMarker ? list.at(-1) : undefined;
      if ((previous === "through" || previous === "to") && start !== undefined && value > start) {
        for (let next = start + 1; next <= Math.min(value, start + RANGE_MAX); next += 1)
          list.push(next);
        if (!outerLevel) range = true;
      } else {
        if (previous === "and" && start !== undefined && !outerLevel) range = true;
        list.push(value);
      }
      afterMarker = false;
      lastWasNumber = true;
      continue;
    }
    const continues = lastWasNumber && (token === "through" || token === "to" || token === "and");
    if (MARKERS.has(token)) outerLevel = OUTER_MARKERS.has(token);
    else if (!continues && !(afterMarker && token === "the")) outerLevel = false;
    // "Book the Second", and the far end of "Chapters IV through VI", still read as numbers.
    afterMarker = MARKERS.has(token) || (afterMarker && token === "the") || continues;
    lastWasNumber = false;
    if (MARKERS.has(token) || STOPWORDS.has(token) || token === "through") continue;
    words.add(token);
  }
  return { numbers: new Set(numbers), outer: new Set(outer), words, range };
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const word of a) if (b.has(word)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function numberFit(section: Set<number>, chapter: Set<number>): number | undefined {
  if (!section.size || !chapter.size) return undefined;
  const values = [...chapter];
  if (values.every((value) => section.has(value))) return 1;
  return values.some((value) => section.has(value)) ? 0.25 : -1;
}

/** Below this a section and a chapter are not taken for each other. */
export const MATCH_THRESHOLD = 1.5;

/** How well a recorded section's title fits a text chapter's title. */
export function titleScore(section: TitleKey, chapter: TitleKey): number {
  const primary = numberFit(section.numbers, chapter.numbers);
  const outer = numberFit(section.outer, chapter.outer);
  let numbers = 0;
  if (primary !== undefined) numbers = primary === 1 ? 2 : primary === -1 ? -1 : 0.5;
  // A "Book II" heading against a section of book 1, or the other way round.
  if (outer !== undefined) numbers += outer === 1 ? 0.5 : outer === -1 ? -1 : 0;
  // A "Book II" heading against "Book 2, Chapter 1": right book, but not that chapter.
  if (primary === undefined && outer === 1 && section.numbers.size) numbers = 0.5;
  return numbers + 3 * overlap(section.words, chapter.words);
}

/**
 * For each section, the indices of the text chapters it reads, in order; empty when no
 * chapter fits. The order of both lists is kept: a later section never maps to an
 * earlier chapter than the one before it.
 */
export function matchChapters(
  sectionTitles: readonly string[],
  chapterTitles: readonly string[],
): number[][] {
  const sections = sectionTitles.map(titleKey);
  const chapterKeys = chapterTitles.map(titleKey);
  const usable = chapterTitles.map((title) => !isBoilerplateChapter(title));
  const n = sections.length;
  const m = chapterKeys.length;
  const score = (i: number, j: number) =>
    usable[j] && sectionTitles[i].trim() ? titleScore(sections[i], chapterKeys[j]) : 0;

  // One-to-one alignment that keeps both orders and maximises the total score.
  const best: number[][] = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => 0),
  );
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const pair = score(i - 1, j - 1);
      best[i][j] = Math.max(
        best[i - 1][j],
        best[i][j - 1],
        pair >= MATCH_THRESHOLD ? best[i - 1][j - 1] + pair : -Infinity,
      );
    }
  }
  const result: number[][] = sections.map(() => []);
  for (let i = n, j = m; i > 0 && j > 0;) {
    const pair = score(i - 1, j - 1);
    if (pair >= MATCH_THRESHOLD && best[i][j] === best[i - 1][j - 1] + pair) {
      result[i - 1] = [j - 1];
      i -= 1;
      j -= 1;
    } else if (best[i][j] === best[i - 1][j]) i -= 1;
    else j -= 1;
  }

  // A section that names a range ("Chapters 3-5") also takes the chapters around its match
  // while they stay inside the range and nobody else has them.
  const taken = new Set(result.flat());
  for (let i = 0; i < n; i += 1) {
    if (!sections[i].range || result[i].length !== 1) continue;
    const inRange = (j: number) => {
      const numbers = [...chapterKeys[j].numbers];
      return (
        usable[j] &&
        !taken.has(j) &&
        numbers.length > 0 &&
        numbers.every((value) => sections[i].numbers.has(value))
      );
    };
    for (let j = result[i][0] - 1; j >= 0 && inRange(j); j -= 1) {
      result[i].unshift(j);
      taken.add(j);
    }
    for (let j = result[i].at(-1)! + 1; j < m && inRange(j); j += 1) {
      result[i].push(j);
      taken.add(j);
    }
  }

  // A long chapter recorded in parts ("Chapter 5, part 2") shares the chapter its
  // neighbour matched.
  for (let i = 0; i < n; i += 1) {
    if (result[i].length) continue;
    const before = result[i - 1]?.at(-1);
    const after = result[i + 1]?.[0];
    for (const j of [before, after]) {
      if (j !== undefined && score(i, j) >= MATCH_THRESHOLD) {
        result[i] = [j];
        break;
      }
    }
  }

  // Between two matched anchors, untitled or number-only sections pair up in order with
  // the free chapters when the counts agree. A section with a title of its own that
  // matched nothing stays unmatched rather than guess.
  const anchors: { section: number; chapter: number }[] = [{ section: -1, chapter: -1 }];
  result.forEach((chapters, section) => {
    if (chapters.length) anchors.push({ section, chapter: chapters.at(-1)! });
  });
  anchors.push({ section: n, chapter: m });
  for (let a = 0; a + 1 < anchors.length; a += 1) {
    const from = anchors[a];
    const to = anchors[a + 1];
    const open: number[] = [];
    for (let i = from.section + 1; i < to.section; i += 1)
      if (!result[i].length && !sections[i].words.size) open.push(i);
    const free: number[] = [];
    const firstNext = to.section < n ? (result[to.section][0] ?? to.chapter) : m;
    for (let j = from.chapter + 1; j < firstNext; j += 1)
      if (usable[j] && !taken.has(j)) free.push(j);
    if (open.length && open.length === free.length) {
      open.forEach((section, index) => {
        result[section] = [free[index]];
        taken.add(free[index]);
      });
    }
  }
  return result;
}
