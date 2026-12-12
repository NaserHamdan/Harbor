import { setItemWithRecovery } from "@/lib/storage-recovery";
import { LIBRIVOX_BASE, LIBRIVOX_ID, LIBRIVOX_NAME } from "./librivox";
import type { AudiobookSource, AudiobookSourceKind } from "./types";

const KEY = "harbor.audiobooks.sources.v1";
const KINDS: readonly AudiobookSourceKind[] = ["librivox"];
const listeners = new Set<() => void>();

const LIBRIVOX_SOURCE: AudiobookSource = {
  id: LIBRIVOX_ID,
  name: LIBRIVOX_NAME,
  kind: "librivox",
  location: LIBRIVOX_BASE,
};

// LibriVox needs no account, so it is on until the user removes it; a saved
// list, even an empty one, always wins over that default.
function read(): AudiobookSource[] {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === null) return [LIBRIVOX_SOURCE];
    const value = JSON.parse(stored) as unknown;
    return Array.isArray(value)
      ? value.filter(
          (source): source is AudiobookSource =>
            !!source &&
            typeof source === "object" &&
            typeof source.id === "string" &&
            typeof source.name === "string" &&
            typeof source.location === "string" &&
            KINDS.includes(source.kind),
        )
      : [];
  } catch {
    return [];
  }
}

function write(sources: AudiobookSource[]): boolean {
  const saved = setItemWithRecovery(KEY, JSON.stringify(sources));
  if (saved) for (const listener of listeners) listener();
  return saved;
}

export function listAudiobookSources(): AudiobookSource[] {
  return read();
}

export function subscribeAudiobookSources(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function hasAudiobookLibriVox(): boolean {
  return read().some((source) => source.kind === "librivox");
}

export function addAudiobookLibriVox(): boolean {
  const sources = read();
  if (sources.some((source) => source.id === LIBRIVOX_ID)) return true;
  return write([...sources, LIBRIVOX_SOURCE]);
}

export function removeAudiobookSource(id: string): void {
  write(read().filter((source) => source.id !== id));
}
