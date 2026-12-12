import { audiobookshelfProvider } from "./audiobookshelf";
import { jellyfinProvider } from "./jellyfin";
import { plexProvider } from "./plex";
import type { AudiobookServerKind, AudiobookServerProvider } from "./servers";

const PROVIDERS: Record<AudiobookServerKind, AudiobookServerProvider> = {
  audiobookshelf: audiobookshelfProvider,
  jellyfin: jellyfinProvider,
  plex: plexProvider,
};

export function audiobookServerProvider(kind: AudiobookServerKind): AudiobookServerProvider {
  return PROVIDERS[kind];
}
