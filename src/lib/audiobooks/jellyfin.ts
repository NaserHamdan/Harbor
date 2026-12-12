import {
  MediaServerHttpError,
  candidateServerOrigins,
  mediaServerRequest,
} from "@/lib/media-server/transport";
import { LIBRIVOX_PAGE_SIZE } from "./librivox";
import type { BookProgress } from "./progress";
import {
  bookProgressFromFiles,
  fileWritesFor,
  type ServerFileProgress,
} from "./server-file-progress";
import {
  AudiobookServerSignInError,
  AudiobookServerSignedOutError,
  audiobookServerId,
  audiobookServerTokens,
  markAudiobookServerSignedOut,
  saveAudiobookServer,
  serverBookId,
  type AudiobookServer,
  type AudiobookServerLibrary,
  type AudiobookServerProvider,
} from "./servers";
import type { Audiobook, AudiobookChapter } from "./types";

// Jellyfin keeps audiobooks in "books" libraries as `AudioBook` items, one per audio
// file, with its own position per file. A book split over several files is a folder of
// them, so a folder whose files share one album (or carry none) is one book here, the way
// Audiobookshelf reads a folder. User data writes need Jellyfin 10.9 or newer.

const TICKS = 10_000_000;

type RawPerson = { Name?: string | null; Type?: string | null };
type RawChapter = { Name?: string | null; StartPositionTicks?: number | null };

export type RawJellyfinItem = {
  Id?: string;
  Name?: string | null;
  Type?: string | null;
  ParentId?: string | null;
  Album?: string | null;
  AlbumArtist?: string | null;
  AlbumArtists?: { Name?: string | null }[] | null;
  Artists?: string[] | null;
  People?: RawPerson[] | null;
  Overview?: string | null;
  Genres?: string[] | null;
  RunTimeTicks?: number | null;
  DateCreated?: string | null;
  IndexNumber?: number | null;
  ParentIndexNumber?: number | null;
  SortName?: string | null;
  ImageTags?: { Primary?: string } | null;
  ParentPrimaryImageItemId?: string | null;
  ParentPrimaryImageTag?: string | null;
  Chapters?: RawChapter[] | null;
  UserData?: {
    PlaybackPositionTicks?: number | null;
    Played?: boolean | null;
    LastPlayedDate?: string | null;
  } | null;
};

/** One book: the folder holding its files, or a single file standing alone. */
export type JellyfinGroup = { folderId?: string; files: RawJellyfinItem[] };

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function names(list: (string | null | undefined)[]): string[] {
  return [...new Set(list.map((name) => name?.trim() ?? "").filter(Boolean))];
}

function dateMs(value: string | null | undefined): number {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function playOrder(a: RawJellyfinItem, b: RawJellyfinItem): number {
  return (
    (a.ParentIndexNumber ?? 0) - (b.ParentIndexNumber ?? 0) ||
    (a.IndexNumber ?? Number.MAX_SAFE_INTEGER) - (b.IndexNumber ?? Number.MAX_SAFE_INTEGER) ||
    collator.compare(a.SortName ?? a.Name ?? "", b.SortName ?? b.Name ?? "")
  );
}

function albumKey(item: RawJellyfinItem): string {
  return item.Album?.trim().toLowerCase() ?? "";
}

/**
 * Files grouped into books. Files of one folder are one book when they share an album
 * (or none has one); files in a library's root, or in a folder of differing albums, are
 * books of their own. Order follows the input's first file of each book.
 */
export function groupJellyfinFiles(
  files: readonly RawJellyfinItem[],
  rootIds: ReadonlySet<string> = new Set(),
): JellyfinGroup[] {
  const byParent = new Map<string, RawJellyfinItem[]>();
  for (const file of files) {
    if (!file.Id) continue;
    const parent = file.ParentId ?? "";
    const list = byParent.get(parent);
    if (list) list.push(file);
    else byParent.set(parent, [file]);
  }
  const groups: JellyfinGroup[] = [];
  for (const [parent, list] of byParent) {
    const albums = new Set(list.map(albumKey).filter(Boolean));
    if (parent && !rootIds.has(parent) && list.length > 1 && albums.size <= 1)
      groups.push({ folderId: parent, files: [...list].sort(playOrder) });
    else for (const file of list) groups.push({ files: [file] });
  }
  return groups;
}

function imageUrl(server: AudiobookServer, itemId: string, tag: string): string {
  // Jellyfin serves item images without a sign-in.
  return `${server.origin}/Items/${encodeURIComponent(itemId)}/Images/Primary?tag=${encodeURIComponent(tag)}&maxHeight=600&quality=90`;
}

function coverOf(
  server: AudiobookServer,
  folder: RawJellyfinItem | undefined,
  first: RawJellyfinItem,
): string | undefined {
  if (folder?.Id && folder.ImageTags?.Primary)
    return imageUrl(server, folder.Id, folder.ImageTags.Primary);
  if (first.Id && first.ImageTags?.Primary)
    return imageUrl(server, first.Id, first.ImageTags.Primary);
  if (first.ParentPrimaryImageItemId && first.ParentPrimaryImageTag)
    return imageUrl(server, first.ParentPrimaryImageItemId, first.ParentPrimaryImageTag);
  return undefined;
}

function marksOf(file: RawJellyfinItem): AudiobookChapter["marks"] {
  const marks = (file.Chapters ?? [])
    .filter((chapter) => finite(chapter.StartPositionTicks))
    .map((chapter) => ({
      title: chapter.Name?.trim() ?? "",
      startSeconds: Math.max(0, (chapter.StartPositionTicks as number) / TICKS),
    }))
    .sort((a, b) => a.startSeconds - b.startSeconds);
  return marks.length > 1 ? marks : undefined;
}

/** The shared book shape; chapters (one per file) only when a token is given. */
export function jellyfinBook(
  server: AudiobookServer,
  group: JellyfinGroup,
  folder?: RawJellyfinItem,
  token?: string,
): Audiobook | null {
  const first = group.files[0];
  const itemId = group.folderId ?? first?.Id;
  if (!first || !itemId) return null;
  const albums = names(group.files.map((file) => file.Album));
  const title = (
    group.folderId
      ? (albums.length === 1 ? albums[0] : "") || folder?.Name
      : first.Album?.trim() || first.Name
  )?.trim();
  if (!title) return null;
  const authors = first.AlbumArtists?.length
    ? names(first.AlbumArtists.map((artist) => artist.Name))
    : names(first.AlbumArtist ? [first.AlbumArtist] : (first.Artists ?? []));
  // Audiobook taggers, and Audiobookshelf, keep the narrator in the composer tag.
  const narrators = names(
    (first.People ?? []).filter((person) => person.Type === "Composer").map((p) => p.Name),
  );
  const duration = group.files.reduce(
    (sum, file) => sum + (finite(file.RunTimeTicks) ? file.RunTimeTicks / TICKS : 0),
    0,
  );
  const chapters = token
    ? group.files.map((file, index) => ({
        id: file.Id as string,
        index,
        title: group.files.length === 1 ? "" : file.Name?.trim() || "",
        // `ApiKey` is the query sign-in current servers still take; mpv sends no headers.
        streamUrl: `${server.origin}/Audio/${encodeURIComponent(file.Id as string)}/stream?static=true&ApiKey=${encodeURIComponent(token)}`,
        durationSec: finite(file.RunTimeTicks) ? file.RunTimeTicks / TICKS : undefined,
        readers: [],
        marks: marksOf(file),
      }))
    : undefined;
  const cover = coverOf(server, folder, first);
  return {
    id: serverBookId(server, itemId),
    source: "jellyfin",
    sourceBookId: itemId,
    title,
    authors,
    narrators,
    description: (folder?.Overview ?? first.Overview)?.trim() || undefined,
    cover,
    coverThumb: cover,
    genres: names(folder?.Genres ?? first.Genres ?? []),
    durationSec: duration > 0 ? duration : undefined,
    chapterCount: group.files.length,
    chapters,
  };
}

/** Each file's position, in the shape the book position is worked out from. */
export function jellyfinFileProgress(files: readonly RawJellyfinItem[]): ServerFileProgress[] {
  return files
    .filter((file) => file.Id)
    .map((file) => ({
      chapterId: file.Id as string,
      positionSec: finite(file.UserData?.PlaybackPositionTicks)
        ? file.UserData.PlaybackPositionTicks / TICKS
        : 0,
      played: file.UserData?.Played === true,
      playedAt: dateMs(file.UserData?.LastPlayedDate),
    }));
}

function authHeader(token?: string): Record<string, string> {
  const value = `MediaBrowser Client="Harbor", Device="Harbor", DeviceId="harbor-audiobooks", Version="1"${token ? `, Token="${token}"` : ""}`;
  return { Accept: "application/json", Authorization: value };
}

async function request<T>(
  server: AudiobookServer,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const token = audiobookServerTokens(server)?.accessToken;
  if (!token) throw new AudiobookServerSignedOutError(server.name);
  try {
    return (
      await mediaServerRequest<T>(server.origin, path, { ...init, headers: authHeader(token) })
    ).body;
  } catch (error) {
    if (error instanceof MediaServerHttpError && error.status === 401) {
      markAudiobookServerSignedOut(server);
      throw new AudiobookServerSignedOutError(server.name);
    }
    throw error;
  }
}

function userPath(server: AudiobookServer): string {
  return `/Users/${encodeURIComponent(server.userId ?? "")}`;
}

const LIST_FIELDS = "ParentId,DateCreated,SortName,Genres,Overview";

async function items(
  server: AudiobookServer,
  params: Record<string, string>,
): Promise<RawJellyfinItem[]> {
  const query = new URLSearchParams(params);
  const body = await request<{ Items?: RawJellyfinItem[] }>(
    server,
    `${userPath(server)}/Items?${query}`,
  );
  return body?.Items ?? [];
}

async function libraries(server: AudiobookServer): Promise<AudiobookServerLibrary[]> {
  const body = await request<{ Items?: (RawJellyfinItem & { CollectionType?: string })[] }>(
    server,
    `${userPath(server)}/Views`,
  );
  return (body?.Items ?? [])
    .filter((view) => view.Id && view.CollectionType === "books")
    .map((view) => ({ id: view.Id as string, name: view.Name?.trim() || "" }));
}

/** Each library's books, newest first, kept a few minutes so paging stays cheap. */
const LISTING_TTL_MS = 5 * 60_000;
const LISTING_CHUNK = 1000;
const LISTING_MAX = 20_000;
const listings = new Map<string, { at: number; groups: Promise<JellyfinGroup[]> }>();

async function loadListing(server: AudiobookServer, libraryId: string): Promise<JellyfinGroup[]> {
  const files: RawJellyfinItem[] = [];
  for (let start = 0; start < LISTING_MAX; start += LISTING_CHUNK) {
    const page = await items(server, {
      ParentId: libraryId,
      Recursive: "true",
      IncludeItemTypes: "AudioBook",
      Fields: LIST_FIELDS,
      EnableUserData: "false",
      StartIndex: String(start),
      Limit: String(LISTING_CHUNK),
    });
    files.push(...page);
    if (page.length < LISTING_CHUNK) break;
  }
  const added = (group: JellyfinGroup) =>
    Math.max(...group.files.map((file) => dateMs(file.DateCreated)));
  return groupJellyfinFiles(files, new Set([libraryId])).sort((a, b) => added(b) - added(a));
}

function listing(server: AudiobookServer, libraryId: string, now = Date.now()) {
  const key = `${server.id}\n${libraryId}`;
  const cached = listings.get(key);
  if (cached && now - cached.at < LISTING_TTL_MS) return cached.groups;
  const groups = loadListing(server, libraryId);
  listings.set(key, { at: now, groups });
  groups.catch(() => listings.delete(key));
  return groups;
}

async function folders(
  server: AudiobookServer,
  groups: readonly JellyfinGroup[],
): Promise<Map<string, RawJellyfinItem>> {
  const ids = [...new Set(groups.flatMap((group) => (group.folderId ? [group.folderId] : [])))];
  if (ids.length === 0) return new Map();
  const found = await items(server, { Ids: ids.join(","), Fields: LIST_FIELDS });
  return new Map(found.flatMap((item) => (item.Id ? [[item.Id, item] as const] : [])));
}

async function booksOf(server: AudiobookServer, groups: JellyfinGroup[]): Promise<Audiobook[]> {
  const byId = await folders(server, groups).catch(() => new Map<string, RawJellyfinItem>());
  return groups
    .map((group) =>
      jellyfinBook(server, group, group.folderId ? byId.get(group.folderId) : undefined),
    )
    .filter((book): book is Audiobook => !!book);
}

async function libraryPage(
  server: AudiobookServer,
  libraryId: string,
  offset: number,
): Promise<Audiobook[]> {
  const groups = await listing(server, libraryId);
  const start = Math.max(0, offset);
  return booksOf(server, groups.slice(start, start + LIBRIVOX_PAGE_SIZE));
}

/** Most parents looked at to place loose files (search hits, positions) in their books. */
const PARENT_LOOKUPS = 12;

/** The books some files belong to, read from each file's folder. */
async function groupsForFiles(
  server: AudiobookServer,
  files: readonly RawJellyfinItem[],
): Promise<JellyfinGroup[]> {
  const roots = new Set((await libraries(server)).map((library) => library.id));
  const parents = [
    ...new Set(files.map((file) => file.ParentId ?? "").filter((id) => id && !roots.has(id))),
  ].slice(0, PARENT_LOOKUPS);
  const siblings = await Promise.all(
    parents.map((parentId) =>
      items(server, {
        ParentId: parentId,
        IncludeItemTypes: "AudioBook",
        Fields: LIST_FIELDS,
        EnableUserData: "false",
      }).catch(() => []),
    ),
  );
  const looked = new Set(parents);
  const loose = files.filter((file) => !looked.has(file.ParentId ?? ""));
  const groups = groupJellyfinFiles([...siblings.flat(), ...loose], roots);
  const wanted = new Set(files.map((file) => file.Id));
  return groups.filter((group) => group.files.some((file) => wanted.has(file.Id)));
}

async function search(server: AudiobookServer, term: string): Promise<Audiobook[]> {
  const trimmed = term.trim();
  if (!trimmed) return [];
  const hits = await items(server, {
    searchTerm: trimmed,
    Recursive: "true",
    IncludeItemTypes: "AudioBook",
    Fields: LIST_FIELDS,
    EnableUserData: "false",
    Limit: "40",
  });
  return booksOf(server, await groupsForFiles(server, hits));
}

const DETAIL_FIELDS = "ParentId,SortName,Genres,Overview,People,Chapters";
/** Files read with the last detail, so the position read right after it needs no request. */
const detailFiles = new Map<string, RawJellyfinItem[]>();

async function detail(server: AudiobookServer, itemId: string): Promise<Audiobook | null> {
  const token = audiobookServerTokens(server)?.accessToken;
  if (!token) throw new AudiobookServerSignedOutError(server.name);
  let item: RawJellyfinItem;
  try {
    item = await request<RawJellyfinItem>(
      server,
      `${userPath(server)}/Items/${encodeURIComponent(itemId)}?Fields=${DETAIL_FIELDS}`,
    );
  } catch (error) {
    if (error instanceof MediaServerHttpError && error.status === 404) return null;
    throw error;
  }
  if (!item?.Id) return null;
  const group: JellyfinGroup =
    item.Type === "AudioBook"
      ? { files: [item] }
      : {
          folderId: item.Id,
          files: (
            await items(server, {
              ParentId: item.Id,
              IncludeItemTypes: "AudioBook",
              Fields: DETAIL_FIELDS,
            })
          ).sort(playOrder),
        };
  if (group.files.length === 0) return null;
  const book = jellyfinBook(server, group, group.folderId ? item : undefined, token);
  if (book) detailFiles.set(book.id, group.files);
  return book;
}

async function progress(server: AudiobookServer, book: Audiobook): Promise<BookProgress | null> {
  let files = detailFiles.get(book.id);
  detailFiles.delete(book.id);
  if (!files) {
    await detail(server, book.sourceBookId);
    files = detailFiles.get(book.id) ?? [];
    detailFiles.delete(book.id);
  }
  return bookProgressFromFiles(book, jellyfinFileProgress(files));
}

async function progressList(
  server: AudiobookServer,
): Promise<{ itemId: string; updatedAt: number }[]> {
  const recent = (
    await items(server, {
      Recursive: "true",
      IncludeItemTypes: "AudioBook",
      SortBy: "DatePlayed",
      SortOrder: "Descending",
      Fields: "ParentId",
      Limit: "30",
    })
  ).filter((file) => dateMs(file.UserData?.LastPlayedDate) > 0);
  if (recent.length === 0) return [];
  const playedAt = new Map(recent.map((file) => [file.Id, dateMs(file.UserData?.LastPlayedDate)]));
  const groups = await groupsForFiles(server, recent);
  return groups
    .map((group) => ({
      itemId: (group.folderId ?? group.files[0].Id) as string,
      updatedAt: Math.max(...group.files.map((file) => playedAt.get(file.Id) ?? 0)),
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The file each book last wrote to, so a move to another file updates the ones between. */
const lastFile = new Map<string, number>();

async function pushProgress(
  server: AudiobookServer,
  book: Audiobook,
  entry: BookProgress,
): Promise<void> {
  const writes = fileWritesFor(book, entry, lastFile.get(book.id));
  const current = writes[writes.length - 1];
  for (const write of writes) {
    // Files passed over are dated just before the current one, which stays the newest.
    const at = new Date(Math.max(0, entry.updatedAt - (write === current ? 0 : 1000)));
    await request(
      server,
      `/UserItems/${encodeURIComponent(write.chapterId)}/UserData?userId=${encodeURIComponent(server.userId ?? "")}`,
      {
        method: "POST",
        body: {
          PlaybackPositionTicks: Math.round(write.positionSec * TICKS),
          Played: write.played,
          LastPlayedDate: at.toISOString(),
        },
      },
    );
  }
  lastFile.set(book.id, entry.chapterIndex);
}

/** Notes where the server's position sits, so the first push after opening knows it. */
function noteOpened(book: Audiobook, remote: BookProgress | null): void {
  if (remote) lastFile.set(book.id, remote.chapterIndex);
}

async function signOut(server: AudiobookServer): Promise<void> {
  // A linked server's token belongs to the home-server connection, which stays signed in.
  if (server.linkedConnectionId) return;
  await request(server, "/Sessions/Logout", { method: "POST" }).catch(() => {});
}

export type JellyfinSignIn = { origin: string; username: string; password: string };

type AuthResponse = { User?: { Id?: string; Name?: string }; AccessToken?: string };

/** Signs in and saves the server for `profileId`; a second sign-in to it replaces the first. */
export async function signInToJellyfin(
  form: JellyfinSignIn,
  profileId: string,
): Promise<AudiobookServer> {
  const origins = candidateServerOrigins(form.origin, "jellyfin");
  if (origins.length === 0) throw new AudiobookServerSignInError("invalid");
  let failure: AudiobookServerSignInError | null = null;
  for (const origin of origins) {
    let auth: AuthResponse;
    try {
      auth = (
        await mediaServerRequest<AuthResponse>(origin, "/Users/AuthenticateByName", {
          method: "POST",
          headers: authHeader(),
          body: { Username: form.username.trim(), Pw: form.password },
        })
      ).body;
    } catch (error) {
      // A wrong password is the server's answer; no other address will change it.
      if (error instanceof MediaServerHttpError && (error.status === 401 || error.status === 403))
        throw new AudiobookServerSignInError("credentials");
      if (!failure || failure.reason === "unreachable")
        failure = new AudiobookServerSignInError(
          error instanceof MediaServerHttpError ? "invalid" : "unreachable",
        );
      continue;
    }
    const token = auth?.AccessToken;
    const userId = auth?.User?.Id;
    if (!token || !userId) {
      failure = new AudiobookServerSignInError("invalid");
      continue;
    }
    const info = await mediaServerRequest<{ ServerName?: string }>(origin, "/System/Info/Public", {
      headers: { Accept: "application/json" },
    }).catch(() => null);
    const username = auth.User?.Name?.trim() || form.username.trim();
    const server: AudiobookServer = {
      id: audiobookServerId(origin, username),
      profileId,
      kind: "jellyfin",
      origin,
      name: info?.body?.ServerName?.trim() || new URL(origin).host,
      username,
      userId,
    };
    saveAudiobookServer(server, { accessToken: token });
    return server;
  }
  throw failure ?? new AudiobookServerSignInError("unreachable");
}

export const jellyfinProvider: AudiobookServerProvider = {
  kind: "jellyfin",
  libraries,
  libraryPage,
  search,
  detail,
  async progress(server, book) {
    const remote = await progress(server, book);
    noteOpened(book, remote);
    return remote;
  },
  progressList,
  pushProgress,
  signOut,
};
