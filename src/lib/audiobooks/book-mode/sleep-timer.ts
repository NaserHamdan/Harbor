/** Sleep timer choices: a number of minutes, or the end of the playing chapter. */
export const SLEEP_TIMER_MINUTES = [15, 30, 45, 60] as const;

/** The last stretch before the timer stops playback fades the volume out. */
export const SLEEP_FADE_SECONDS = 10;

export type SleepTimerChoice = number | "chapter";

export type SleepTimer = { kind: "minutes"; minutes: number; endsAt: number } | { kind: "chapter" };

export function startSleepTimer(choice: SleepTimerChoice, now: number): SleepTimer | null {
  if (choice === "chapter") return { kind: "chapter" };
  if (!Number.isFinite(choice) || choice <= 0 || choice > 24 * 60) return null;
  return { kind: "minutes", minutes: choice, endsAt: now + choice * 60_000 };
}

/**
 * Real seconds until the timer stops playback, or null when it cannot tell yet. The
 * chapter end is measured in media time, so it is divided by the playback speed.
 */
export function sleepRemainingSeconds(
  timer: SleepTimer,
  now: number,
  chapter: { position: number; duration: number; speed: number },
): number | null {
  if (timer.kind === "minutes") return Math.max(0, (timer.endsAt - now) / 1000);
  const { position, duration, speed } = chapter;
  if (!(duration > 0) || !Number.isFinite(position)) return null;
  return Math.max(0, (duration - position) / (speed > 0 ? speed : 1));
}

/** Volume multiplier for the fade: 1 until the last ten seconds, then down to 0. */
export function sleepFadeLevel(remainingSeconds: number | null): number {
  if (remainingSeconds == null || remainingSeconds >= SLEEP_FADE_SECONDS) return 1;
  return Math.max(0, remainingSeconds / SLEEP_FADE_SECONDS);
}
