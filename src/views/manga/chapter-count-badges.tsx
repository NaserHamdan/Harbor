import { BookOpen } from "lucide-react";
import { useT } from "@/lib/i18n";
import {
  setMangaUnreadOnly,
  useMangaUnreadOnly,
  type MangaChapterCounts,
} from "@/lib/manga/chapter-counts";

/** Unread and total chapter counts over a cover's top-end corner. */
export function ChapterCountBadges({ counts }: { counts?: MangaChapterCounts }) {
  const t = useT();
  if (!counts || counts.total <= 0) return null;
  return (
    <div className="pointer-events-none absolute end-1.5 top-1.5 flex items-center gap-1">
      {counts.unread > 0 && (
        <span
          title={t("{n} unread", { n: counts.unread })}
          className="rounded-md bg-accent px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-canvas shadow-sm"
        >
          {counts.unread}
        </span>
      )}
      <span
        title={t("{n} chapters", { n: counts.total })}
        className="rounded-md border border-edge-soft/60 bg-canvas/90 px-1.5 py-0.5 text-[10.5px] font-bold tabular-nums text-ink backdrop-blur-sm"
      >
        {t("{n} ch", { n: counts.total })}
      </span>
    </div>
  );
}

/** Toggle for the shared "unread only" filter. */
export function UnreadOnlyToggle({ className = "" }: { className?: string }) {
  const t = useT();
  const on = useMangaUnreadOnly();
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => setMangaUnreadOnly(!on)}
      className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] transition-colors ${
        on
          ? "border-accent bg-accent text-canvas"
          : "border-edge-soft bg-elevated/40 text-ink-muted hover:bg-elevated/70 hover:text-ink"
      } ${className}`}
    >
      <BookOpen size={14} strokeWidth={2.2} />
      {t("Unread only")}
    </button>
  );
}
