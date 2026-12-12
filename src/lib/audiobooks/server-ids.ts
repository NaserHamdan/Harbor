// Kept free of imports so the book loader can tell server books apart cheaply.
export type AudiobookServerKind = "audiobookshelf" | "jellyfin" | "plex";

export const SERVER_KINDS: readonly AudiobookServerKind[] = ["audiobookshelf", "jellyfin", "plex"];

/** Book ids from a server read `<kind>:<server id>:<item id at the server>`. */
export function serverBookId(
  server: { id: string; kind: AudiobookServerKind },
  itemId: string,
): string {
  return `${server.kind}:${server.id}:${itemId}`;
}

export function parseServerBookId(
  bookId: string,
): { kind: AudiobookServerKind; serverId: string; itemId: string } | null {
  const match = /^([a-z]+):([^:]+):(.+)$/.exec(bookId);
  if (!match || !SERVER_KINDS.includes(match[1] as AudiobookServerKind)) return null;
  return { kind: match[1] as AudiobookServerKind, serverId: match[2], itemId: match[3] };
}

export function isServerBookId(bookId: string): boolean {
  return parseServerBookId(bookId) !== null;
}

type CoverAuth = (bookId: string, url: string) => string;
const coverAuth = new Map<AudiobookServerKind, CoverAuth>();

/**
 * Servers whose images need the sign-in (Plex) register how to add it. Covers kept in
 * the recent-books cache are stored without it, so no token sits in plain storage.
 */
export function setServerCoverAuth(kind: AudiobookServerKind, auth: CoverAuth): void {
  coverAuth.set(kind, auth);
}

export function authorizeServerCover(bookId: string, url: string | undefined): string | undefined {
  if (!url) return url;
  const parsed = parseServerBookId(bookId);
  const auth = parsed ? coverAuth.get(parsed.kind) : undefined;
  return auth ? auth(bookId, url) : url;
}

/** A cover link without any sign-in it carries, for storing. */
export function strippedServerCover(url: string | undefined): string | undefined {
  if (!url || !/[?&]X-Plex-Token=/i.test(url)) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("X-Plex-Token");
    return parsed.toString();
  } catch {
    return undefined;
  }
}
