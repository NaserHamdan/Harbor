import { activeProfileId } from "@/lib/active-profile-id";
import { findAudiobookServer, parseServerBookId, type AudiobookServer } from "./servers";
import type { Audiobook } from "./types";

/** Server books opened this session, so a push can turn a file and offset into book time. */
export const openedServerBooks = new Map<string, Audiobook>();

/** The signed-in server a book id points at, for this profile. */
export function serverFor(bookId: string, profileId = activeProfileId()): AudiobookServer | null {
  const parsed = parseServerBookId(bookId);
  if (!parsed) return null;
  const server = findAudiobookServer(parsed.serverId, profileId);
  return server && server.kind === parsed.kind ? server : null;
}
