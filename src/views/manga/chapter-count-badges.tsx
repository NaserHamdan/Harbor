import { BookOpen, Check, Trash2 } from "lucide-react";
import { setAutoDeleteRead, useAutoDeleteRead } from "@/lib/manga/sources/suwayomi/auto-delete";
import { useT } from "@/lib/i18n";
import {
  setMangaUnreadOnly,
  useMangaUnreadOnly,
  type MangaChapterCounts,
} from "@/lib/manga/chapter-counts";

/** One badge over a cover's top-end corner: "unread / total", or a check when caught up. */
export function ChapterCountBadges({ counts }: { counts?: MangaChapterCounts }) {
  const t = useT();
  if (!counts || counts.total <= 0) return null;
  const caughtUp = counts.unread <= 0;
  return (
    <span
      title={
        caughtUp
          ? t("All {n} chapters read", { n: counts.total })
          : t("{unread} unread of {total} chapters", { unread: counts.unread, total: counts.total })
      }
      className={`pointer-events-none absolute end-1.5 top-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-bold tabular-nums shadow-sm ${
        caughtUp ? "bg-emerald-500 text-white" : "bg-amber-400 text-black"
      }`}
    >
      {caughtUp ? (
        <>
          <Check size={11} strokeWidth={3.2} />
          {counts.total}
        </>
      ) : (
        `${counts.unread} / ${counts.total}`
      )}
    </span>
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

/** Global switch: delete a chapter's Suwayomi download once it is read in Harbor. */
export function AutoDeleteReadToggle() {
  const t = useT();
  const on = useAutoDeleteRead();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      title={t("Delete a chapter's server download after you finish reading it in Harbor")}
      onClick={() => setAutoDeleteRead(!on)}
      className={`inline-flex h-10 shrink-0 items-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition-colors active:scale-[0.98] ${on ? "border-accent/40 bg-accent/15 text-accent hover:bg-accent/20" : "border-edge-soft bg-elevated/40 text-ink hover:bg-elevated/70"}`}
    >
      <Trash2 size={16} strokeWidth={2} />
      {t("Auto-delete when read")}
    </button>
  );
}
