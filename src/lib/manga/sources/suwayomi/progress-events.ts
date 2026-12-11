const listeners = new Set<() => void>();

/** Fired after a chapter's read progress reached a Suwayomi server. */
export function notifySuwayomiProgressPushed(): void {
  for (const listener of listeners) listener();
}

export function subscribeSuwayomiProgressPushed(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
