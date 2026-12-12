import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** One event from the engine, in the music engine's `music://event` shape. */
export type BookEngineEvent = {
  event: string;
  name?: string;
  data?: unknown;
  reason?: string;
  trackId?: string;
  connectorId?: string | null;
};

/**
 * What book mode plays through. The desktop build plays on the native music engine; the
 * Android TV build has no music engine, so it installs a web audio one (`web-engine.ts`)
 * that answers the same commands and sends the same events.
 */
export type BookEngine = {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  listen: (handler: (event: BookEngineEvent) => void) => Promise<void>;
  /** Voice boost and skip silence need the native engine's audio filters. */
  filters: boolean;
};

const nativeEngine: BookEngine = {
  invoke: (command, args) => invoke(command, args),
  listen: (handler) =>
    listen<BookEngineEvent>("music://event", ({ payload }) => handler(payload)).then(() => {}),
  filters: true,
};

let current: BookEngine = nativeEngine;

export function bookEngine(): BookEngine {
  return current;
}

/** Set once at boot, before the first book plays. */
export function setBookEngine(next: BookEngine): void {
  current = next;
}
