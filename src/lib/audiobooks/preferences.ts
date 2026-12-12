import { setItemWithRecovery } from "@/lib/storage-recovery";

const SHOW_RECORDING_KEY = "harbor.audiobooks.showRecording.v1";
const listeners = new Set<() => void>();

/** Whether LibriVox projects still being recorded show in Newest and in search. Off by default. */
export function showRecordingBooks(): boolean {
  try {
    return localStorage.getItem(SHOW_RECORDING_KEY) === "1";
  } catch {
    return false;
  }
}

export function setShowRecordingBooks(show: boolean): boolean {
  const saved = setItemWithRecovery(SHOW_RECORDING_KEY, show ? "1" : "0");
  if (saved) for (const listener of listeners) listener();
  return saved;
}

export function subscribeAudiobookPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
