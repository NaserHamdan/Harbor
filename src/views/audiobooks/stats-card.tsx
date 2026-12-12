import { useEffect, useMemo, useState } from "react";
import { Flame, Target } from "lucide-react";
import { useT, useUiLanguage } from "@/lib/i18n";
import { durationParts, type AudiobookSummary } from "@/lib/audiobooks/library";
import {
  GOAL_CHOICES,
  readListeningStats,
  setListeningGoal,
  subscribeListeningStats,
  summarizeListening,
  type ListeningStats,
} from "@/lib/audiobooks/stats";

type Translate = ReturnType<typeof useT>;

export function useListeningStats(): ListeningStats {
  const [stats, setStats] = useState(() => readListeningStats());
  useEffect(() => {
    const refresh = () => setStats(readListeningStats());
    refresh();
    window.addEventListener("harbor:active-profile-changed", refresh);
    const unsubscribe = subscribeListeningStats(refresh);
    return () => {
      window.removeEventListener("harbor:active-profile-changed", refresh);
      unsubscribe();
    };
  }, []);
  return stats;
}

/** Listened time as "1 h 5 min" or "12 min"; under a minute reads "0 min". */
function listenedLabel(t: Translate, seconds: number): string {
  const { hours, minutes } = durationParts(seconds);
  return hours > 0
    ? t("audiobooks.hoursMinutes", { hours, minutes })
    : t("audiobooks.minutes", { minutes });
}

function goalLabel(t: Translate, minutes: number): string {
  return minutes > 0 ? listenedLabel(t, minutes * 60) : t("audiobooks.stats.goalOff");
}

function weekdayLabel(day: string, language: string): string {
  const [year, month, date] = day.split("-").map(Number);
  try {
    return new Date(year, month - 1, date).toLocaleDateString(language, { weekday: "short" });
  } catch {
    return day;
  }
}

/** Today, the last seven days, the streak and the most listened books, with the daily goal. */
export function ListeningStatsCard({ books }: { books: AudiobookSummary[] }) {
  const t = useT();
  const language = useUiLanguage();
  const stats = useListeningStats();
  const [picking, setPicking] = useState(false);
  // Read once a render; the card refreshes whenever the stats change.
  const summary = useMemo(() => summarizeListening(stats, Date.now()), [stats]);
  const titles = useMemo(() => new Map(books.map((book) => [book.id, book.title])), [books]);
  if (summary.totalSeconds <= 0 && summary.goalMinutes === 0) return null;
  const peak = Math.max(1, ...summary.week.map((entry) => entry.seconds));
  const goalSeconds = summary.goalMinutes * 60;
  const goalShare = goalSeconds > 0 ? Math.min(1, summary.todaySeconds / goalSeconds) : 0;
  const top = summary.topBooks.filter((entry) => titles.has(entry.bookId));

  return (
    <section
      data-tv-nav-zone="audiobooks-stats"
      className="flex flex-col gap-4 rounded-2xl border border-edge-soft bg-elevated/40 px-6 py-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[20px] font-semibold tracking-tight text-ink">
          {t("audiobooks.stats.title")}
        </h2>
        <button
          type="button"
          onClick={() => setPicking((open) => !open)}
          aria-expanded={picking}
          className="flex items-center gap-2 rounded-lg border border-edge-soft bg-elevated/40 px-3 py-1.5 text-[13px] text-ink transition-colors hover:bg-elevated/70"
        >
          <Target size={15} aria-hidden="true" />
          {t("audiobooks.stats.goalValue", { goal: goalLabel(t, summary.goalMinutes) })}
        </button>
      </div>

      {picking && (
        <div
          role="radiogroup"
          aria-label={t("audiobooks.stats.goal")}
          className="flex flex-wrap gap-2"
        >
          {GOAL_CHOICES.map((minutes) => {
            const selected = minutes === summary.goalMinutes;
            return (
              <button
                key={minutes}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => {
                  setListeningGoal(minutes);
                  setPicking(false);
                }}
                className={`rounded-full border px-3 py-1 text-[13px] transition-colors ${selected ? "border-ink bg-ink text-canvas" : "border-edge-soft bg-elevated/40 text-ink hover:bg-elevated/70"}`}
              >
                {goalLabel(t, minutes)}
              </button>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-[12.5px] text-ink-subtle">{t("audiobooks.stats.today")}</span>
          <span className="text-[24px] font-semibold tabular-nums text-ink">
            {listenedLabel(t, summary.todaySeconds)}
          </span>
          {goalSeconds > 0 && (
            <>
              <div
                role="progressbar"
                aria-label={t("audiobooks.stats.goal")}
                aria-valuemin={0}
                aria-valuemax={summary.goalMinutes}
                aria-valuenow={Math.min(summary.goalMinutes, Math.floor(summary.todaySeconds / 60))}
                className="mt-1 h-1.5 w-full max-w-[220px] overflow-hidden rounded-full bg-edge-soft"
              >
                <div
                  className="h-full rounded-full bg-ink"
                  style={{ width: `${goalShare * 100}%` }}
                />
              </div>
              <span className="text-[12.5px] text-ink-muted">
                {summary.goalMet
                  ? t("audiobooks.stats.goalMet")
                  : t("audiobooks.stats.goalProgress", {
                      heard: listenedLabel(t, summary.todaySeconds),
                      goal: goalLabel(t, summary.goalMinutes),
                    })}
              </span>
            </>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[12.5px] text-ink-subtle">{t("audiobooks.stats.week")}</span>
          <span className="text-[24px] font-semibold tabular-nums text-ink">
            {listenedLabel(t, summary.weekSeconds)}
          </span>
          <ol className="mt-1 flex h-12 max-w-[220px] items-end gap-1">
            {summary.week.map((entry, index) => {
              const label = t("audiobooks.stats.dayTotal", {
                day: weekdayLabel(entry.day, language),
                time: listenedLabel(t, entry.seconds),
              });
              const height = entry.seconds > 0 ? Math.max(8, (entry.seconds / peak) * 100) : 0;
              return (
                <li
                  key={entry.day}
                  title={label}
                  aria-label={label}
                  className="flex h-full flex-1 items-end"
                >
                  <span
                    className={`block w-full rounded-t ${entry.seconds > 0 ? (index === 6 ? "bg-ink" : "bg-ink/55") : "h-0.5 bg-edge-soft"}`}
                    style={entry.seconds > 0 ? { height: `${height}%` } : undefined}
                  />
                </li>
              );
            })}
          </ol>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[12.5px] text-ink-subtle">{t("audiobooks.stats.streak")}</span>
          <span className="flex items-center gap-2 text-[24px] font-semibold tabular-nums text-ink">
            <Flame size={20} aria-hidden="true" />
            {summary.streak}
          </span>
          <span className="text-[12.5px] text-ink-muted">
            {t("audiobooks.stats.best", { count: summary.longestStreak })}
          </span>
        </div>

        {top.length > 0 && (
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[12.5px] text-ink-subtle">
              {t("audiobooks.stats.mostListened")}
            </span>
            <ol className="flex flex-col gap-1">
              {top.map((entry) => (
                <li key={entry.bookId} className="flex min-w-0 items-baseline gap-2 text-[13px]">
                  <span className="min-w-0 flex-1 truncate text-ink">
                    {titles.get(entry.bookId)}
                  </span>
                  <span className="shrink-0 tabular-nums text-ink-muted">
                    {listenedLabel(t, entry.seconds)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </section>
  );
}
