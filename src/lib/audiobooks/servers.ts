import { activeProfileId } from "@/lib/active-profile-id";
import { durableSetItem } from "@/lib/durable-store";
import { mediaServerConnections, mediaServerToken } from "@/lib/media-server/connections";
import { getSecret, setSecret } from "@/lib/secret-store";
import type { AudiobookSummary } from "./library";
import type { BookProgress } from "./progress";
import { SERVER_KINDS, type AudiobookServerKind } from "./server-ids";
import type { Audiobook } from "./types";

/**
 * Audiobook servers the listener signs in to: Audiobookshelf, Jellyfin and Plex. Each
 * sign-in belongs to one profile, because the server account, and so its listening
 * progress, is that person's.
 */
export type { AudiobookServerKind } from "./server-ids";
export { isServerBookId, parseServerBookId, serverBookId } from "./server-ids";

export type AudiobookServer = {
  id: string;
  profileId: string;
  kind: AudiobookServerKind;
  origin: string;
  /** The server's own name when it has one, else its host. */
  name: string;
  username: string;
  /** The account's id at the server, for servers whose routes need it (Jellyfin). */
  userId?: string;
  /**
   * A Jellyfin or Plex server already connected under Settings > Home servers: its token
   * and address are read from that connection, so the listener signs in only once.
   */
  linkedConnectionId?: string;
  /** Set once the server refused the saved sign-in; cleared by signing in again. */
  signedOut?: boolean;
};

export type AudiobookServerLibrary = { id: string; name: string };

/** A series at the server, with its books in series order when the list includes them. */
export type AudiobookServerSeries = {
  id: string;
  libraryId: string;
  name: string;
  books: AudiobookSummary[];
};

/** A collection at the server, with its books in the server's order. */
export type AudiobookServerCollection = {
  id: string;
  libraryId: string;
  name: string;
  books: AudiobookSummary[];
  createdAt: number;
  updatedAt: number;
};

/** A bookmark as the server keeps it: book-wide seconds and a title. */
export type ServerBookmark = { itemId: string; time: number; title: string; createdAt: number };

/** One listening session at the server; `deviceId` says which device recorded it. */
export type ServerSession = {
  id: string;
  itemId: string;
  deviceId: string | null;
  seconds: number;
  /** Local day `YYYY-MM-DD` it was heard on. */
  day: string;
  updatedAt: number;
};

/** A session this device records, sent again with a growing `seconds` while it lasts. */
export type SessionPush = {
  id: string;
  deviceId: string;
  seconds: number;
  /** Book-wide seconds where the session started and where it is now. */
  startTime: number;
  currentTime: number;
  startedAt: number;
  updatedAt: number;
  day: string;
};

/** What a server kind provides; the screens and the sync only talk to this. */
export type AudiobookServerProvider = {
  kind: AudiobookServerKind;
  libraries(server: AudiobookServer, signal?: AbortSignal): Promise<AudiobookServerLibrary[]>;
  /** Newest additions first, `offset` books in. */
  libraryPage(
    server: AudiobookServer,
    libraryId: string,
    offset: number,
    signal?: AbortSignal,
  ): Promise<Audiobook[]>;
  search(server: AudiobookServer, term: string, signal?: AbortSignal): Promise<Audiobook[]>;
  /** The book with its chapters, or null when the server no longer has it. */
  detail(server: AudiobookServer, itemId: string, signal?: AbortSignal): Promise<Audiobook | null>;
  /** The server's position for one book, in Harbor's shape (needs the loaded chapters). */
  progress(server: AudiobookServer, book: Audiobook): Promise<BookProgress | null>;
  /** Every book the server holds a position for, with when it last changed. */
  progressList(server: AudiobookServer): Promise<{ itemId: string; updatedAt: number }[]>;
  pushProgress(server: AudiobookServer, book: Audiobook, entry: BookProgress): Promise<void>;
  signOut(server: AudiobookServer): Promise<void>;
  // Series and collections; a server kind without them leaves these out.
  /** Series with the most recently added books first, `offset` series in. */
  seriesPage?(
    server: AudiobookServer,
    libraryId: string,
    offset: number,
    signal?: AbortSignal,
  ): Promise<AudiobookServerSeries[]>;
  /** Every book of one series, in series order. */
  seriesBooks?(
    server: AudiobookServer,
    libraryId: string,
    seriesId: string,
    signal?: AbortSignal,
  ): Promise<Audiobook[]>;
  collections?(server: AudiobookServer): Promise<AudiobookServerCollection[]>;
  /** Errors carry the HTTP `status`; 403 means the account may not make collections. */
  createCollection?(
    server: AudiobookServer,
    collection: { libraryId: string; name: string; itemIds: string[] },
  ): Promise<{ id: string }>;
  updateCollection?(
    server: AudiobookServer,
    collectionId: string,
    change: { name?: string; add: string[]; remove: string[] },
  ): Promise<void>;
  deleteCollection?(server: AudiobookServer, collectionId: string): Promise<void>;
  /** Optional: kinds without bookmarks or sessions leave those local. */
  bookmarks?: {
    list(server: AudiobookServer): Promise<ServerBookmark[]>;
    add(server: AudiobookServer, itemId: string, time: number, title: string): Promise<void>;
    update(server: AudiobookServer, itemId: string, time: number, title: string): Promise<void>;
    remove(server: AudiobookServer, itemId: string, time: number): Promise<void>;
  };
  sessions?: {
    push(server: AudiobookServer, book: Audiobook, session: SessionPush): Promise<void>;
    /** Newest first, `page` from 0. */
    list(server: AudiobookServer, page: number): Promise<ServerSession[]>;
  };
};

const KEY = "harbor.audiobooks.servers.v1";
/** One secret per profile holding every server's tokens, so a backup restore can retarget it. */
export const SERVER_TOKENS_SECRET = "harbor.audiobooks.server-tokens.v1";
const listeners = new Set<() => void>();

function valid(value: unknown): value is AudiobookServer {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.profileId === "string" &&
    SERVER_KINDS.includes(v.kind as AudiobookServerKind) &&
    typeof v.origin === "string" &&
    typeof v.name === "string" &&
    typeof v.username === "string"
  );
}

function all(): AudiobookServer[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(value) ? value.filter(valid) : [];
  } catch {
    return [];
  }
}

function write(servers: AudiobookServer[]): void {
  durableSetItem(KEY, JSON.stringify(servers));
  for (const listener of listeners) listener();
}

export function listAudiobookServers(profileId = activeProfileId()): AudiobookServer[] {
  const servers = all().filter((server) => server.profileId === profileId);
  if (!servers.some((server) => server.linkedConnectionId)) return servers;
  const connections = new Map(mediaServerConnections(profileId).map((c) => [c.id, c]));
  // A linked server follows its home-server connection when that one moves address.
  return servers.map((server) => {
    const connection = server.linkedConnectionId
      ? connections.get(server.linkedConnectionId)
      : undefined;
    return connection ? { ...server, origin: connection.origin } : server;
  });
}

export function findAudiobookServer(
  id: string,
  profileId = activeProfileId(),
): AudiobookServer | null {
  return listAudiobookServers(profileId).find((server) => server.id === id) ?? null;
}

export function subscribeAudiobookServers(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export type ServerTokens = { accessToken: string; refreshToken?: string };

function readTokenMap(profileId: string): Record<string, ServerTokens> {
  try {
    const value = JSON.parse(getSecret(`${SERVER_TOKENS_SECRET}.${profileId}`) ?? "{}") as unknown;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, ServerTokens>)
      : {};
  } catch {
    return {};
  }
}

export function audiobookServerTokens(server: AudiobookServer): ServerTokens | null {
  if (server.linkedConnectionId) {
    const connection = mediaServerConnections(server.profileId).find(
      (entry) => entry.id === server.linkedConnectionId,
    );
    const token = connection ? mediaServerToken(connection) : null;
    return token ? { accessToken: token } : null;
  }
  const tokens = readTokenMap(server.profileId)[server.id];
  return tokens && typeof tokens.accessToken === "string" && tokens.accessToken ? tokens : null;
}

export function setAudiobookServerTokens(
  server: Pick<AudiobookServer, "id" | "profileId">,
  tokens: ServerTokens | null,
): void {
  const map = readTokenMap(server.profileId);
  if (tokens) map[server.id] = tokens;
  else delete map[server.id];
  const key = `${SERVER_TOKENS_SECRET}.${server.profileId}`;
  setSecret(key, Object.keys(map).length > 0 ? JSON.stringify(map) : null);
}

/**
 * Adds or replaces a server (same kind and origin and user counts as the same one). A
 * linked server keeps no tokens of its own.
 */
export function saveAudiobookServer(server: AudiobookServer, tokens: ServerTokens | null): void {
  const others = all().filter((entry) => entry.id !== server.id);
  write([...others, server]);
  setAudiobookServerTokens(server, server.linkedConnectionId ? null : tokens);
}

export function markAudiobookServerSignedOut(server: AudiobookServer): void {
  write(all().map((entry) => (entry.id === server.id ? { ...entry, signedOut: true } : entry)));
}

export function removeAudiobookServer(server: AudiobookServer): void {
  write(all().filter((entry) => entry.id !== server.id || entry.profileId !== server.profileId));
  setAudiobookServerTokens(server, null);
}

/** A stable id for one account on one server. */
export function audiobookServerId(origin: string, username: string): string {
  let hash = 2166136261;
  for (const char of `${origin.toLowerCase()}\n${username.toLowerCase()}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export type SignInFailure = "credentials" | "unreachable" | "invalid";

export class AudiobookServerSignInError extends Error {
  readonly reason: SignInFailure;
  constructor(reason: SignInFailure, detail?: string) {
    super(detail ?? reason);
    this.reason = reason;
    this.name = "AudiobookServerSignInError";
  }
}

/** Thrown when a server no longer accepts the saved sign-in. */
export class AudiobookServerSignedOutError extends Error {
  constructor(name: string) {
    super(`${name} sign-in expired`);
    this.name = "AudiobookServerSignedOutError";
  }
}
