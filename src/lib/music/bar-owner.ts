/**
 * Music and audiobooks share one engine and one player bar, so exactly one of them owns
 * the bar, the media keys and the OS media session at a time. The last one started wins.
 *
 * Book mode registers its transport here rather than music importing it, which keeps
 * the music player free of any audiobook dependency.
 */
export type PlayerBarOwner = "music" | "book";

export type BookTransport = {
  /** A media key or taskbar button action: playpause, play, pause, stop, next, previous, back, forward. */
  key: (action: string) => void;
  /** Publish the book to the OS media session (SMTC, MPRIS, Now Playing). */
  publish: () => void;
};

let owner: PlayerBarOwner = "music";
let transport: BookTransport | null = null;
const listeners = new Set<(owner: PlayerBarOwner) => void>();

export function getPlayerBarOwner(): PlayerBarOwner {
  return owner;
}

export function setPlayerBarOwner(next: PlayerBarOwner): void {
  if (owner === next) return;
  owner = next;
  for (const listener of listeners) listener(next);
}

export function subscribePlayerBarOwner(listener: (owner: PlayerBarOwner) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function registerBookTransport(next: BookTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The book's transport while a book owns the bar, otherwise null. */
export function activeBookTransport(): BookTransport | null {
  return owner === "book" ? transport : null;
}
