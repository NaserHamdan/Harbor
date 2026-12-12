import type { ReadAlong } from "./read-along";

/** One place the query appears in the text, placed on the recording. */
export type BookSearchHit = {
  /** The recording's chapter (play order) that reads this passage. */
  chapterIndex: number;
  /** Estimated seconds into that chapter, a little before the passage. */
  offset: number;
  /** The text chapter the passage is in. */
  textChapter: number;
  before: string;
  match: string;
  after: string;
};

export type BookSearchResult = { hits: BookSearchHit[]; total: number };

export const BOOK_SEARCH_MIN_LENGTH = 2;
export const BOOK_SEARCH_LIMIT = 100;
const SNIPPET_CONTEXT = 60;
// Start a few seconds early so the listener hears the lead-in to the passage.
const LEAD_SECONDS = 5;
// LibriVox sections open with a spoken preamble ("Chapter one of ..., this is a LibriVox
// recording ...") that the text does not have.
const PREAMBLE_SECONDS = 15;

type Span = { textChapter: number; text: string };

type Prepared = {
  /** Per recorded chapter: lowercase, accent-free text with whitespace collapsed. */
  folded: string[];
  /** Per recorded chapter: for each folded character, its index in `raw`. */
  map: number[][];
  raw: string[];
  /** Per recorded chapter: where each text chapter's part starts in `raw`. */
  spans: { start: number; textChapter: number }[][];
};

function foldChar(char: string): string {
  if (/\s/.test(char)) return " ";
  if (char === "’" || char === "‘") return "'";
  if (char === "“" || char === "”") return '"';
  return char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Lowercases, strips accents and collapses whitespace, keeping where each character came from. */
export function foldText(text: string): { folded: string; map: number[] } {
  let folded = "";
  const map: number[] = [];
  let index = 0;
  for (const char of text) {
    const out = foldChar(char);
    if (out === " " && (folded === "" || folded.endsWith(" "))) {
      index += char.length;
      continue;
    }
    for (const piece of out) {
      folded += piece;
      map.push(index);
    }
    index += char.length;
  }
  return { folded, map };
}

/** Cuts `text` into `parts` pieces of near equal length, each cut on a space. */
export function splitText(text: string, parts: number): string[] {
  if (parts <= 1) return [text];
  const pieces: string[] = [];
  let from = 0;
  for (let part = 1; part < parts; part += 1) {
    let cut = Math.max(from, Math.round((text.length * part) / parts));
    const space = text.indexOf(" ", cut);
    cut = space >= 0 ? space : text.length;
    pieces.push(text.slice(from, cut));
    from = cut;
  }
  pieces.push(text.slice(from));
  return pieces;
}

/**
 * The text each recorded chapter reads. A text chapter read across several recorded
 * chapters is shared out between them evenly, in order.
 */
export function recordedTexts(readAlong: ReadAlong): Span[][] {
  const owners = new Map<number, number[]>();
  readAlong.sections.forEach((section, recorded) => {
    for (const textChapter of section) {
      const list = owners.get(textChapter) ?? [];
      list.push(recorded);
      owners.set(textChapter, list);
    }
  });
  const parts = new Map<number, string[]>();
  return readAlong.sections.map((section, recorded) =>
    section.map((textChapter) => {
      const sharers = owners.get(textChapter) ?? [recorded];
      let pieces = parts.get(textChapter);
      if (!pieces) {
        pieces = splitText(readAlong.text(textChapter), sharers.length);
        parts.set(textChapter, pieces);
      }
      return { textChapter, text: pieces[sharers.indexOf(recorded)] ?? "" };
    }),
  );
}

const prepared = new WeakMap<ReadAlong, Prepared>();

function prepare(readAlong: ReadAlong): Prepared {
  let ready = prepared.get(readAlong);
  if (ready) return ready;
  ready = { folded: [], map: [], raw: [], spans: [] };
  for (const spans of recordedTexts(readAlong)) {
    let raw = "";
    const starts: Prepared["spans"][number] = [];
    for (const span of spans) {
      if (raw) raw += "\n\n";
      starts.push({ start: raw.length, textChapter: span.textChapter });
      raw += span.text;
    }
    const { folded, map } = foldText(raw);
    ready.raw.push(raw);
    ready.folded.push(folded);
    ready.map.push(map);
    ready.spans.push(starts);
  }
  prepared.set(readAlong, ready);
  return ready;
}

/** Where in a recorded chapter a passage `fraction` of the way through its text is heard. */
export function estimateOffset(fraction: number, durationSec: number | undefined): number {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const preamble = durationSec > PREAMBLE_SECONDS * 8 ? PREAMBLE_SECONDS : 0;
  const at = preamble + Math.min(1, Math.max(0, fraction)) * (durationSec - preamble);
  return Math.max(0, Math.floor(at - LEAD_SECONDS));
}

function snippetEdge(text: string, from: number, to: number, forward: boolean): string {
  let piece = text.slice(from, to).replace(/\s+/g, " ");
  if (forward && to < text.length) {
    const space = piece.lastIndexOf(" ");
    if (space > SNIPPET_CONTEXT / 2) piece = piece.slice(0, space);
    piece = `${piece.trimEnd()}…`;
  } else if (!forward && from > 0) {
    const space = piece.indexOf(" ");
    if (space >= 0 && space < SNIPPET_CONTEXT / 2) piece = piece.slice(space + 1);
    piece = `…${piece.trimStart()}`;
  }
  return piece;
}

/**
 * Finds `query` in the text the recording was read from, case and accents ignored, and
 * places each match on the recording by how far through its chapter's text it falls.
 */
export function searchBook(
  readAlong: ReadAlong,
  durations: readonly (number | undefined)[],
  query: string,
  limit = BOOK_SEARCH_LIMIT,
): BookSearchResult {
  const needle = foldText(query.trim()).folded.trim();
  if (needle.length < BOOK_SEARCH_MIN_LENGTH) return { hits: [], total: 0 };
  const ready = prepare(readAlong);
  const hits: BookSearchHit[] = [];
  let total = 0;
  ready.folded.forEach((folded, chapterIndex) => {
    const raw = ready.raw[chapterIndex];
    const map = ready.map[chapterIndex];
    let at = folded.indexOf(needle);
    while (at >= 0) {
      total += 1;
      if (hits.length < limit) {
        const start = map[at];
        const end = map[at + needle.length - 1] + 1;
        const spans = ready.spans[chapterIndex];
        let textChapter = spans[0]?.textChapter ?? 0;
        for (const span of spans) if (span.start <= start) textChapter = span.textChapter;
        hits.push({
          chapterIndex,
          offset: estimateOffset(folded.length ? at / folded.length : 0, durations[chapterIndex]),
          textChapter,
          before: snippetEdge(raw, Math.max(0, start - SNIPPET_CONTEXT), start, false),
          match: raw.slice(start, end).replace(/\s+/g, " "),
          after: snippetEdge(raw, end, Math.min(raw.length, end + SNIPPET_CONTEXT), true),
        });
      }
      at = folded.indexOf(needle, at + needle.length);
    }
  });
  return { hits, total };
}
