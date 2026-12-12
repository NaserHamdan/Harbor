import { MediaServerHttpError, mediaServerRequest } from "@/lib/media-server/transport";
import type { PlexServerCandidate } from "@/lib/media-server/plex-auth";
import { LIBRIVOX_PAGE_SIZE } from "./librivox";
import type { BookProgress } from "./progress";
import {
  bookProgressFromFiles,
  fileWritesFor,
  type ServerFileProgress,
} from "./server-file-progress";
import { setServerCoverAuth } from "./server-ids";
import {
  AudiobookServerSignInError,
  AudiobookServerSignedOutError,
  audiobookServerId,
  audiobookServerTokens,
  findAudiobookServer,
  markAudiobookServerSignedOut,
  parseServerBookId,
  saveAudiobookServer,
  serverBookId,
  type AudiobookServer,
  type AudiobookServerLibrary,
  type AudiobookServerProvider,
} from "./servers";
import type { Audiobook, AudiobookChapter } from "./types";

// Plex has no audiobook library type: the usual setup is a Music library where each
// artist is an author, each album a book and each track one of its files, with "Store
// track progress" on so tracks keep a position. Times are in milliseconds and
// `lastViewedAt` in seconds.

export type RawPlexMetadata = {
  ratingKey?: string;
  key?: string;
  type?: string;
  title?: string | null;
  parentTitle?: string | null;
  grandparentTitle?: string | null;
  originalTitle?: string | null;
  parentRatingKey?: string;
  summary?: string | null;
  thumb?: string | null;
  parentThumb?: string | null;
  index?: number | null;
  parentIndex?: number | null;
  duration?: number | null;
  leafCount?: number | null;
  addedAt?: number | null;
  viewOffset?: number | null;
  viewCount?: number | null;
  lastViewedAt?: number | null;
  Genre?: { tag?: string }[] | null;
  Media?: { Part?: { key?: string; duration?: number | null }[] | null }[] | null;
  Chapter?: { tag?: string | null; startTimeOffset?: number | null }[] | null;
};

type Container = {
  MediaContainer?: {
    Metadata?: RawPlexMetadata[];
    Directory?: { key?: string; title?: string; type?: string; agent?: string }[];
  };
};

const TOKEN_PARAM = "X-Plex-Token";

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function names(list: (string | null | undefined)[]): string[] {
  return [...new Set(list.map((name) => name?.trim() ?? "").filter(Boolean))];
}

/** Plex asks for the token on every image, so cover links carry it like stream links. */
function withToken(server: AudiobookServer, path: string, token?: string): string {
  const url = new URL(path.replace(/^\/+/, ""), `${server.origin}/`);
  if (token) url.searchParams.set(TOKEN_PARAM, token);
  return url.toString();
}

function coverOf(server: AudiobookServer, album: RawPlexMetadata, token?: string) {
  const thumb = album.thumb || album.parentThumb;
  return thumb ? withToken(server, thumb, token) : undefined;
}

function playOrder(a: RawPlexMetadata, b: RawPlexMetadata): number {
  return (a.parentIndex ?? 1) - (b.parentIndex ?? 1) || (a.index ?? 0) - (b.index ?? 0);
}

function marksOf(track: RawPlexMetadata): AudiobookChapter["marks"] {
  const marks = (track.Chapter ?? [])
    .filter((chapter) => finite(chapter.startTimeOffset))
    .map((chapter) => ({
      title: chapter.tag?.trim() ?? "",
      startSeconds: Math.max(0, (chapter.startTimeOffset as number) / 1000),
    }))
    .sort((a, b) => a.startSeconds - b.startSeconds);
  return marks.length > 1 ? marks : undefined;
}

/** The shared book shape for an album; chapters only when its tracks and a token are given. */
export function plexBook(
  server: AudiobookServer,
  album: RawPlexMetadata,
  tracks?: readonly RawPlexMetadata[],
  token?: string,
): Audiobook | null {
  const itemId = album.ratingKey?.trim();
  const title = album.title?.trim();
  if (!itemId || !title || (album.type && album.type !== "album")) return null;
  const ordered = tracks ? [...tracks].sort(playOrder) : undefined;
  const chapters =
    ordered && token
      ? ordered
          .flatMap((track) => {
            const part = track.Media?.[0]?.Part?.[0];
            if (!track.ratingKey || !part?.key) return [];
            const duration = finite(track.duration) ? track.duration : part.duration;
            return [
              {
                id: track.ratingKey,
                index: 0,
                title: ordered.length === 1 ? "" : track.title?.trim() || "",
                streamUrl: withToken(server, part.key, token),
                durationSec: finite(duration) && duration > 0 ? duration / 1000 : undefined,
                readers: [],
                marks: marksOf(track),
              },
            ];
          })
          .map((chapter, index) => ({ ...chapter, index }))
      : undefined;
  const duration = ordered
    ? ordered.reduce((sum, track) => sum + (finite(track.duration) ? track.duration : 0), 0)
    : finite(album.duration)
      ? album.duration
      : 0;
  const cover = coverOf(server, album, token ?? audiobookServerTokens(server)?.accessToken);
  // The narrator is often the track artist when the album artist is the author.
  const narrators = ordered
    ? names(ordered.map((track) => track.originalTitle)).filter(
        (name) => name !== album.parentTitle?.trim(),
      )
    : [];
  return {
    id: serverBookId(server, itemId),
    source: "plex",
    sourceBookId: itemId,
    title,
    authors: names([album.parentTitle]),
    narrators,
    description: album.summary?.trim() || undefined,
    cover,
    coverThumb: cover,
    genres: names((album.Genre ?? []).map((genre) => genre.tag)),
    durationSec: duration > 0 ? duration / 1000 : undefined,
    chapterCount: chapters?.length ?? (finite(album.leafCount) ? album.leafCount : undefined),
    chapters,
  };
}

export function plexFileProgress(tracks: readonly RawPlexMetadata[]): ServerFileProgress[] {
  return tracks
    .filter((track) => track.ratingKey)
    .map((track) => ({
      chapterId: track.ratingKey as string,
      positionSec: finite(track.viewOffset) ? track.viewOffset / 1000 : 0,
      played: (track.viewCount ?? 0) > 0 && !(finite(track.viewOffset) && track.viewOffset > 0),
      playedAt: finite(track.lastViewedAt) ? track.lastViewedAt * 1000 : 0,
    }));
}

function headers(token?: string): Record<string, string> {
  return {
    Accept: "application/json",
    "X-Plex-Product": "Harbor",
    "X-Plex-Client-Identifier": "harbor",
    "X-Plex-Version": "1",
    ...(token ? { [TOKEN_PARAM]: token } : {}),
  };
}

async function request<T>(
  server: AudiobookServer,
  path: string,
  init: { method?: string } = {},
): Promise<T> {
  const token = audiobookServerTokens(server)?.accessToken;
  if (!token) throw new AudiobookServerSignedOutError(server.name);
  try {
    return (await mediaServerRequest<T>(server.origin, path, { ...init, headers: headers(token) }))
      .body;
  } catch (error) {
    if (error instanceof MediaServerHttpError && error.status === 401) {
      markAudiobookServerSignedOut(server);
      throw new AudiobookServerSignedOutError(server.name);
    }
    throw error;
  }
}

/** Library names that mean audiobooks in the app's languages. */
const AUDIOBOOK_NAME =
  /audio\s*-?\s*b(oo)?ks?|h(ö|oe)rb(ü|ue)ch|livres?\s+audio|audiolibr|audiolivr|luisterboek|audiobook|książk|аудиокниг|sesli\s+kitap|sách\s+nói|buku\s+audio|オーディオブック|有声|오디오북|ऑडियोबुक|كتب\s+صوتية|كتاب\s+صوتي/i;

/**
 * The Music libraries to show: those named or set up for audiobooks (the Audnexus agent),
 * or every Music library when none is, since a listener may keep books in any of them.
 */
export function plexAudiobookLibraries(
  directories: NonNullable<NonNullable<Container["MediaContainer"]>["Directory"]>,
): AudiobookServerLibrary[] {
  const music = directories.filter((entry) => entry.key && entry.type === "artist");
  const books = music.filter(
    (entry) =>
      AUDIOBOOK_NAME.test(entry.title ?? "") || /audnexus|audiobook/i.test(entry.agent ?? ""),
  );
  return (books.length > 0 ? books : music).map((entry) => ({
    id: entry.key as string,
    name: entry.title?.trim() || "",
  }));
}

async function libraries(server: AudiobookServer): Promise<AudiobookServerLibrary[]> {
  const body = await request<Container>(server, "/library/sections");
  return plexAudiobookLibraries(body?.MediaContainer?.Directory ?? []);
}

function albums(server: AudiobookServer, body: Container | null | undefined): Audiobook[] {
  return (body?.MediaContainer?.Metadata ?? [])
    .map((album) => plexBook(server, album))
    .filter((book): book is Audiobook => !!book);
}

async function libraryPage(
  server: AudiobookServer,
  libraryId: string,
  offset: number,
): Promise<Audiobook[]> {
  const query = new URLSearchParams({
    type: "9",
    sort: "addedAt:desc",
    "X-Plex-Container-Start": String(Math.max(0, offset)),
    "X-Plex-Container-Size": String(LIBRIVOX_PAGE_SIZE),
  });
  const body = await request<Container>(
    server,
    `/library/sections/${encodeURIComponent(libraryId)}/all?${query}`,
  );
  return albums(server, body);
}

async function search(server: AudiobookServer, term: string): Promise<Audiobook[]> {
  const trimmed = term.trim();
  if (!trimmed) return [];
  const found = await Promise.all(
    (await libraries(server)).map((library) =>
      request<Container>(
        server,
        `/library/sections/${encodeURIComponent(library.id)}/all?${new URLSearchParams({
          type: "9",
          title: trimmed,
          "X-Plex-Container-Size": "24",
        })}`,
      ).catch(() => null),
    ),
  );
  return found.flatMap((body) => albums(server, body));
}

/** Tracks read with the last detail, so the position read right after it needs no request. */
const detailTracks = new Map<string, RawPlexMetadata[]>();

async function detail(server: AudiobookServer, itemId: string): Promise<Audiobook | null> {
  const token = audiobookServerTokens(server)?.accessToken;
  if (!token) throw new AudiobookServerSignedOutError(server.name);
  const key = encodeURIComponent(itemId);
  let album: RawPlexMetadata | undefined;
  let tracks: RawPlexMetadata[];
  try {
    const [albumBody, children] = await Promise.all([
      request<Container>(server, `/library/metadata/${key}`),
      request<Container>(server, `/library/metadata/${key}/children`),
    ]);
    album = albumBody?.MediaContainer?.Metadata?.[0];
    tracks = children?.MediaContainer?.Metadata ?? [];
  } catch (error) {
    if (error instanceof MediaServerHttpError && error.status === 404) return null;
    throw error;
  }
  if (!album || tracks.length === 0) return null;
  // A one-file book (M4B) lists its chapters only on the track itself.
  if (tracks.length === 1 && tracks[0].ratingKey) {
    const one = await request<Container>(
      server,
      `/library/metadata/${encodeURIComponent(tracks[0].ratingKey)}?includeChapters=1`,
    ).catch(() => null);
    const full = one?.MediaContainer?.Metadata?.[0];
    if (full) tracks = [{ ...tracks[0], Chapter: full.Chapter }];
  }
  const book = plexBook(server, album, tracks, token);
  if (book) detailTracks.set(book.id, tracks);
  return book;
}

/** The file each book last wrote to, so a move to another file updates the ones between. */
const lastFile = new Map<string, number>();

async function progress(server: AudiobookServer, book: Audiobook): Promise<BookProgress | null> {
  let tracks = detailTracks.get(book.id);
  detailTracks.delete(book.id);
  if (!tracks) {
    await detail(server, book.sourceBookId);
    tracks = detailTracks.get(book.id) ?? [];
    detailTracks.delete(book.id);
  }
  const remote = bookProgressFromFiles(book, plexFileProgress(tracks));
  if (remote) lastFile.set(book.id, remote.chapterIndex);
  return remote;
}

async function progressList(
  server: AudiobookServer,
): Promise<{ itemId: string; updatedAt: number }[]> {
  const lists = await Promise.all(
    (await libraries(server)).map((library) =>
      request<Container>(
        server,
        `/library/sections/${encodeURIComponent(library.id)}/all?${new URLSearchParams({
          type: "10",
          sort: "lastViewedAt:desc",
          "X-Plex-Container-Size": "40",
        })}`,
      ).catch(() => null),
    ),
  );
  const latest = new Map<string, number>();
  for (const track of lists.flatMap((body) => body?.MediaContainer?.Metadata ?? [])) {
    if (!track.parentRatingKey || !finite(track.lastViewedAt) || track.lastViewedAt <= 0) continue;
    const at = track.lastViewedAt * 1000;
    if (at > (latest.get(track.parentRatingKey) ?? 0)) latest.set(track.parentRatingKey, at);
  }
  return [...latest]
    .map(([itemId, updatedAt]) => ({ itemId, updatedAt }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

const LIBRARY_IDENTIFIER = "com.plexapp.plugins.library";

async function pushProgress(
  server: AudiobookServer,
  book: Audiobook,
  entry: BookProgress,
): Promise<void> {
  const writes = fileWritesFor(book, entry, lastFile.get(book.id));
  for (const write of writes) {
    const key = encodeURIComponent(write.chapterId);
    if (write.played) {
      await request(server, `/:/scrobble?key=${key}&identifier=${LIBRARY_IDENTIFIER}`);
      continue;
    }
    const current = write === writes[writes.length - 1];
    if (!current)
      await request(server, `/:/unscrobble?key=${key}&identifier=${LIBRARY_IDENTIFIER}`);
    await request(
      server,
      `/:/progress?key=${key}&identifier=${LIBRARY_IDENTIFIER}&time=${Math.round(write.positionSec * 1000)}&state=stopped`,
    );
  }
  lastFile.set(book.id, entry.chapterIndex);
}

async function signOut(): Promise<void> {
  // Plex server tokens come from the plex.tv account and are not ended per device here.
}

export type { PlexServerCandidate } from "@/lib/media-server/plex-auth";

/**
 * Saves a server picked after the Plex sign-in, at the first of its addresses that
 * answers (local, then public, then relay).
 */
export async function connectPlexServer(
  candidate: PlexServerCandidate,
  profileId: string,
): Promise<AudiobookServer> {
  let failure: AudiobookServerSignInError | null = null;
  for (const origin of candidate.origins.length > 0 ? candidate.origins : [candidate.origin]) {
    try {
      await mediaServerRequest(origin, "/library/sections", { headers: headers(candidate.token) });
    } catch (error) {
      if (error instanceof MediaServerHttpError && (error.status === 401 || error.status === 403))
        failure = new AudiobookServerSignInError("credentials");
      else failure ??= new AudiobookServerSignInError("unreachable");
      continue;
    }
    const server: AudiobookServer = {
      id: audiobookServerId(`plex:${candidate.id}`, ""),
      profileId,
      kind: "plex",
      origin,
      name: candidate.name,
      username: "",
    };
    saveAudiobookServer(server, { accessToken: candidate.token });
    return server;
  }
  throw failure ?? new AudiobookServerSignInError("unreachable");
}

/** Remembered covers are stored without the token; this puts the current one back. */
setServerCoverAuth("plex", (bookId, url) => {
  const parsed = parseServerBookId(bookId);
  const server = parsed ? findAudiobookServer(parsed.serverId) : null;
  const token = server ? audiobookServerTokens(server)?.accessToken : undefined;
  if (!token) return url;
  try {
    const next = new URL(url);
    next.searchParams.set(TOKEN_PARAM, token);
    return next.toString();
  } catch {
    return url;
  }
});

export const plexProvider: AudiobookServerProvider = {
  kind: "plex",
  libraries,
  libraryPage,
  search,
  detail,
  progress,
  progressList,
  pushProgress,
  signOut,
};
