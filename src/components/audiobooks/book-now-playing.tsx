import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, Moon, RotateCcw, RotateCw } from "lucide-react";
import { MusicGlyph } from "@/components/icons/music-glyph";
import { pushBackHandler } from "@/lib/back-intercept";
import { useT } from "@/lib/i18n";
import { bookmarkTarget, type Bookmark } from "@/lib/audiobooks/bookmarks";
import {
  nextBookChapter,
  playBookAt,
  previousBookChapter,
  refreshBookFilters,
  seekBook,
  setBookSleepTimer,
  setBookSpeed,
  skipBook,
  SKIP_BACK_SECONDS,
  SKIP_FORWARD_SECONDS,
  toggleBook,
  type BookModeState,
} from "@/lib/audiobooks/book-mode/player";
import { SLEEP_TIMER_MINUTES } from "@/lib/audiobooks/book-mode/sleep-timer";
import {
  audiobookSwitch,
  setAudiobookSwitch,
  subscribeAudiobookPreferences,
  type AudiobookSwitch,
} from "@/lib/audiobooks/preferences";
import { AudiobookCover, clockLabel } from "@/views/audiobooks/shared";
import {
  BOOK_SPEEDS,
  speedLabel,
  useBookDisplay,
  useScrub,
  useSleepRemaining,
} from "./book-display";
import { BookmarkList, bookmarkHere } from "./bookmark-list";

type Tab = "chapters" | "bookmarks";

const ROUND_BUTTON =
  "grid size-12 shrink-0 place-items-center rounded-full text-ink-muted transition-colors duration-200 ease-out hover:bg-elevated/70 hover:text-ink disabled:opacity-40";
const CHIP =
  "h-9 rounded-full border px-3.5 text-[12.5px] font-medium tabular-nums transition-colors duration-200 ease-out";

function chipClass(on: boolean): string {
  return `${CHIP} ${on ? "border-ink bg-ink text-canvas" : "border-edge-soft bg-elevated/40 text-ink hover:bg-elevated/70"}`;
}

/**
 * The loaded book over the whole window, opened from the dock cover. It belongs to the
 * dock rather than the view stack, so it closes with Back or Escape and goes away whenever
 * the dock does (a video starts, the book closes).
 */
export function BookNowPlaying({
  state,
  onClose,
  onOpenBook,
}: {
  state: BookModeState;
  onClose: () => void;
  onOpenBook: () => void;
}) {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const [tab, setTab] = useState<Tab>("chapters");
  const [scrub, setScrub] = useScrub(state);
  const view = useBookDisplay(state, scrub);
  const sleepLeft = useSleepRemaining(state);
  const book = state.book;

  useEffect(() => {
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // The pages underneath stop taking input; the window chrome stays usable.
    const covered = [...document.querySelectorAll<HTMLElement>("main, [data-book-dock]")].filter(
      (node) => !dialogRef.current?.contains(node),
    );
    const wasInert = covered.map((node) => node.inert);
    covered.forEach((node) => {
      node.inert = true;
    });
    const frame = requestAnimationFrame(() => closeRef.current?.focus({ preventScroll: true }));
    // Back and Escape both reach this through the shell's back handling.
    const removeBack = pushBackHandler(() => {
      onClose();
      return true;
    });
    return () => {
      cancelAnimationFrame(frame);
      removeBack();
      covered.forEach((node, index) => {
        node.inert = wasInert[index];
      });
      if (origin?.isConnected) origin.focus({ preventScroll: true });
    };
  }, [onClose]);

  if (!book) return null;

  const jump = (bookmark: Bookmark) => {
    const target = bookmarkTarget(view.chapters, bookmark);
    if (target) playBookAt(target.chapterIndex, target.offset);
  };

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={t("audiobooks.nowPlaying")}
      data-book-now-playing
      className="fixed inset-0 z-[240] flex flex-col overflow-y-auto bg-canvas text-ink animate-scrim-in"
    >
      <header data-tauri-drag-region className="flex items-center gap-3 px-6 pb-2 pt-12">
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label={t("audiobooks.closeNowPlaying")}
          title={t("audiobooks.closeNowPlaying")}
          className="grid size-10 place-items-center rounded-full text-ink-muted transition-colors hover:bg-elevated/70 hover:text-ink"
        >
          <ChevronDown size={22} aria-hidden="true" />
        </button>
        <span className="text-[13px] font-medium text-ink-subtle">
          {t("audiobooks.nowPlaying")}
        </span>
      </header>

      <div className="mx-auto grid w-full max-w-[1200px] flex-1 gap-10 px-8 pb-10 pt-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col items-center gap-6">
          <button
            type="button"
            onClick={onOpenBook}
            title={t("audiobooks.openBook")}
            className="w-full max-w-[min(380px,38vh)] rounded-2xl"
          >
            <AudiobookCover book={book} className="w-full rounded-2xl shadow-2xl" />
          </button>

          <div className="flex w-full max-w-[520px] flex-col items-center gap-1 text-center">
            <h2 className="line-clamp-2 text-[24px] font-semibold leading-tight tracking-tight">
              {book.title}
            </h2>
            {book.authors.length > 0 && (
              <p className="truncate text-[14px] text-ink-muted">{book.authors.join(", ")}</p>
            )}
            <p className="mt-1 line-clamp-2 text-[14px] text-ink">{view.chapterTitle}</p>
          </div>

          <div className="flex w-full max-w-[520px] flex-col gap-1.5">
            <input
              type="range"
              min={0}
              max={view.duration}
              step={1}
              value={view.position}
              disabled={view.loading}
              aria-label={t("audiobooks.position")}
              aria-valuetext={`${clockLabel(view.position)} / ${clockLabel(view.duration)}`}
              onChange={(event) => setScrub(Number(event.currentTarget.value))}
              onPointerUp={(event) => seekBook(Number(event.currentTarget.value))}
              onKeyUp={(event) => seekBook(Number(event.currentTarget.value))}
              style={{ backgroundSize: `${view.percent} 100%` }}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-elevated bg-gradient-to-r from-ink to-ink bg-no-repeat accent-[var(--color-ink)] disabled:cursor-default"
            />
            <div className="flex justify-between text-[12px] tabular-nums text-ink-subtle">
              <span>{clockLabel(view.position)}</span>
              <span>-{clockLabel(view.duration - view.position)}</span>
            </div>
          </div>

          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => previousBookChapter()}
              aria-label={t("audiobooks.previousChapter")}
              title={t("audiobooks.previousChapter")}
              className={ROUND_BUTTON}
            >
              <MusicGlyph name="previous" size={20} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => skipBook(-SKIP_BACK_SECONDS)}
              aria-label={t("audiobooks.skipBack", { seconds: SKIP_BACK_SECONDS })}
              title={t("audiobooks.skipBack", { seconds: SKIP_BACK_SECONDS })}
              className={ROUND_BUTTON}
            >
              <RotateCcw size={22} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={toggleBook}
              disabled={view.loading}
              aria-label={view.playing ? t("audiobooks.pause") : t("audiobooks.play")}
              className="grid size-16 shrink-0 place-items-center rounded-full bg-ink text-canvas transition-opacity duration-200 ease-out disabled:opacity-55"
            >
              <MusicGlyph
                name={view.loading ? "loading" : view.playing ? "pause" : "play"}
                size={26}
                className={view.loading ? "animate-spin" : undefined}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={() => skipBook(SKIP_FORWARD_SECONDS)}
              aria-label={t("audiobooks.skipForward", { seconds: SKIP_FORWARD_SECONDS })}
              title={t("audiobooks.skipForward", { seconds: SKIP_FORWARD_SECONDS })}
              className={ROUND_BUTTON}
            >
              <RotateCw size={22} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => nextBookChapter()}
              disabled={!view.hasNext}
              aria-label={t("audiobooks.nextChapter")}
              title={t("audiobooks.nextChapter")}
              className={ROUND_BUTTON}
            >
              <MusicGlyph name="next" size={20} aria-hidden="true" />
            </button>
          </div>

          <div className="flex w-full max-w-[560px] flex-col gap-4">
            <ChipRow label={t("audiobooks.speed")}>
              {BOOK_SPEEDS.map((speed) => {
                const on = Math.abs(state.speed - speed) < 0.001;
                return (
                  <button
                    key={speed}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setBookSpeed(speed)}
                    className={chipClass(on)}
                  >
                    {speedLabel(speed)}
                  </button>
                );
              })}
            </ChipRow>
            <ChipRow
              label={t("audiobooks.sleep")}
              extra={
                sleepLeft !== null ? (
                  <span className="flex items-center gap-1 tabular-nums">
                    <Moon size={13} aria-hidden="true" />
                    {clockLabel(sleepLeft)}
                  </span>
                ) : null
              }
            >
              <button
                type="button"
                aria-pressed={!state.sleep}
                onClick={() => setBookSleepTimer(null)}
                className={chipClass(!state.sleep)}
              >
                {t("audiobooks.sleepOff")}
              </button>
              {SLEEP_TIMER_MINUTES.map((minutes) => {
                const on = state.sleep?.kind === "minutes" && state.sleep.minutes === minutes;
                return (
                  <button
                    key={minutes}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setBookSleepTimer(minutes)}
                    className={chipClass(on)}
                  >
                    {t("audiobooks.minutes", { minutes })}
                  </button>
                );
              })}
              <button
                type="button"
                aria-pressed={state.sleep?.kind === "chapter"}
                onClick={() => setBookSleepTimer("chapter")}
                className={chipClass(state.sleep?.kind === "chapter")}
              >
                {t("audiobooks.sleepEndOfChapter")}
              </button>
            </ChipRow>
            <ChipRow label={t("audiobooks.listening")}>
              <SwitchChip name="smartRewind" label={t("audiobooks.smartRewind")} />
              <SwitchChip name="voiceBoost" label={t("audiobooks.voiceBoost")} />
              <SwitchChip name="skipSilence" label={t("audiobooks.skipSilence")} />
            </ChipRow>
          </div>
        </section>

        <section className="flex min-h-[320px] min-w-0 flex-col gap-3 lg:max-h-[calc(100vh-9rem)]">
          <div role="tablist" className="flex gap-2">
            {(["chapters", "bookmarks"] as const).map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                onClick={() => setTab(name)}
                className={chipClass(tab === name)}
              >
                {t(name === "chapters" ? "audiobooks.chapters" : "audiobooks.bookmarks")}
              </button>
            ))}
          </div>
          <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto">
            {tab === "chapters" ? (
              <ol className="flex flex-col">
                {view.rows.map((row, index) => (
                  <li key={row.key}>
                    <button
                      type="button"
                      aria-current={index === view.currentRow ? "true" : undefined}
                      onClick={() => playBookAt(row.fileIndex, row.start)}
                      className={`grid w-full grid-cols-[2rem_1fr_auto] items-center gap-3 rounded-xl px-3 py-2.5 text-start transition-colors hover:bg-elevated/60 ${index === view.currentRow ? "bg-elevated/40" : ""}`}
                    >
                      <span className="text-[13px] tabular-nums text-ink-subtle">{index + 1}</span>
                      <span className="truncate text-[14px] text-ink">
                        {row.title || t("audiobooks.chapterNumber", { number: index + 1 })}
                      </span>
                      <span className="text-[12.5px] tabular-nums text-ink-subtle">
                        {row.durationSec ? clockLabel(row.durationSec) : ""}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <BookmarkList
                bookId={book.id}
                rows={view.rows}
                onJump={jump}
                onAdd={() => bookmarkHere(state)}
              />
            )}
          </div>
        </section>
      </div>
    </div>,
    document.body,
  );
}

function ChipRow({
  label,
  extra,
  children,
}: {
  label: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <span className="flex items-center justify-between text-[12px] font-medium text-ink-subtle">
        {label}
        {extra}
      </span>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

/** A listening switch kept on this device; voice boost and skip silence apply at once. */
function SwitchChip({ name, label }: { name: AudiobookSwitch; label: string }) {
  const on = useSyncExternalStore(subscribeAudiobookPreferences, () => audiobookSwitch(name));
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => {
        setAudiobookSwitch(name, !on);
        if (name !== "smartRewind") refreshBookFilters();
      }}
      className={chipClass(on)}
    >
      {label}
    </button>
  );
}
