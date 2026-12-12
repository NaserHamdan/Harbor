import { safeFetch } from "@/lib/safe-fetch";
import type { Audiobook, AudiobookChapter } from "./types";

// API reference: https://librivox.org/api/info. The audio itself is hosted on archive.org.
export const LIBRIVOX_ID = "librivox";
export const LIBRIVOX_NAME = "LibriVox";
export const LIBRIVOX_BASE = "https://librivox.org/api/feed";
export const LIBRIVOX_PAGE_SIZE = 32;

// The JSON feed sends most numbers as strings, and older projects leave fields empty.
type RawNumber = string | number | null | undefined;

type RawAuthor = { first_name?: string | null; last_name?: string | null };
type RawReader = { display_name?: string | null };

type RawSection = {
  id?: RawNumber;
  section_number?: RawNumber;
  title?: string | null;
  listen_url?: string | null;
  file_name?: string | null;
  playtime?: RawNumber;
  readers?: RawReader[] | null;
};

type RawBook = {
  id?: RawNumber;
  title?: string | null;
  description?: string | null;
  language?: string | null;
  num_sections?: RawNumber;
  totaltimesecs?: RawNumber;
  url_librivox?: string | null;
  url_iarchive?: string | null;
  url_zip_file?: string | null;
  url_text_source?: string | null;
  coverart_jpg?: string | null;
  coverart_thumbnail?: string | null;
  authors?: RawAuthor[] | null;
  genres?: { name?: string | null }[] | null;
  sections?: RawSection[] | null;
};

function toNumber(value: RawNumber): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value !== "string" || !value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Section play times come as plain seconds or as `HH:MM:SS`, depending on the endpoint. */
export function parseLibriVoxDuration(value: RawNumber): number | undefined {
  if (typeof value === "string" && value.includes(":")) {
    const parts = value.split(":").map((part) => Number(part));
    if (parts.length > 3 || parts.some((part) => !Number.isFinite(part) || part < 0)) {
      return undefined;
    }
    return parts.reduce((total, part) => total * 60 + part, 0);
  }
  const seconds = toNumber(value);
  return seconds !== undefined && seconds > 0 ? seconds : undefined;
}

// Feed links are a mix of http and https; mpv and the WebView both prefer https.
function secure(url: string | null | undefined): string | undefined {
  const trimmed = url?.trim();
  if (!trimmed) return undefined;
  return trimmed.replace(/^http:\/\//i, "https://");
}

function stripHtml(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const text = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text || undefined;
}

function authorName(author: RawAuthor): string {
  return [author.first_name, author.last_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

// Some sections come back with an empty listen_url; the file is still on the
// project's archive.org item under its file_name.
function sectionStreamUrl(section: RawSection, archiveUrl: string | undefined): string | undefined {
  const direct = secure(section.listen_url);
  if (direct) return direct;
  const fileName = section.file_name?.trim();
  const item = archiveUrl?.match(/archive\.org\/(?:details|download)\/([^/?#]+)/i)?.[1];
  if (!fileName || !item) return undefined;
  return `https://archive.org/download/${item}/${encodeURIComponent(fileName)}`;
}

function toChapters(raw: RawBook): AudiobookChapter[] {
  const archiveUrl = secure(raw.url_iarchive);
  return (raw.sections ?? [])
    .map((section, position) => ({
      section,
      order: toNumber(section.section_number) ?? position,
      streamUrl: sectionStreamUrl(section, archiveUrl),
    }))
    .filter((entry): entry is typeof entry & { streamUrl: string } => entry.streamUrl !== undefined)
    .sort((a, b) => a.order - b.order)
    .map(({ section, order, streamUrl }, index) => ({
      id: String(toNumber(section.id) ?? order),
      index,
      title: section.title?.trim() ?? "",
      streamUrl,
      durationSec: parseLibriVoxDuration(section.playtime),
      readers: unique((section.readers ?? []).map((reader) => reader.display_name?.trim() ?? "")),
    }));
}

export function libriVoxBook(raw: RawBook): Audiobook | null {
  const id = toNumber(raw.id);
  const title = raw.title?.trim();
  if (id === undefined || !title) return null;
  const chapters = raw.sections ? toChapters(raw) : undefined;
  return {
    id: `${LIBRIVOX_ID}:${id}`,
    source: "librivox",
    sourceBookId: String(id),
    title,
    authors: unique((raw.authors ?? []).map(authorName)),
    narrators: unique(chapters?.flatMap((chapter) => chapter.readers) ?? []),
    description: stripHtml(raw.description),
    cover: secure(raw.coverart_jpg),
    coverThumb: secure(raw.coverart_thumbnail),
    language: raw.language?.trim() || undefined,
    genres: unique((raw.genres ?? []).map((genre) => genre.name?.trim() ?? "")),
    durationSec: parseLibriVoxDuration(raw.totaltimesecs),
    chapterCount: chapters?.length ?? toNumber(raw.num_sections),
    chapters,
    pageUrl: secure(raw.url_librivox),
    textSource: secure(raw.url_text_source),
    // The zip of all chapters is published when a project is catalogued.
    recording: !raw.url_zip_file?.trim() || undefined,
  };
}

async function query(params: Record<string, string>, signal?: AbortSignal): Promise<Audiobook[]> {
  const search = new URLSearchParams({ format: "json", coverart: "1", ...params });
  const response = await safeFetch(`${LIBRIVOX_BASE}/audiobooks?${search}`, {
    headers: { Accept: "application/json" },
    signal,
  });
  // The feed answers a search with no matches with a 404 and an error body.
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`LibriVox ${response.status}`);
  const data = (await response.json()) as { books?: RawBook[] | Record<string, RawBook> };
  const books = Array.isArray(data.books) ? data.books : Object.values(data.books ?? {});
  return books.map(libriVoxBook).filter((book): book is Audiobook => !!book);
}

function page(offset: number): Record<string, string> {
  return {
    limit: String(LIBRIVOX_PAGE_SIZE),
    offset: String(Math.max(0, Math.floor(offset))),
  };
}

/**
 * Newest books first. The feed has no popularity order. Without `since` the newest ids
 * are mostly projects still being recorded, with no files or cover yet; `since` keeps only
 * catalogued (finished) books. The feed rejects `since` together with `author`, so search
 * results are filtered on `recording` instead.
 */
export function libriVoxLatest(
  offset: number,
  signal?: AbortSignal,
  includeRecording = false,
): Promise<Audiobook[]> {
  return query(
    { ...page(offset), ...(includeRecording ? {} : { since: "1" }), sort_order: "desc" },
    signal,
  );
}

/**
 * The feed's `title` filter is an exact match unless the term starts with `^`, which makes
 * it a prefix match. Catalog titles drop a leading article ("Adventures of Sherlock
 * Holmes"), so the term drops one too.
 */
function titlePrefix(term: string): string {
  return `^${term.replace(/^(?:the|an?)\s+/i, "") || term}`;
}

/** Titles that start with the term and authors' last names; title matches come first. */
export async function libriVoxSearch(
  term: string,
  offset: number,
  signal?: AbortSignal,
): Promise<Audiobook[]> {
  const trimmed = term.trim();
  if (!trimmed) return libriVoxLatest(offset, signal);
  const [byTitle, byAuthor] = await Promise.all([
    query({ ...page(offset), title: titlePrefix(trimmed) }, signal),
    query({ ...page(offset), author: trimmed }, signal),
  ]);
  const seen = new Set<string>();
  return [...byTitle, ...byAuthor].filter((book) => {
    if (seen.has(book.id)) return false;
    seen.add(book.id);
    return true;
  });
}

/** One book with its chapters, or null when LibriVox does not know the id. */
export async function libriVoxDetail(id: string, signal?: AbortSignal): Promise<Audiobook | null> {
  const bookId = id.startsWith(`${LIBRIVOX_ID}:`) ? id.slice(LIBRIVOX_ID.length + 1) : id;
  if (!/^\d+$/.test(bookId)) return null;
  const [book] = await query({ id: bookId, extended: "1" }, signal);
  return book ?? null;
}
