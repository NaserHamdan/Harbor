import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Loader2, Pause, Play, RotateCcw, Volume2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useScrollMemory } from "@/lib/view";
import { chapterList } from "@/lib/audiobooks/book-mode/chapters";
import {
  playBook,
  playBookChapter,
  toggleBook,
  useBookMode,
} from "@/lib/audiobooks/book-mode/player";
import {
  bookSecondsLeft,
  loadAudiobook,
  rememberAudiobook,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import type { Audiobook } from "@/lib/audiobooks/types";
import {
  AudiobookCover,
  clockLabel,
  formatLength,
  useBookProgressMap,
  useRememberedAudiobooks,
} from "./shared";

type Load =
  | { status: "loading" }
  | { status: "ready"; book: Audiobook }
  | { status: "missing" | "error" };

const DESCRIPTION_PREVIEW = 420;

export function AudiobookPage({ bookId }: { bookId: string }) {
  const t = useT();
  const scrollRef = useRef<HTMLElement | null>(null);
  useScrollMemory(`audiobooks:${bookId}`, scrollRef);
  const remembered = useRememberedAudiobooks();
  const summary: AudiobookSummary | undefined = remembered.find((book) => book.id === bookId);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const mode = useBookMode();
  const progress = useBookProgressMap()[bookId] ?? null;

  useEffect(() => {
    let live = true;
    setLoad({ status: "loading" });
    loadAudiobook(bookId)
      .then((book) => {
        if (!live) return;
        if (!book) {
          setLoad({ status: "missing" });
          return;
        }
        rememberAudiobook(book);
        setLoad({ status: "ready", book });
      })
      .catch(() => live && setLoad({ status: "error" }));
    return () => {
      live = false;
    };
  }, [bookId, attempt]);

  const book = load.status === "ready" ? load.book : null;
  const chapters = useMemo(() => (book ? chapterList(book) : []), [book]);
  const header = book ?? summary;
  const loaded = mode.book?.id === bookId;
  const playing = loaded && (mode.phase === "playing" || mode.phase === "loading");
  // The chapter the listener is on: live while the book is loaded, otherwise the saved one.
  const currentIndex = loaded
    ? mode.chapterIndex
    : progress && !progress.finished
      ? Math.max(
          0,
          chapters.findIndex((chapter) => chapter.id === progress.chapterId) >= 0
            ? chapters.findIndex((chapter) => chapter.id === progress.chapterId)
            : Math.min(progress.chapterIndex, chapters.length - 1),
        )
      : -1;
  const started =
    !!progress && !progress.finished && (progress.offset > 0 || progress.chapterIndex > 0);
  const left = bookSecondsLeft(chapters, progress);
  const narrators = book?.narrators ?? [];

  const start = (from?: { chapterIndex: number; offset: number }) => {
    if (!book) return;
    setPlayError(null);
    rememberAudiobook(book);
    playBook(book, from).catch((error: unknown) =>
      setPlayError(error instanceof Error ? error.message : String(error)),
    );
  };

  const primary = () => {
    if (loaded && mode.phase !== "error") toggleBook();
    else start();
  };

  const primaryLabel = playing
    ? t("audiobooks.pause")
    : progress?.finished
      ? t("audiobooks.listenAgain")
      : started || loaded
        ? t("audiobooks.resume")
        : t("audiobooks.play");

  const description = book?.description ?? "";
  const longDescription = description.length > DESCRIPTION_PREVIEW;

  return (
    <main
      ref={scrollRef}
      data-audiobooks-page
      className="relative flex-1 overflow-y-auto overflow-x-hidden bg-canvas px-12 pb-20 pt-24"
    >
      <div className="flex flex-col gap-10">
        <section className="flex flex-wrap items-end gap-8">
          {header ? (
            <AudiobookCover book={header} className="w-[220px] shrink-0 shadow-xl" />
          ) : (
            <div className="harbor-shimmer relative aspect-square w-[220px] shrink-0 rounded-xl" />
          )}
          <div className="flex min-w-[260px] flex-1 flex-col gap-3">
            <h1 className="text-[32px] font-semibold leading-tight tracking-tight text-ink">
              {header?.title ?? ""}
            </h1>
            {header && header.authors.length > 0 && (
              <p className="text-[15px] text-ink">{header.authors.join(", ")}</p>
            )}
            {narrators.length > 0 && (
              <p className="line-clamp-2 text-[13px] text-ink-muted">
                {t("audiobooks.readBy", { names: narrators.slice(0, 6).join(", ") })}
              </p>
            )}
            <p className="text-[13px] text-ink-subtle">
              {[
                header?.durationSec ? formatLength(t, header.durationSec) : null,
                chapters.length || header?.chapterCount
                  ? t("audiobooks.chapterCount", {
                      count: chapters.length || header?.chapterCount || 0,
                    })
                  : null,
                book?.language,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={primary}
                disabled={!book || chapters.length === 0}
                className="flex h-12 items-center gap-2.5 rounded-full bg-ink px-6 text-[14px] font-semibold text-canvas transition-opacity disabled:opacity-50"
              >
                {loaded && mode.phase === "loading" ? (
                  <Loader2
                    size={18}
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : playing ? (
                  <Pause size={18} fill="currentColor" aria-hidden="true" />
                ) : (
                  <Play size={18} fill="currentColor" aria-hidden="true" />
                )}
                <span>{primaryLabel}</span>
                {!playing && started && left !== null && left > 0 && (
                  <span className="font-normal opacity-70">
                    · {t("audiobooks.left", { time: formatLength(t, left) })}
                  </span>
                )}
              </button>
              {(started || loaded) && book && (
                <button
                  type="button"
                  onClick={() => start({ chapterIndex: 0, offset: 0 })}
                  className="flex h-12 items-center gap-2 rounded-full border border-edge-soft bg-elevated/40 px-5 text-[13.5px] text-ink transition-colors hover:bg-elevated/70"
                >
                  <RotateCcw size={16} aria-hidden="true" />
                  {t("audiobooks.startOver")}
                </button>
              )}
              {progress?.finished && (
                <span className="flex items-center gap-1.5 text-[13px] text-ink-muted">
                  <Check size={15} aria-hidden="true" />
                  {t("audiobooks.finished")}
                </span>
              )}
            </div>
            {(playError || (loaded && mode.phase === "error" && mode.error)) && (
              <p role="alert" className="text-[13px] text-danger">
                {playError ?? mode.error}
              </p>
            )}
          </div>
        </section>

        {load.status === "missing" || load.status === "error" ? (
          <div className="flex flex-col items-start gap-3">
            <p className="text-[14px] text-ink-muted">
              {t(load.status === "missing" ? "audiobooks.notFound" : "audiobooks.loadError")}
            </p>
            {load.status === "error" && (
              <button
                type="button"
                onClick={() => setAttempt((value) => value + 1)}
                className="rounded-lg border border-edge-soft bg-elevated/40 px-4 py-2 text-[13px] text-ink transition-colors hover:bg-elevated/70"
              >
                {t("audiobooks.retry")}
              </button>
            )}
          </div>
        ) : null}

        {description && (
          <section className="max-w-[80ch]">
            <p className="whitespace-pre-line text-[14px] leading-relaxed text-ink-muted">
              {longDescription && !expanded
                ? `${description.slice(0, DESCRIPTION_PREVIEW).trimEnd()}…`
                : description}
            </p>
            {longDescription && (
              <button
                type="button"
                onClick={() => setExpanded((open) => !open)}
                className="mt-2 text-[13px] font-medium text-ink"
              >
                {t(expanded ? "audiobooks.showLess" : "audiobooks.showMore")}
              </button>
            )}
          </section>
        )}

        {load.status === "loading" && (
          <Loader2 size={22} className="animate-spin text-ink-subtle motion-reduce:animate-none" />
        )}

        {chapters.length > 0 && (
          <section className="flex flex-col gap-3">
            <h2 className="text-[20px] font-semibold tracking-tight text-ink">
              {t("audiobooks.chapters")}
            </h2>
            <ol className="flex flex-col">
              {chapters.map((chapter, index) => {
                const current = index === currentIndex;
                const played = !!progress?.finished || (currentIndex >= 0 && index < currentIndex);
                const partial =
                  current && !loaded && progress && chapter.durationSec
                    ? Math.min(1, progress.offset / chapter.durationSec)
                    : current && loaded && mode.duration > 0
                      ? Math.min(1, mode.position / mode.duration)
                      : 0;
                const readers =
                  book?.chapters?.find((item) => item.id === chapter.id)?.readers ?? [];
                return (
                  <li key={chapter.id}>
                    <button
                      type="button"
                      aria-current={current && loaded ? "true" : undefined}
                      onClick={() =>
                        loaded ? playBookChapter(index) : start({ chapterIndex: index, offset: 0 })
                      }
                      className={`group grid w-full grid-cols-[2.5rem_1fr_auto] items-center gap-3 rounded-xl px-3 py-2.5 text-start transition-colors hover:bg-elevated/60 ${current ? "bg-elevated/40" : ""}`}
                    >
                      <span className="grid place-items-center text-[13px] tabular-nums text-ink-subtle">
                        {current && playing ? (
                          <Volume2 size={16} className="text-ink" aria-hidden="true" />
                        ) : played ? (
                          <Check size={16} aria-label={t("audiobooks.played")} />
                        ) : (
                          index + 1
                        )}
                      </span>
                      <span className="flex min-w-0 flex-col gap-0.5">
                        <span
                          className={`truncate text-[14px] ${played && !current ? "text-ink-muted" : "text-ink"}`}
                        >
                          {chapter.title || t("audiobooks.chapterNumber", { number: index + 1 })}
                        </span>
                        {readers.length > 0 && (
                          <span className="truncate text-[12px] text-ink-subtle">
                            {readers.join(", ")}
                          </span>
                        )}
                        {partial > 0 && (
                          <span className="mt-1 block h-1 w-full max-w-[240px] overflow-hidden rounded-full bg-elevated">
                            <span
                              className="block h-full rounded-full bg-accent"
                              style={{ width: `${Math.round(partial * 100)}%` }}
                            />
                          </span>
                        )}
                      </span>
                      <span className="text-[12.5px] tabular-nums text-ink-subtle">
                        {chapter.durationSec ? clockLabel(chapter.durationSec) : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
      </div>
    </main>
  );
}
