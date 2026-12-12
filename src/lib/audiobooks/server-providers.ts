import { audiobookshelfProvider } from "./audiobookshelf";
import type { AudiobookServerKind, AudiobookServerProvider } from "./servers";

const PROVIDERS: Record<AudiobookServerKind, AudiobookServerProvider> = {
  audiobookshelf: audiobookshelfProvider,
};

export function audiobookServerProvider(kind: AudiobookServerKind): AudiobookServerProvider {
  return PROVIDERS[kind];
}
