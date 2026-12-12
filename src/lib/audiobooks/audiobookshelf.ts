import {
  MediaServerHttpError,
  mediaServerRequest,
  normalizeServerOrigin,
} from "@/lib/media-server/transport";
import { audiobookSummary } from "./library";
import { LIBRIVOX_PAGE_SIZE } from "./librivox";
import type { BookProgress } from "./progress";
import {
  AudiobookServerSignInError,
  audiobookServerId,
  audiobookServerTokens,
  markAudiobookServerSignedOut,
  saveAudiobookServer,
  serverBookId,
  setAudiobookServerTokens,
  type AudiobookServer,
  type AudiobookServerCollection,
  type AudiobookServerLibrary,
  type AudiobookServerSeries,
  type AudiobookServerProvider,
  type ServerBookmark,
  type ServerSession,
  type ServerTokens,
  type SessionPush,
} from "./servers";
import type { Audiobook, AudiobookChapter } from "./types";

// API: https://api.audiobookshelf.org. Since server 2.26 a sign-in returns a short-lived
// JWT access token plus a rotating refresh token (`x-return-tokens`); API keys made by an
// admin are long-lived and go in the same Bearer header. Requests run natively through
// `media_server_request`, so a server on the local network or behind HTTP works.

type RawAuthor = { id?: string; name?: string | null };
type RawSeries = { id?: string; name?: string | null; sequence?: string | null };

type RawMetadata = {
  title?: string | null;
  subtitle?: string | null;
  authors?: RawAuthor[] | null;
  authorName?: string | null;
  narrators?: string[] | null;
  narratorName?: string | null;
  series?: RawSeries[] | RawSeries | null;
  seriesName?: string | null;
  genres?: string[] | null;
  description?: string | null;
  language?: string | null;
};

type RawAudioFile = {
  ino?: string | number | null;
  index?: number | null;
  duration?: number | null;
  exclude?: boolean | null;
  metadata?: { filename?: string | null } | null;
};

type RawTrack = RawAudioFile & { startOffset?: number | null; title?: string | null };

type RawChapter = { id?: number; title?: string | null; start?: number | null; end?: number };

export type RawLibraryItem = {
  id?: string;
  libraryId?: string;
  mediaType?: string;
  updatedAt?: number;
  media?: {
    metadata?: RawMetadata | null;
    coverPath?: string | null;
    duration?: number | null;
    numTracks?: number | null;
    numAudioFiles?: number | null;
    tracks?: RawTrack[] | null;
    audioFiles?: RawAudioFile[] | null;
    chapters?: RawChapter[] | null;
  } | null;
};

export type RawMediaProgress = {
  libraryItemId?: string;
  episodeId?: string | null;
  duration?: number | null;
  progress?: number | null;
  currentTime?: number | null;
  isFinished?: boolean | null;
  lastUpdate?: number | null;
};

type LoginResponse = {
  user?: {
    id?: string;
    username?: string;
    accessToken?: string | null;
    refreshToken?: string | null;
    mediaProgress?: RawMediaProgress[] | null;
  };
};

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function names(list: (string | null | undefined)[]): string[] {
  return [...new Set(list.map((name) => name?.trim() ?? "").filter(Boolean))];
}

function splitNames(joined: string | null | undefined): string[] {
  return names((joined ?? "").split(","));
}

function seriesOf(metadata: RawMetadata): Audiobook["series"] {
  const raw = metadata.series;
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out = list
    .map((entry) => ({
      name: entry.name?.trim() ?? "",
      sequence: entry.sequence?.trim() || undefined,
      ...(entry.id ? { id: entry.id } : {}),
    }))
    .filter((entry) => entry.name);
  if (out.length > 0) return out;
  // The minified list sends "Name #2, Other #1" in one string.
  const joined = metadata.seriesName?.trim();
  if (!joined) return undefined;
  return joined.split(",").flatMap((part) => {
    const match = /^(.*?)(?:\s+#([^#]+))?$/.exec(part.trim());
    const name = match?.[1]?.trim();
    return name ? [{ name, sequence: match?.[2]?.trim() || undefined }] : [];
  });
}

function fileTitle(file: RawAudioFile): string {
  return (file.metadata?.filename ?? "").replace(/\.[^.]+$/, "").trim();
}

type Track = { ino: string; start: number; duration: number; title: string };

/** Play order with each file's start in the whole book; excluded files are left out. */
export function audiobookshelfTracks(item: RawLibraryItem): Track[] {
  const media = item.media ?? {};
  const source: RawTrack[] =
    media.tracks && media.tracks.length > 0
      ? media.tracks
      : [...(media.audioFiles ?? [])]
          .filter((file) => !file.exclude)
          .sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  let start = 0;
  const tracks: Track[] = [];
  for (const file of source) {
    if (file.ino === null || file.ino === undefined || file.ino === "") continue;
    const duration = finite(file.duration) && file.duration > 0 ? file.duration : 0;
    const offset = finite(file.startOffset) ? file.startOffset : start;
    tracks.push({
      ino: String(file.ino),
      start: offset,
      duration,
      title: file.title?.trim() || fileTitle(file),
    });
    start = offset + duration;
  }
  return tracks;
}

/**
 * Harbor plays a book file by file, so each audio file is a chapter; the book's own
 * chapters become the markers inside the file they start in. A file that holds exactly one
 * of them takes its title.
 */
function toChapters(
  server: AudiobookServer,
  item: RawLibraryItem,
  itemId: string,
  token: string,
): AudiobookChapter[] {
  const tracks = audiobookshelfTracks(item);
  const bookChapters = (item.media?.chapters ?? [])
    .filter((chapter) => finite(chapter.start))
    .map((chapter) => ({ title: chapter.title?.trim() ?? "", start: chapter.start as number }))
    .sort((a, b) => a.start - b.start);
  return tracks.map((track, index) => {
    const last = index === tracks.length - 1;
    const end = last ? Infinity : track.start + track.duration;
    const inside = bookChapters.filter(
      (chapter) => chapter.start >= track.start - 0.5 && chapter.start < end - 0.5,
    );
    const marks = inside.map((chapter) => ({
      title: chapter.title,
      startSeconds: Math.max(0, chapter.start - track.start),
    }));
    const title =
      inside.length === 1 && inside[0].title
        ? inside[0].title
        : tracks.length === 1
          ? ""
          : track.title;
    const query = new URLSearchParams({ token });
    return {
      id: track.ino,
      index,
      title,
      streamUrl: `${server.origin}/api/items/${encodeURIComponent(itemId)}/file/${encodeURIComponent(track.ino)}?${query}`,
      durationSec: track.duration > 0 ? track.duration : undefined,
      readers: [],
      marks: marks.length > 1 ? marks : undefined,
    };
  });
}

/** The shared book shape; chapters only when the item came with its files (`expanded=1`). */
export function audiobookshelfBook(
  server: AudiobookServer,
  item: RawLibraryItem,
  token?: string,
): Audiobook | null {
  const itemId = item.id?.trim();
  const metadata = item.media?.metadata ?? {};
  const title = metadata.title?.trim();
  if (!itemId || !title || (item.mediaType && item.mediaType !== "book")) return null;
  const media = item.media ?? {};
  const authors = metadata.authors?.length
    ? names(metadata.authors.map((author) => author.name))
    : splitNames(metadata.authorName);
  const narrators = metadata.narrators?.length
    ? names(metadata.narrators)
    : splitNames(metadata.narratorName);
  const hasFiles = !!(media.tracks?.length || media.audioFiles?.length);
  const chapters = token && hasFiles ? toChapters(server, item, itemId, token) : undefined;
  // Covers are the one image route Audiobookshelf serves without a sign-in.
  const cover = media.coverPath
    ? `${server.origin}/api/items/${encodeURIComponent(itemId)}/cover${finite(item.updatedAt) ? `?ts=${item.updatedAt}` : ""}`
    : undefined;
  const series = seriesOf(metadata);
  return {
    id: serverBookId(server, itemId),
    source: "audiobookshelf",
    sourceBookId: itemId,
    title: metadata.subtitle?.trim() ? `${title}: ${metadata.subtitle.trim()}` : title,
    authors,
    narrators,
    description: metadata.description?.trim() || undefined,
    cover,
    coverThumb: cover,
    language: metadata.language?.trim() || undefined,
    genres: names(metadata.genres ?? []),
    ...(series ? { series } : {}),
    ...(item.libraryId ? { libraryId: item.libraryId } : {}),
    durationSec: finite(media.duration) && media.duration > 0 ? media.duration : undefined,
    chapterCount:
      chapters?.length ??
      (finite(media.numTracks) ? media.numTracks : undefined) ??
      (finite(media.numAudioFiles) ? media.numAudioFiles : undefined),
    chapters,
  };
}

/** Seconds into the whole book for a Harbor position (file index plus offset in it). */
export function bookTimeOf(
  book: Pick<Audiobook, "chapters">,
  entry: Pick<BookProgress, "chapterId" | "chapterIndex" | "offset">,
): number {
  const chapters = book.chapters ?? [];
  const byId = chapters.findIndex((chapter) => chapter.id === entry.chapterId);
  const index = byId >= 0 ? byId : Math.min(entry.chapterIndex, chapters.length - 1);
  let before = 0;
  for (let i = 0; i < index; i += 1) before += chapters[i].durationSec ?? 0;
  return Math.max(0, before + entry.offset);
}

/** The file and offset in it for a book-wide time; the last file takes any overflow. */
export function spotAtBookTime(
  book: Pick<Audiobook, "chapters">,
  time: number,
): { chapterId: string; chapterIndex: number; offset: number } | null {
  const chapters = book.chapters ?? [];
  if (chapters.length === 0) return null;
  let index = 0;
  let start = 0;
  for (; index < chapters.length - 1; index += 1) {
    const length = chapters[index].durationSec ?? 0;
    if (time < start + length) break;
    start += length;
  }
  return { chapterId: chapters[index].id, chapterIndex: index, offset: Math.max(0, time - start) };
}

/** The server's book-wide position as Harbor's file and offset; null when nothing is saved. */
export function progressFromServer(
  book: Audiobook,
  raw: RawMediaProgress,
  speed = 1,
): BookProgress | null {
  const chapters = book.chapters ?? [];
  if (chapters.length === 0 || raw.episodeId) return null;
  const time = finite(raw.currentTime) ? Math.max(0, raw.currentTime) : 0;
  const finished = raw.isFinished === true;
  if (!finished && time <= 0) return null;
  const spot = spotAtBookTime(book, time);
  if (!spot) return null;
  const total = chapters.reduce((sum, chapter) => sum + (chapter.durationSec ?? 0), 0);
  const percent = finished
    ? 1
    : finite(raw.progress)
      ? Math.min(1, Math.max(0, raw.progress))
      : total > 0
        ? Math.min(1, time / total)
        : 0;
  return {
    bookId: book.id,
    ...spot,
    percent,
    speed,
    finished,
    updatedAt: finite(raw.lastUpdate) ? raw.lastUpdate : 0,
  };
}

/** The body for `PATCH /api/me/progress/<item>`. */
export function progressToServer(
  book: Audiobook,
  entry: BookProgress,
): { currentTime: number; duration: number; progress: number; isFinished: boolean } {
  const duration =
    (book.chapters ?? []).reduce((sum, chapter) => sum + (chapter.durationSec ?? 0), 0) ||
    book.durationSec ||
    0;
  const currentTime = bookTimeOf(book, entry);
  return {
    currentTime,
    duration,
    progress: entry.finished ? 1 : duration > 0 ? Math.min(1, currentTime / duration) : 0,
    isFinished: entry.finished,
  };
}

/** Thrown when the server no longer accepts the saved sign-in. */
export class AudiobookshelfSignedOutError extends Error {
  constructor() {
    super("Audiobookshelf sign-in expired");
    this.name = "AudiobookshelfSignedOutError";
  }
}

const refreshing = new Map<string, Promise<ServerTokens | null>>();

async function refreshTokens(server: AudiobookServer): Promise<ServerTokens | null> {
  const running = refreshing.get(server.id);
  if (running) return running;
  const tokens = audiobookServerTokens(server);
  if (!tokens?.refreshToken) return null;
  const request = mediaServerRequest<LoginResponse>(server.origin, "auth/refresh", {
    method: "POST",
    headers: { "x-refresh-token": tokens.refreshToken },
  })
    .then(({ body }) => {
      const accessToken = body?.user?.accessToken;
      if (!accessToken) return null;
      const next = { accessToken, refreshToken: body.user?.refreshToken || tokens.refreshToken };
      setAudiobookServerTokens(server, next);
      return next;
    })
    .catch((error: unknown) => {
      if (error instanceof MediaServerHttpError && error.status === 401) return null;
      throw error;
    })
    .finally(() => refreshing.delete(server.id));
  refreshing.set(server.id, request);
  return request;
}

/**
 * The access token for building stream links, refreshed first when it ends within the
 * hour, so a book opened now keeps playing for a while. API keys never expire this way.
 */
async function freshAccessToken(server: AudiobookServer): Promise<string> {
  const tokens = audiobookServerTokens(server);
  if (!tokens) throw new AudiobookshelfSignedOutError();
  const expiry = jwtExpiry(tokens.accessToken);
  if (tokens.refreshToken && expiry !== null && expiry - Date.now() < 3_600_000) {
    const next = await refreshTokens(server).catch(() => null);
    if (next) return next.accessToken;
  }
  return tokens.accessToken;
}

/** Milliseconds since the epoch when a JWT stops working, or null if it says nothing. */
export function jwtExpiry(token: string): number | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { exp?: unknown };
    return finite(json.exp) ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

async function request<T>(
  server: AudiobookServer,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const send = (token: string) =>
    mediaServerRequest<T>(server.origin, path, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
  const tokens = audiobookServerTokens(server);
  if (!tokens) throw new AudiobookshelfSignedOutError();
  try {
    return (await send(tokens.accessToken)).body;
  } catch (error) {
    if (!(error instanceof MediaServerHttpError) || error.status !== 401) throw error;
  }
  const next = await refreshTokens(server);
  if (!next) {
    markAudiobookServerSignedOut(server);
    throw new AudiobookshelfSignedOutError();
  }
  try {
    return (await send(next.accessToken)).body;
  } catch (error) {
    if (error instanceof MediaServerHttpError && error.status === 401) {
      markAudiobookServerSignedOut(server);
      throw new AudiobookshelfSignedOutError();
    }
    throw error;
  }
}

export type AudiobookshelfSignIn =
  | { origin: string; username: string; password: string }
  | { origin: string; apiKey: string };

export type { SignInFailure } from "./servers";

/** Kept as its own name for callers; the panel matches the shared base class. */
export class AudiobookshelfSignInError extends AudiobookServerSignInError {}

/** Signs in and saves the server for `profileId`; a second sign-in to it replaces the first. */
export async function signInToAudiobookshelf(
  form: AudiobookshelfSignIn,
  profileId: string,
): Promise<AudiobookServer> {
  let origin: string;
  try {
    origin = normalizeServerOrigin(form.origin);
  } catch {
    throw new AudiobookshelfSignInError("invalid");
  }
  const call = async <T>(
    path: string,
    init: Parameters<typeof mediaServerRequest>[2],
  ): Promise<T> => {
    try {
      return (await mediaServerRequest<T>(origin, path, init)).body;
    } catch (error) {
      if (error instanceof MediaServerHttpError && (error.status === 401 || error.status === 403))
        throw new AudiobookshelfSignInError("credentials");
      if (error instanceof MediaServerHttpError) throw new AudiobookshelfSignInError("invalid");
      throw new AudiobookshelfSignInError(
        "unreachable",
        error instanceof Error ? error.message : String(error),
      );
    }
  };
  let tokens: ServerTokens;
  let username: string;
  if ("apiKey" in form) {
    const apiKey = form.apiKey.trim();
    const me = await call<{ username?: string }>("api/me", {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    });
    tokens = { accessToken: apiKey };
    username = me?.username?.trim() || "";
  } else {
    const body = await call<LoginResponse>("login", {
      method: "POST",
      headers: { "x-return-tokens": "true", Accept: "application/json" },
      body: { username: form.username.trim(), password: form.password },
    });
    const accessToken = body?.user?.accessToken;
    // Servers before 2.26 have no access token; they are not supported.
    if (!accessToken) throw new AudiobookshelfSignInError("invalid");
    tokens = { accessToken, refreshToken: body.user?.refreshToken ?? undefined };
    username = body.user?.username?.trim() || form.username.trim();
  }
  const status = await call<{ serverName?: string } | null>("status", {}).catch(() => null);
  const server: AudiobookServer = {
    id: audiobookServerId(origin, username),
    profileId,
    kind: "audiobookshelf",
    origin,
    name: status?.serverName?.trim() || new URL(origin).host,
    username,
  };
  saveAudiobookServer(server, tokens);
  return server;
}

async function libraries(server: AudiobookServer): Promise<AudiobookServerLibrary[]> {
  const body = await request<{
    libraries?: { id?: string; name?: string; mediaType?: string }[];
  }>(server, "api/libraries");
  return (body?.libraries ?? [])
    .filter((library) => library.id && library.mediaType !== "podcast")
    .map((library) => ({ id: library.id as string, name: library.name?.trim() || "" }));
}

async function libraryPage(
  server: AudiobookServer,
  libraryId: string,
  offset: number,
): Promise<Audiobook[]> {
  const query = new URLSearchParams({
    limit: String(LIBRIVOX_PAGE_SIZE),
    page: String(Math.floor(Math.max(0, offset) / LIBRIVOX_PAGE_SIZE)),
    sort: "addedAt",
    desc: "1",
    minified: "1",
  });
  const body = await request<{ results?: RawLibraryItem[] }>(
    server,
    `api/libraries/${encodeURIComponent(libraryId)}/items?${query}`,
  );
  return (body?.results ?? [])
    .map((item) => audiobookshelfBook(server, item))
    .filter((book): book is Audiobook => !!book);
}

async function search(server: AudiobookServer, term: string): Promise<Audiobook[]> {
  const trimmed = term.trim();
  if (!trimmed) return [];
  const query = new URLSearchParams({ q: trimmed, limit: "24" });
  const found = await Promise.all(
    (await libraries(server)).map((library) =>
      request<{ book?: { libraryItem?: RawLibraryItem }[] }>(
        server,
        `api/libraries/${encodeURIComponent(library.id)}/search?${query}`,
      ).catch(() => null),
    ),
  );
  return found
    .flatMap((body) => body?.book ?? [])
    .map((entry) => (entry.libraryItem ? audiobookshelfBook(server, entry.libraryItem) : null))
    .filter((book): book is Audiobook => !!book);
}

async function detail(server: AudiobookServer, itemId: string): Promise<Audiobook | null> {
  const token = await freshAccessToken(server);
  try {
    const item = await request<RawLibraryItem>(
      server,
      `api/items/${encodeURIComponent(itemId)}?expanded=1`,
    );
    // A refresh during the request may have replaced the token the links were going to use.
    return audiobookshelfBook(server, item, audiobookServerTokens(server)?.accessToken ?? token);
  } catch (error) {
    if (error instanceof MediaServerHttpError && error.status === 404) return null;
    throw error;
  }
}

async function progress(server: AudiobookServer, book: Audiobook): Promise<BookProgress | null> {
  try {
    const raw = await request<RawMediaProgress>(
      server,
      `api/me/progress/${encodeURIComponent(book.sourceBookId)}`,
    );
    return raw ? progressFromServer(book, raw) : null;
  } catch (error) {
    // The server answers 404 for a book this user has not started.
    if (error instanceof MediaServerHttpError && error.status === 404) return null;
    throw error;
  }
}

async function progressList(
  server: AudiobookServer,
): Promise<{ itemId: string; updatedAt: number }[]> {
  const me = await request<{ mediaProgress?: RawMediaProgress[] }>(server, "api/me");
  return (me?.mediaProgress ?? [])
    .filter((entry) => entry.libraryItemId && !entry.episodeId)
    .map((entry) => ({
      itemId: entry.libraryItemId as string,
      updatedAt: finite(entry.lastUpdate) ? entry.lastUpdate : 0,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

async function pushProgress(
  server: AudiobookServer,
  book: Audiobook,
  entry: BookProgress,
): Promise<void> {
  await request(server, `api/me/progress/${encodeURIComponent(book.sourceBookId)}`, {
    method: "PATCH",
    body: progressToServer(book, entry),
  });
}

type RawSeriesEntry = { id?: string; name?: string | null; books?: RawLibraryItem[] | null };

type RawCollection = {
  id?: string;
  libraryId?: string;
  name?: string | null;
  books?: RawLibraryItem[] | null;
  lastUpdate?: number | null;
  createdAt?: number | null;
};

function bookList(
  server: AudiobookServer,
  items: RawLibraryItem[] | null | undefined,
): Audiobook[] {
  return (items ?? [])
    .map((item) => audiobookshelfBook(server, item))
    .filter((book): book is Audiobook => !!book);
}

/** A series from `GET /api/libraries/<id>/series`; null without an id or a name. */
export function audiobookshelfSeries(
  server: AudiobookServer,
  libraryId: string,
  raw: RawSeriesEntry,
): AudiobookServerSeries | null {
  const name = raw.name?.trim();
  if (!raw.id || !name) return null;
  return {
    id: raw.id,
    libraryId,
    name,
    books: bookList(server, raw.books).map((book) => audiobookSummary(book)),
  };
}

/** A collection from `GET /api/collections`; null without an id or a library. */
export function audiobookshelfCollection(
  server: AudiobookServer,
  raw: RawCollection,
): AudiobookServerCollection | null {
  if (!raw.id || !raw.libraryId) return null;
  return {
    id: raw.id,
    libraryId: raw.libraryId,
    name: raw.name?.trim() || "",
    books: bookList(server, raw.books).map((book) => ({
      ...audiobookSummary(book),
      libraryId: book.libraryId ?? raw.libraryId,
    })),
    createdAt: finite(raw.createdAt) ? raw.createdAt : 0,
    updatedAt: finite(raw.lastUpdate) ? raw.lastUpdate : 0,
  };
}

async function seriesPage(
  server: AudiobookServer,
  libraryId: string,
  offset: number,
): Promise<AudiobookServerSeries[]> {
  const query = new URLSearchParams({
    limit: String(LIBRIVOX_PAGE_SIZE),
    page: String(Math.floor(Math.max(0, offset) / LIBRIVOX_PAGE_SIZE)),
    sort: "lastBookAdded",
    desc: "1",
    minified: "1",
  });
  const body = await request<{ results?: RawSeriesEntry[] }>(
    server,
    `api/libraries/${encodeURIComponent(libraryId)}/series?${query}`,
  );
  return (body?.results ?? [])
    .map((entry) => audiobookshelfSeries(server, libraryId, entry))
    .filter((entry): entry is AudiobookServerSeries => !!entry);
}

/** The library filter for one series: `series.` and the id in base64. */
export function seriesFilter(seriesId: string): string {
  const bytes = new TextEncoder().encode(seriesId);
  return `series.${btoa(String.fromCharCode(...bytes))}`;
}

async function seriesBooks(
  server: AudiobookServer,
  libraryId: string,
  seriesId: string,
): Promise<Audiobook[]> {
  const query = new URLSearchParams({
    filter: seriesFilter(seriesId),
    sort: "sequence",
    limit: "200",
    page: "0",
    minified: "1",
  });
  const body = await request<{ results?: RawLibraryItem[] }>(
    server,
    `api/libraries/${encodeURIComponent(libraryId)}/items?${query}`,
  );
  return bookList(server, body?.results);
}

async function collections(server: AudiobookServer): Promise<AudiobookServerCollection[]> {
  const body = await request<{ collections?: RawCollection[] }>(server, "api/collections");
  return (body?.collections ?? [])
    .map((entry) => audiobookshelfCollection(server, entry))
    .filter((entry): entry is AudiobookServerCollection => !!entry);
}

async function createCollection(
  server: AudiobookServer,
  collection: { libraryId: string; name: string; itemIds: string[] },
): Promise<{ id: string }> {
  const body = await request<RawCollection>(server, "api/collections", {
    method: "POST",
    body: { libraryId: collection.libraryId, name: collection.name, books: collection.itemIds },
  });
  if (!body?.id) throw new Error("Audiobookshelf did not return the new collection");
  return { id: body.id };
}

async function updateCollection(
  server: AudiobookServer,
  collectionId: string,
  change: { name?: string; add: string[]; remove: string[] },
): Promise<void> {
  const path = `api/collections/${encodeURIComponent(collectionId)}`;
  if (change.name !== undefined)
    await request(server, path, { method: "PATCH", body: { name: change.name } });
  if (change.add.length > 0)
    await request(server, `${path}/batch/add`, { method: "POST", body: { books: change.add } });
  if (change.remove.length > 0)
    await request(server, `${path}/batch/remove`, {
      method: "POST",
      body: { books: change.remove },
    });
}

async function deleteCollection(server: AudiobookServer, collectionId: string): Promise<void> {
  try {
    await request(server, `api/collections/${encodeURIComponent(collectionId)}`, {
      method: "DELETE",
    });
  } catch (error) {
    // Already gone counts as deleted.
    if (error instanceof MediaServerHttpError && error.status === 404) return;
    throw error;
  }
}

async function signOut(server: AudiobookServer): Promise<void> {
  const tokens = audiobookServerTokens(server);
  if (!tokens?.refreshToken) return;
  await mediaServerRequest(server.origin, "logout", {
    method: "POST",
    headers: { "x-refresh-token": tokens.refreshToken },
  }).catch(() => {});
}

type RawBookmark = { libraryItemId?: string; time?: number; title?: string; createdAt?: number };

async function bookmarkList(server: AudiobookServer): Promise<ServerBookmark[]> {
  const me = await request<{ bookmarks?: RawBookmark[] }>(server, "api/me");
  return (me?.bookmarks ?? []).flatMap((raw) =>
    raw.libraryItemId && finite(raw.time)
      ? [
          {
            itemId: raw.libraryItemId,
            time: raw.time,
            title: raw.title ?? "",
            createdAt: finite(raw.createdAt) ? raw.createdAt : 0,
          },
        ]
      : [],
  );
}

function bookmarkPath(itemId: string): string {
  return `api/me/item/${encodeURIComponent(itemId)}/bookmark`;
}

const bookmarks: NonNullable<AudiobookServerProvider["bookmarks"]> = {
  list: bookmarkList,
  add: async (server, itemId, time, title) => {
    await request(server, bookmarkPath(itemId), { method: "POST", body: { time, title } });
  },
  update: async (server, itemId, time, title) => {
    await request(server, bookmarkPath(itemId), { method: "PATCH", body: { time, title } });
  },
  remove: async (server, itemId, time) => {
    try {
      await request(server, `${bookmarkPath(itemId)}/${encodeURIComponent(String(time))}`, {
        method: "DELETE",
      });
    } catch (error) {
      // Already gone at the server: what the delete wanted.
      if (!(error instanceof MediaServerHttpError && error.status === 404)) throw error;
    }
  },
};

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The body for `POST /api/session/local`, the route the mobile apps use for offline play. */
export function sessionToServer(book: Audiobook, session: SessionPush): Record<string, unknown> {
  const [y, m, d] = session.day.split("-").map(Number);
  const duration =
    (book.chapters ?? []).reduce((sum, chapter) => sum + (chapter.durationSec ?? 0), 0) ||
    book.durationSec ||
    0;
  return {
    id: session.id,
    libraryItemId: book.sourceBookId,
    mediaType: "book",
    displayTitle: book.title,
    displayAuthor: book.authors.join(", "),
    duration,
    // 3 is PlayMethod.LOCAL: played by the client from its own copy of the stream.
    playMethod: 3,
    mediaPlayer: "Harbor",
    deviceInfo: { deviceId: session.deviceId, clientName: "Harbor" },
    date: session.day,
    dayOfWeek: DAY_NAMES[new Date(y, m - 1, d).getDay()],
    timeListening: session.seconds,
    startTime: session.startTime,
    currentTime: session.currentTime,
    startedAt: session.startedAt,
    updatedAt: session.updatedAt,
  };
}

type RawSession = {
  id?: string;
  libraryItemId?: string;
  episodeId?: string | null;
  timeListening?: number;
  date?: string;
  updatedAt?: number;
  deviceInfo?: { deviceId?: string | null } | null;
};

const sessions: NonNullable<AudiobookServerProvider["sessions"]> = {
  push: async (server, book, session) => {
    await request(server, "api/session/local", {
      method: "POST",
      body: sessionToServer(book, session),
    });
  },
  list: async (server, page) => {
    const query = new URLSearchParams({ itemsPerPage: "50", page: String(page) });
    const body = await request<{ sessions?: RawSession[] }>(
      server,
      `api/me/listening-sessions?${query}`,
    );
    return (body?.sessions ?? []).flatMap((raw): ServerSession[] =>
      raw.id && raw.libraryItemId && !raw.episodeId && finite(raw.timeListening) && raw.date
        ? [
            {
              id: raw.id,
              itemId: raw.libraryItemId,
              deviceId: raw.deviceInfo?.deviceId ?? null,
              seconds: Math.max(0, raw.timeListening),
              day: raw.date,
              updatedAt: finite(raw.updatedAt) ? raw.updatedAt : 0,
            },
          ]
        : [],
    );
  },
};

export const audiobookshelfProvider: AudiobookServerProvider = {
  kind: "audiobookshelf",
  libraries,
  libraryPage,
  search,
  detail,
  progress,
  progressList,
  pushProgress,
  signOut,
  seriesPage,
  seriesBooks,
  collections,
  createCollection,
  updateCollection,
  deleteCollection,
  bookmarks,
  sessions,
};
