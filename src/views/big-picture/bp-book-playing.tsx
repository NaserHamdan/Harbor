import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { BookmarkPlus, Check, Moon, RotateCcw, RotateCw, X } from "lucide-react";
import { MusicGlyph } from "@/components/icons/music-glyph";
import { bookmarkHere } from "@/components/audiobooks/bookmark-list";
import {
  BOOK_SPEEDS,
  speedLabel,
  useBookDisplay,
  useSleepRemaining,
} from "@/components/audiobooks/book-display";
import { popBigPicture, pushBigPicture } from "@/lib/big-picture";
import { bookEngine } from "@/lib/audiobooks/book-mode/engine";
import {
  closeBook,
  nextBookChapter,
  playBookAt,
  previousBookChapter,
  refreshBookFilters,
  setBookSleepTimer,
  setBookSpeed,
  skipBook,
  SKIP_BACK_SECONDS,
  SKIP_FORWARD_SECONDS,
  toggleBook,
  useBookMode,
} from "@/lib/audiobooks/book-mode/player";
import { SLEEP_TIMER_MINUTES } from "@/lib/audiobooks/book-mode/sleep-timer";
import {
  audiobookSwitch,
  setAudiobookSwitch,
  subscribeAudiobookPreferences,
  type AudiobookSwitch,
} from "@/lib/audiobooks/preferences";
import { clockLabel } from "@/views/audiobooks/shared";
import { BpChip, BpChipRow } from "./bp-library-chips";
import { BpEmptyState } from "./bp-empty";
import { BpGridScroller } from "./bp-grid";
import { useBpT } from "./bp-i18n";
import { BP_BOOK_ACTION, BpBookCover, BpListRow, BpRoundButton } from "./bp-book-parts";

const SAVED_FOR_MS = 2200;

const HEADING =
  "text-[length:var(--bp-detail-heading)] font-bold uppercase tracking-[0.12em] text-ink-subtle";

/**
 * The loaded book across the whole screen, made for a remote: every control is a focus
 * stop in a row, and the remote's own media keys keep working underneath (bp-book-keys).
 */
export function BpBookPlaying() {
  const t = useBpT();
  const mode = useBookMode();
  const view = useBookDisplay(mode, null);
  const sleepLeft = useSleepRemaining(mode);
  const [saved, setSaved] = useState(0);
  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(0), SAVED_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [saved]);
  const book = mode.book;

  if (!book) {
    return (
      <div className="flex h-full flex-col bg-[var(--bp-void)] pt-[var(--bp-page-top)]">
        <BpEmptyState
          message={t("audiobooks.nothingPlaying")}
          action={t("audiobooks.title")}
          onAction={() => popBigPicture()}
        />
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-[var(--bp-void)] pt-[var(--bp-page-top)]">
      <BpGridScroller>
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-[clamp(24px,3vw,64px)] px-[var(--bp-gutter)]">
          <section className="flex min-w-0 flex-col items-center gap-[clamp(10px,1.6vh,24px)]">
            <BpBookCover book={book} className="w-[clamp(160px,34vh,420px)] shadow-2xl" />
            <div className="flex w-full flex-col items-center gap-[clamp(2px,0.4vh,6px)] text-center">
              <h1 className="font-display line-clamp-2 text-[clamp(20px,3.2vh,40px)] font-semibold leading-tight text-ink">
                {book.title}
              </h1>
              {book.authors.length > 0 && (
                <p className="truncate text-[clamp(13px,1.85vh,22px)] text-ink-muted">
                  {book.authors.join(", ")}
                </p>
              )}
              <p className="line-clamp-1 text-[clamp(13px,1.85vh,22px)] text-ink">
                {view.chapterTitle}
              </p>
            </div>
            <div className="flex w-full max-w-[640px] flex-col gap-[6px]">
              <span
                role="progressbar"
                aria-label={t("audiobooks.position")}
                aria-valuemin={0}
                aria-valuemax={Math.round(view.duration)}
                aria-valuenow={Math.round(view.position)}
                className="block h-[6px] w-full overflow-hidden rounded-full bg-[var(--bp-edge)]"
              >
                <span
                  className="block h-full rounded-full bg-ink"
                  style={{ width: view.percent }}
                />
              </span>
              <div className="flex justify-between text-[clamp(11.5px,1.6vh,18px)] tabular-nums text-ink-subtle">
                <span>{clockLabel(view.position)}</span>
                <span>-{clockLabel(view.duration - view.position)}</span>
              </div>
            </div>
            <div
              data-bp-row
              className="flex items-center justify-center gap-[clamp(10px,1.1vw,22px)]"
            >
              <BpRoundButton label={t("audiobooks.previousChapter")} onPress={previousBookChapter}>
                <MusicGlyph name="previous" size={24} aria-hidden="true" />
              </BpRoundButton>
              <BpRoundButton
                label={t("audiobooks.skipBack", { seconds: SKIP_BACK_SECONDS })}
                onPress={() => skipBook(-SKIP_BACK_SECONDS)}
              >
                <RotateCcw size={26} aria-hidden />
              </BpRoundButton>
              <BpRoundButton
                big
                autofocus
                label={view.playing ? t("audiobooks.pause") : t("audiobooks.play")}
                disabled={view.loading}
                onPress={toggleBook}
              >
                <MusicGlyph
                  name={view.loading ? "loading" : view.playing ? "pause" : "play"}
                  size={34}
                  className={view.loading ? "animate-spin motion-reduce:animate-none" : undefined}
                  aria-hidden="true"
                />
              </BpRoundButton>
              <BpRoundButton
                label={t("audiobooks.skipForward", { seconds: SKIP_FORWARD_SECONDS })}
                onPress={() => skipBook(SKIP_FORWARD_SECONDS)}
              >
                <RotateCw size={26} aria-hidden />
              </BpRoundButton>
              <BpRoundButton
                label={t("audiobooks.nextChapter")}
                disabled={!view.hasNext}
                onPress={nextBookChapter}
              >
                <MusicGlyph name="next" size={24} aria-hidden="true" />
              </BpRoundButton>
            </div>
            <div
              data-bp-row
              className="flex flex-wrap items-center justify-center gap-[clamp(8px,0.8vw,16px)]"
            >
              <button
                type="button"
                data-bp-focusable
                onClick={() => {
                  if (bookmarkHere(mode)) setSaved(Date.now());
                }}
                className={BP_BOOK_ACTION}
              >
                {saved ? <Check size={20} aria-hidden /> : <BookmarkPlus size={20} aria-hidden />}
                {saved ? t("audiobooks.bookmarkSaved") : t("audiobooks.addBookmark")}
              </button>
              <button
                type="button"
                data-bp-focusable
                onClick={() => pushBigPicture({ kind: "audiobook", bookId: book.id })}
                className={BP_BOOK_ACTION}
              >
                {t("audiobooks.openBook")}
              </button>
              <button
                type="button"
                data-bp-focusable
                onClick={() => {
                  void closeBook();
                  popBigPicture();
                }}
                className={BP_BOOK_ACTION}
              >
                <X size={20} aria-hidden />
                {t("audiobooks.close")}
              </button>
            </div>
            {mode.phase === "error" && mode.error && (
              <p role="alert" className="text-[clamp(12.5px,1.75vh,20px)] text-danger">
                {mode.error}
              </p>
            )}
          </section>

          <section className="flex min-w-0 flex-col gap-[clamp(12px,1.8vh,26px)]">
            <Choices label={t("audiobooks.speed")}>
              {BOOK_SPEEDS.map((speed) => (
                <BpChip
                  key={speed}
                  label={speedLabel(speed)}
                  selected={Math.abs(mode.speed - speed) < 0.001}
                  restoreKey={`book-speed:${speed}`}
                  onSelect={() => setBookSpeed(speed)}
                />
              ))}
            </Choices>
            <Choices
              label={t("audiobooks.sleep")}
              extra={
                sleepLeft !== null ? (
                  <span className="flex items-center gap-1 tabular-nums">
                    <Moon size={15} aria-hidden />
                    {clockLabel(sleepLeft)}
                  </span>
                ) : null
              }
            >
              <BpChip
                label={t("audiobooks.sleepOff")}
                selected={!mode.sleep}
                restoreKey="book-sleep:off"
                onSelect={() => setBookSleepTimer(null)}
              />
              {SLEEP_TIMER_MINUTES.map((minutes) => (
                <BpChip
                  key={minutes}
                  label={t("audiobooks.minutes", { minutes })}
                  selected={mode.sleep?.kind === "minutes" && mode.sleep.minutes === minutes}
                  restoreKey={`book-sleep:${minutes}`}
                  onSelect={() => setBookSleepTimer(minutes)}
                />
              ))}
              <BpChip
                label={t("audiobooks.sleepEndOfChapter")}
                selected={mode.sleep?.kind === "chapter"}
                restoreKey="book-sleep:chapter"
                onSelect={() => setBookSleepTimer("chapter")}
              />
            </Choices>
            <Choices label={t("audiobooks.listening")}>
              <SwitchChip name="smartRewind" label={t("audiobooks.smartRewind")} />
              {bookEngine().filters && (
                <>
                  <SwitchChip name="voiceBoost" label={t("audiobooks.voiceBoost")} />
                  <SwitchChip name="skipSilence" label={t("audiobooks.skipSilence")} />
                </>
              )}
            </Choices>
            <div className="flex flex-col gap-[clamp(6px,0.9vh,12px)] pb-[4vh]">
              <h2 className={HEADING}>{t("audiobooks.chapters")}</h2>
              <ol data-bp-grid className="flex flex-col gap-[4px]">
                {view.rows.map((row, index) => (
                  <li key={row.key}>
                    <BpListRow
                      current={index === view.currentRow}
                      restoreKey={`playing-chapter:${row.key}`}
                      onPress={() => playBookAt(row.fileIndex, row.start)}
                    >
                      <span className="tabular-nums opacity-70">{index + 1}</span>
                      <span className="truncate">
                        {row.title || t("audiobooks.chapterNumber", { number: index + 1 })}
                      </span>
                      <span className="tabular-nums opacity-70">
                        {row.durationSec ? clockLabel(row.durationSec) : ""}
                      </span>
                    </BpListRow>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        </div>
      </BpGridScroller>
    </div>
  );
}

function Choices({
  label,
  extra,
  children,
}: {
  label: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-[clamp(4px,0.6vh,10px)]">
      <span className={`flex items-center justify-between ${HEADING}`}>
        {label}
        {extra}
      </span>
      <BpChipRow flush>{children}</BpChipRow>
    </div>
  );
}

/** A listening switch kept on this device; voice boost and skip silence apply at once. */
function SwitchChip({ name, label }: { name: AudiobookSwitch; label: string }) {
  const on = useSyncExternalStore(subscribeAudiobookPreferences, () => audiobookSwitch(name));
  return (
    <BpChip
      label={label}
      selected={on}
      restoreKey={`book-switch:${name}`}
      onSelect={() => {
        setAudiobookSwitch(name, !on);
        if (name !== "smartRewind") refreshBookFilters();
      }}
    />
  );
}
