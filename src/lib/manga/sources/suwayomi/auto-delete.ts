import { useSyncExternalStore } from "react";

const KEY = "harbor.manga.suwayomi.auto-delete-read.v1";
const listeners = new Set<() => void>();

/** Delete a chapter's server download once Harbor marks it read on that server. */
export function autoDeleteReadEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAutoDeleteRead(enabled: boolean): void {
  try {
    localStorage.setItem(KEY, enabled ? "1" : "0");
  } catch {
    /* listeners still update this session */
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useAutoDeleteRead(): boolean {
  return useSyncExternalStore(subscribe, autoDeleteReadEnabled, () => false);
}
