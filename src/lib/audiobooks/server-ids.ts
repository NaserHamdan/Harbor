// Kept free of imports so the book loader can tell server books apart cheaply.
export type AudiobookServerKind = "audiobookshelf";

export const SERVER_KINDS: readonly AudiobookServerKind[] = ["audiobookshelf"];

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
