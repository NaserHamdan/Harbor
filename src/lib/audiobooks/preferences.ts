import { setItemWithRecovery } from "@/lib/storage-recovery";

/** Listening switches kept on this device. Every one is off until the listener turns it on. */
export type AudiobookSwitch =
  | "showRecording"
  | "smartRewind"
  | "voiceBoost"
  | "skipSilence"
  | "listenTogether"
  | "recap";

const KEYS: Record<AudiobookSwitch, string> = {
  showRecording: "harbor.audiobooks.showRecording.v1",
  smartRewind: "harbor.audiobooks.smartRewind.v1",
  voiceBoost: "harbor.audiobooks.voiceBoost.v1",
  skipSilence: "harbor.audiobooks.skipSilence.v1",
  // Previews: each shows its UI only once switched on.
  listenTogether: "harbor.audiobooks.listenTogether.v1",
  recap: "harbor.audiobooks.recap.v1",
};
const listeners = new Set<() => void>();

export function audiobookSwitch(name: AudiobookSwitch): boolean {
  try {
    return localStorage.getItem(KEYS[name]) === "1";
  } catch {
    return false;
  }
}

export function setAudiobookSwitch(name: AudiobookSwitch, on: boolean): boolean {
  const saved = setItemWithRecovery(KEYS[name], on ? "1" : "0");
  if (saved) for (const listener of listeners) listener();
  return saved;
}

/** Whether LibriVox projects still being recorded show in Newest and in search. */
export function showRecordingBooks(): boolean {
  return audiobookSwitch("showRecording");
}

export function setShowRecordingBooks(show: boolean): boolean {
  return setAudiobookSwitch("showRecording", show);
}

export function subscribeAudiobookPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Smart rewind: after a pause, replay a few seconds so the listener catches the thread
 * again. The longer the break, the further back, up to 30 s.
 */
export function smartRewindSeconds(pausedMs: number): number {
  if (!Number.isFinite(pausedMs) || pausedMs < 30_000) return 0;
  if (pausedMs < 5 * 60_000) return 5;
  if (pausedMs < 60 * 60_000) return 15;
  return 30;
}
