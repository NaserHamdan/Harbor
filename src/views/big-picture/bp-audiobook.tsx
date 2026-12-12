import { useState } from "react";
import {
  Bookmark as BookmarkIcon,
  Check,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Volume2,
} from "lucide-react";
import { pushBigPicture } from "@/lib/big-picture";
import { SFX } from "@/lib/sfx";
import { rowAt } from "@/lib/audiobooks/chapter-rows";
import { clockLabel, formatLength } from "@/views/audiobooks/shared";
import { useAudiobookDetail } from "@/views/audiobooks/use-audiobook-detail";
import { BpEmptyState } from "./bp-empty";
import { BpGridScroller } from "./bp-grid";
import { useBpT } from "./bp-i18n";
import { BP_BOOK_ACTION, BpBookCover, BpListRow } from "./bp-book-parts";

const DESCRIPTION_PREVIEW = 360;

const HEADING =
  "text-[length:var(--bp-detail-heading)] font-bold uppercase tracking-[0.12em] text-ink-subtle";

export function BpAudiobook({ bookId }: { bookId: string }) {
  const t = useBpT();
  const [expanded, setExpanded] = useState(false);
  const detail = useAudiobookDetail(bookId);
  const { book, header, rows, mode, progress, loaded, playing, currentRow, started, left } = detail;

  if (detail.load.status === "missing" || detail.load.status === "error") {
    return (
      <div className="flex h-full flex-col bg-[var(--bp-void)] pt-[var(--bp-page-top)]">
        <BpEmptyState
          message={t(
            detail.load.status === "missing" ? "audiobooks.notFound" : "audiobooks.loadError",
          )}
          action={detail.load.status === "error" ? t("audiobooks.retry") : undefined}
          onAction={detail.retry}
        />
      </div>
    );
  }

  const description = book?.description ?? "";
  const long = description.length > DESCRIPTION_PREVIEW;
  const narrators = book?.narrators ?? [];
  const meta = [
    header?.durationSec ? formatLength(t, header.durationSec) : null,
    rows.length || header?.chapterCount
      ? t("audiobooks.chapterCount", { count: rows.length || header?.chapterCount || 0 })
      : null,
    book?.language,
  ]
    .filter(Boolean)
    .join(" · ");
  const ready = !!book && detail.chapters.length > 0;

  return (
    <div className="flex h-full flex-col bg-[var(--bp-void)] pt-[var(--bp-page-top)]">
      <BpGridScroller>
        <div className="flex flex-col gap-[var(--bp-row-gap)] px-[var(--bp-gutter)]">
          <section className="flex items-end gap-[clamp(20px,2.4vw,48px)]">
            {header ? (
              <BpBookCover
                book={header}
                className="w-[clamp(170px,30vh,340px)] shrink-0 shadow-2xl"
              />
            ) : (
              <div className="aspect-square w-[clamp(170px,30vh,340px)] shrink-0 rounded-[var(--bp-r-xs)] bg-[var(--bp-panel)]" />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-[clamp(6px,0.9vh,14px)]">
              <h1 className="font-display line-clamp-2 text-[clamp(26px,4.4vh,54px)] font-semibold leading-[1.1] tracking-[-0.02em] text-ink">
                {header?.title ?? ""}
              </h1>
              {header && header.authors.length > 0 && (
                <p className="truncate text-[clamp(14px,2vh,24px)] text-ink">
                  {header.authors.join(", ")}
                </p>
              )}
              {narrators.length > 0 && (
                <p className="line-clamp-1 text-[clamp(12.5px,1.75vh,20px)] text-ink-muted">
                  {t("audiobooks.readBy", { names: narrators.slice(0, 6).join(", ") })}
                </p>
              )}
              {meta && <p className="text-[clamp(12.5px,1.75vh,20px)] text-ink-subtle">{meta}</p>}
              <div
                data-bp-row
                className="mt-[clamp(6px,1vh,16px)] flex flex-wrap items-center gap-[clamp(8px,0.8vw,16px)]"
              >
                <button
                  type="button"
                  data-bp-focusable
                  data-bp-autofocus="true"
                  data-bp-disabled={ready ? undefined : "true"}
                  aria-disabled={!ready || undefined}
                  data-bp-restore-key={`audiobook:${bookId}:primary`}
                  onClick={() => {
                    if (!ready) return;
                    SFX.click();
                    detail.primary();
                  }}
                  className={`${BP_BOOK_ACTION} ${ready ? "" : "opacity-55"}`}
                >
                  {!book || (loaded && mode.phase === "loading") ? (
                    <Loader2
                      size={20}
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden
                    />
                  ) : playing ? (
                    <Pause size={20} fill="currentColor" aria-hidden />
                  ) : (
                    <Play size={20} fill="currentColor" aria-hidden />
                  )}
                  <span>{t(`audiobooks.${detail.primaryAction}`)}</span>
                  {!playing && started && left !== null && left > 0 && (
                    <span className="font-normal opacity-70">
                      · {t("audiobooks.left", { time: formatLength(t, left) })}
                    </span>
                  )}
                </button>
                {loaded && (
                  <button
                    type="button"
                    data-bp-focusable
                    onClick={() => {
                      SFX.click();
                      pushBigPicture({ kind: "audiobook-playing" });
                    }}
                    className={BP_BOOK_ACTION}
                  >
                    <Volume2 size={20} aria-hidden />
                    {t("audiobooks.openNowPlaying")}
                  </button>
                )}
                {(started || loaded) && book && (
                  <button
                    type="button"
                    data-bp-focusable
                    onClick={() => {
                      SFX.click();
                      detail.start({ chapterIndex: 0, offset: 0 });
                    }}
                    className={BP_BOOK_ACTION}
                  >
                    <RotateCcw size={18} aria-hidden />
                    {t("audiobooks.startOver")}
                  </button>
                )}
                {progress?.finished && (
                  <span className="flex items-center gap-2 text-[clamp(12.5px,1.75vh,20px)] text-ink-muted">
                    <Check size={18} aria-hidden />
                    {t("audiobooks.finished")}
                  </span>
                )}
              </div>
              {detail.error && (
                <p role="alert" className="text-[clamp(12.5px,1.75vh,20px)] text-danger">
                  {detail.error}
                </p>
              )}
            </div>
          </section>

          {description && (
            <section className="flex max-w-[90ch] flex-col items-start gap-[clamp(6px,0.9vh,12px)]">
              <p className="whitespace-pre-line text-[clamp(13px,1.85vh,21px)] leading-relaxed text-ink-muted">
                {long && !expanded
                  ? `${description.slice(0, DESCRIPTION_PREVIEW).trimEnd()}…`
                  : description}
              </p>
              {long && (
                <div data-bp-row>
                  <button
                    type="button"
                    data-bp-focusable
                    data-bp-chip
                    onClick={() => {
                      SFX.click();
                      setExpanded((open) => !open);
                    }}
                    className="h-[clamp(40px,4.6vh,54px)] rounded-full border border-[var(--bp-edge)] px-[clamp(14px,1.2vw,22px)] text-[clamp(12.5px,1.78vh,20px)] font-semibold text-ink-subtle"
                  >
                    {t(expanded ? "audiobooks.showLess" : "audiobooks.showMore")}
                  </button>
                </div>
              )}
            </section>
          )}

          {book && detail.bookmarks.length > 0 && (
            <section className="flex max-w-[1100px] flex-col gap-[clamp(6px,0.9vh,12px)]">
              <h2 className={HEADING}>{t("audiobooks.bookmarks")}</h2>
              <div data-bp-grid className="flex flex-col gap-[4px]">
                {detail.bookmarks.map((bookmark) => {
                  const row = rows[rowAt(rows, bookmark.chapterIndex, bookmark.offset)];
                  return (
                    <BpListRow
                      key={bookmark.id}
                      restoreKey={`bookmark:${bookmark.id}`}
                      onPress={() => detail.jumpTo(bookmark)}
                    >
                      <BookmarkIcon size={18} className="text-ink-subtle" aria-hidden />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">
                          {row?.title ||
                            t("audiobooks.chapterNumber", { number: bookmark.chapterIndex + 1 })}
                        </span>
                        {bookmark.note && (
                          <span className="truncate text-[0.85em] font-normal opacity-70">
                            {bookmark.note}
                          </span>
                        )}
                      </span>
                      <span className="tabular-nums opacity-70">{clockLabel(bookmark.offset)}</span>
                    </BpListRow>
                  );
                })}
              </div>
            </section>
          )}

          {rows.length > 0 && (
            <section className="flex max-w-[1100px] flex-col gap-[clamp(6px,0.9vh,12px)] pb-[4vh]">
              <h2 className={HEADING}>{t("audiobooks.chapters")}</h2>
              <ol data-bp-grid className="flex flex-col gap-[4px]">
                {rows.map((row, index) => {
                  const current = index === currentRow;
                  const played = !!progress?.finished || (currentRow >= 0 && index < currentRow);
                  return (
                    <li key={row.key}>
                      <BpListRow
                        current={current}
                        restoreKey={`chapter:${row.key}`}
                        onPress={() => detail.playRow(row)}
                      >
                        <span className="grid place-items-center tabular-nums opacity-70">
                          {current && playing ? (
                            <Volume2 size={18} aria-hidden />
                          ) : played ? (
                            <Check size={18} aria-label={t("audiobooks.played")} />
                          ) : (
                            index + 1
                          )}
                        </span>
                        <span className={`truncate ${played && !current ? "opacity-60" : ""}`}>
                          {row.title || t("audiobooks.chapterNumber", { number: index + 1 })}
                        </span>
                        <span className="tabular-nums opacity-70">
                          {row.durationSec ? clockLabel(row.durationSec) : ""}
                        </span>
                      </BpListRow>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
          {detail.load.status === "loading" && (
            <Loader2
              size={26}
              className="animate-spin text-ink-subtle motion-reduce:animate-none"
            />
          )}
        </div>
      </BpGridScroller>
    </div>
  );
}
