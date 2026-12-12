import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  BookOpenText,
  Check,
  CircleCheck,
  Download,
  History,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  Volume2,
  X,
} from "lucide-react";
import { useT } from "@/lib/i18n";
import { useScrollMemory } from "@/lib/view";
import { BookmarkList, useBookmarks } from "@/components/audiobooks/bookmark-list";
import { bookmarkTarget, type Bookmark } from "@/lib/audiobooks/bookmarks";
import { chapterList } from "@/lib/audiobooks/book-mode/chapters";
import { playBook, playBookAt, toggleBook, useBookMode } from "@/lib/audiobooks/book-mode/player";
import { chapterRows, rowAt, rowProgress, type ChapterRow } from "@/lib/audiobooks/chapter-rows";
import {
  canDownloadAudiobook,
  cancelAudiobookDownload,
  deleteAudiobookDownload,
  downloadAudiobook,
  downloadFraction,
  isDownloadComplete,
  useAudiobookDownloads,
} from "@/lib/audiobooks/downloads";
import {
  audiobookSummary,
  bookSecondsLeft,
  loadAudiobook,
  rememberAudiobook,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import { parseServerBookId } from "@/lib/audiobooks/server-ids";
import type { Audiobook, AudiobookSeriesEntry } from "@/lib/audiobooks/types";
import { CollectionMenu } from "./collection-menu";
import { useLocalLibrary } from "./folders";
import { useSeriesBooks, type AudiobookShelf } from "./shelves";
import { readAlongId } from "@/lib/audiobooks/read-along";
import { audiobookSwitch, subscribeAudiobookPreferences } from "@/lib/audiobooks/preferences";
import {
  bookRecap,
  cleanRecapSummary,
  RECAP_REPLAY_SECONDS,
  recapSummarizer,
  type BookRecap,
} from "@/lib/audiobooks/recap";
import { BookSearch } from "./book-search";
import { ReadAlongPanel } from "./read-along";
import {
  AudiobookCover,
  AudiobookRail,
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

const secondaryButton =
  "flex h-12 items-center gap-2 rounded-full border border-edge-soft bg-elevated/40 px-5 text-[13.5px] text-ink transition-colors hover:bg-elevated/70";
const iconButton =
  "grid h-12 w-12 place-items-center rounded-full border border-edge-soft bg-elevated/40 text-ink-muted transition-colors hover:bg-elevated/70 hover:text-ink";

/** Saves the book's chapters for offline listening, shows progress, and removes them. */
function DownloadControl({ book }: { book: Audiobook }) {
  const t = useT();
  const entry = useAudiobookDownloads().books[book.id];
  const [busy, setBusy] = useState(false);
  const remove = () => {
    setBusy(true);
    void deleteAudiobookDownload(book.id)
      .catch(() => {})
      .finally(() => setBusy(false));
  };
  const removeButton = (
    <button
      type="button"
      onClick={remove}
      disabled={busy}
      aria-label={t("audiobooks.deleteDownload")}
      title={t("audiobooks.deleteDownload")}
      className={iconButton}
    >
      <Trash2 size={16} aria-hidden="true" />
    </button>
  );

  if (entry?.downloading) {
    const percent = Math.round(downloadFraction(entry) * 100);
    return (
      <span className="flex items-center gap-2">
        <span
          role="progressbar"
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
          className="flex h-12 items-center gap-2.5 rounded-full border border-edge-soft bg-elevated/40 px-5 text-[13.5px] text-ink"
        >
          <Loader2
            size={16}
            className="animate-spin motion-reduce:animate-none"
            aria-hidden="true"
          />
          {t("audiobooks.downloading", {
            done: Math.min(entry.chaptersDone + 1, entry.chapterCount),
            count: entry.chapterCount,
          })}
          <span className="tabular-nums text-ink-subtle">{percent}%</span>
        </span>
        <button
          type="button"
          onClick={() => void cancelAudiobookDownload(book.id)}
          aria-label={t("audiobooks.cancelDownload")}
          title={t("audiobooks.cancelDownload")}
          className={iconButton}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </span>
    );
  }

  if (entry && isDownloadComplete(entry)) {
    return (
      <span className="flex items-center gap-2">
        <span className="flex h-12 items-center gap-2 px-2 text-[13.5px] text-ink-muted">
          <CircleCheck size={16} aria-hidden="true" />
          {t("audiobooks.downloaded")}
        </span>
        {removeButton}
      </span>
    );
  }

  const partial = !!entry && entry.chaptersDone > 0;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => void downloadAudiobook(book)}
        className={secondaryButton}
      >
        <Download size={16} aria-hidden="true" />
        {t(partial ? "audiobooks.resumeDownload" : "audiobooks.download")}
      </button>
      {entry && removeButton}
      {entry?.error !== null && entry?.error !== undefined ? (
        <span role="alert" className="text-[13px] text-danger">
          {t("audiobooks.downloadFailed", { error: entry.error })}
        </span>
      ) : partial ? (
        <span className="text-[13px] text-ink-subtle">
          {t("audiobooks.downloadPartial", { done: entry.chaptersDone, count: entry.chapterCount })}
        </span>
      ) : null}
    </span>
  );
}

/** The shelf for one of the book's series: the server's series, else the folder books'. */
export function seriesShelfOf(
  book: Pick<Audiobook, "id" | "libraryId">,
  entry: AudiobookSeriesEntry,
): Extract<AudiobookShelf, { kind: "series" }> {
  const parsed = parseServerBookId(book.id);
  return parsed && entry.id && book.libraryId
    ? {
        kind: "series",
        name: entry.name,
        server: { serverId: parsed.serverId, libraryId: book.libraryId, seriesId: entry.id },
      }
    : { kind: "series", name: entry.name };
}

export function AudiobookPage({
  bookId,
  onOpenShelf,
  onOpenBook,
}: {
  bookId: string;
  onOpenShelf: (shelf: AudiobookShelf) => void;
  onOpenBook: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  const scrollRef = useRef<HTMLElement | null>(null);
  useScrollMemory(`audiobooks:${bookId}`, scrollRef);
  const remembered = useRememberedAudiobooks();
  const summary: AudiobookSummary | undefined = remembered.find((book) => book.id === bookId);
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const mode = useBookMode();
  const progress = useBookProgressMap()[bookId] ?? null;
  const bookmarks = useBookmarks(bookId);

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
  const rows = useMemo(() => chapterRows(chapters), [chapters]);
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
  // The row under the listener: within the file, a marker row follows the position.
  const position = loaded ? mode.position : (progress?.offset ?? 0);
  const currentRow = currentIndex >= 0 ? rowAt(rows, currentIndex, position) : -1;
  const started =
    !!progress && !progress.finished && (progress.offset > 0 || progress.chapterIndex > 0);
  const left = bookSecondsLeft(chapters, progress);
  const narrators = book?.narrators ?? [];
  const recapOn = useSyncExternalStore(subscribeAudiobookPreferences, () =>
    audiobookSwitch("recap"),
  );
  // Read once per page visit: resuming moves updatedAt on, which would hide the card mid-read.
  const [openedAt] = useState(() => Date.now());
  const recap = recapOn && !loaded ? bookRecap(chapters, progress, openedAt) : null;
  const canReadAlong = !!book && !!readAlongId(book);
  const readingAlong = reading && canReadAlong;

  const start = (from?: { chapterIndex: number; offset: number }) => {
    if (!book) return;
    setPlayError(null);
    rememberAudiobook(book);
    playBook(book, from).catch((error: unknown) =>
      setPlayError(error instanceof Error ? error.message : String(error)),
    );
  };

  const playFrom = (chapterIndex: number, offset: number) => {
    if (loaded) playBookAt(chapterIndex, offset);
    else start({ chapterIndex, offset });
  };

  const playRow = (row: ChapterRow) => playFrom(row.fileIndex, row.start);

  const jumpTo = (bookmark: Bookmark) => {
    const target = bookmarkTarget(chapters, bookmark);
    if (!target) return;
    if (loaded) playBookAt(target.chapterIndex, target.offset);
    else start(target);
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
            {header?.series && header.series.length > 0 && (
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-[13.5px] text-ink-muted">
                {header.series.map((entry) => (
                  <button
                    key={entry.name}
                    type="button"
                    onClick={() => onOpenShelf(seriesShelfOf(header, entry))}
                    className="underline-offset-2 hover:text-ink hover:underline"
                  >
                    {entry.sequence
                      ? t("audiobooks.inSeries", { name: entry.name, number: entry.sequence })
                      : entry.name}
                  </button>
                ))}
              </p>
            )}
            {narrators.length > 0 && (
              <p className="line-clamp-2 text-[13px] text-ink-muted">
                {t("audiobooks.readBy", { names: narrators.slice(0, 6).join(", ") })}
              </p>
            )}
            <p className="text-[13px] text-ink-subtle">
              {[
                header?.recording ? t("audiobooks.recording") : null,
                header?.durationSec ? formatLength(t, header.durationSec) : null,
                rows.length || header?.chapterCount
                  ? t("audiobooks.chapterCount", {
                      count: rows.length || header?.chapterCount || 0,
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
              {book && canDownloadAudiobook(book) && <DownloadControl book={book} />}
              {header && <CollectionMenu book={book ?? header} />}
              {canReadAlong && (
                <button
                  type="button"
                  aria-pressed={readingAlong}
                  onClick={() => setReading((open) => !open)}
                  className={`flex h-12 items-center gap-2 rounded-full border border-edge-soft px-5 text-[13.5px] text-ink transition-colors hover:bg-elevated/70 ${readingAlong ? "bg-elevated/80" : "bg-elevated/40"}`}
                >
                  <BookOpenText size={16} aria-hidden="true" />
                  {t("audiobooks.readAlong")}
                </button>
              )}
              {progress?.finished && (
                <span className="flex items-center gap-1.5 text-[13px] text-ink-muted">
                  <Check size={15} aria-hidden="true" />
                  {t("audiobooks.finished")}
                </span>
              )}
            </div>
            {recap && book && (
              <RecapCard book={book} recap={recap} onReplay={() => start(recap.replayFrom)} />
            )}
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

        {header?.series?.[0] && (
          <MoreInSeries
            shelf={seriesShelfOf(header, header.series[0])}
            bookId={bookId}
            onOpen={onOpenBook}
          />
        )}

        {canReadAlong && book && <BookSearch book={book} onJump={playFrom} />}

        {book && bookmarks.length > 0 && (
          <section className="flex max-w-[720px] flex-col gap-3">
            <h2 className="text-[20px] font-semibold tracking-tight text-ink">
              {t("audiobooks.bookmarks")}
            </h2>
            <BookmarkList bookId={bookId} rows={rows} onJump={jumpTo} />
          </section>
        )}

        <div
          className={
            readingAlong
              ? "grid items-start gap-8 lg:grid-cols-[minmax(280px,2fr)_minmax(0,3fr)]"
              : "contents"
          }
        >
          {rows.length > 0 && (
            <section className="flex min-w-0 flex-col gap-3">
              <h2 className="text-[20px] font-semibold tracking-tight text-ink">
                {t("audiobooks.chapters")}
              </h2>
              <ol className="flex flex-col">
                {rows.map((row, index) => {
                  const current = index === currentRow;
                  const played = !!progress?.finished || (currentRow >= 0 && index < currentRow);
                  // A file without a listed length borrows the one mpv measured.
                  const length =
                    row.durationSec ??
                    (loaded && mode.duration > row.start ? mode.duration - row.start : 0);
                  const partial =
                    current && (loaded || progress)
                      ? rowProgress({ ...row, durationSec: length }, position)
                      : 0;
                  const readers = row.readers;
                  return (
                    <li key={row.key}>
                      <button
                        type="button"
                        aria-current={current && loaded ? "true" : undefined}
                        onClick={() => playRow(row)}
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
                            {row.title || t("audiobooks.chapterNumber", { number: index + 1 })}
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
                          {row.durationSec ? clockLabel(row.durationSec) : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
          {readingAlong && book && (
            <ReadAlongPanel
              book={book}
              chapterIndex={Math.max(0, currentIndex)}
              onClose={() => setReading(false)}
            />
          )}
        </div>
      </div>
    </main>
  );
}

function MoreInSeries({
  shelf,
  bookId,
  onOpen,
}: {
  shelf: Extract<AudiobookShelf, { kind: "series" }>;
  bookId: string;
  onOpen: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  const local = useLocalLibrary();
  const folderBooks = useMemo(() => local.books.map(audiobookSummary), [local.books]);
  const { books } = useSeriesBooks(shelf, folderBooks);
  const others = books?.filter((entry) => entry.book.id !== bookId) ?? null;
  if (others && others.length === 0) return null;
  return (
    <AudiobookRail
      title={t("audiobooks.moreInSeries", { name: shelf.name })}
      scrollKey={`audiobooks:series:${bookId}`}
      items={others ? others.map((entry) => ({ book: entry.book })) : null}
      onOpen={onOpen}
    />
  );
}

/** "Previously": where the listener stopped and when, plus a summary once one is wired in. */
function RecapCard({
  book,
  recap,
  onReplay,
}: {
  book: Audiobook;
  recap: BookRecap;
  onReplay: () => void;
}) {
  const t = useT();
  const [summary, setSummary] = useState<string | null>(null);
  const { chapterIndex, chapterTitle } = recap;
  const offset = recap.replayFrom.offset;
  useEffect(() => {
    const summarize = recapSummarizer();
    if (!summarize) return;
    const controller = new AbortController();
    summarize(
      {
        bookId: book.id,
        title: book.title,
        authors: book.authors,
        chapterIndex,
        chapterTitle,
        offset,
      },
      controller.signal,
    )
      .then((text) => {
        if (!controller.signal.aborted) setSummary(cleanRecapSummary(text));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [book.id, book.title, book.authors, chapterIndex, chapterTitle, offset]);

  const chapter = chapterTitle || t("audiobooks.chapterNumber", { number: chapterIndex + 1 });
  const date = new Date(recap.lastListenedAt).toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
  });
  return (
    <section
      aria-label={t("audiobooks.recapTitle")}
      className="mt-1 flex max-w-[620px] flex-col gap-2 rounded-xl border border-edge-soft bg-elevated/40 p-4"
    >
      <h2 className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wider text-ink-muted">
        <History size={15} aria-hidden="true" />
        {t("audiobooks.recapTitle")}
      </h2>
      <p className="text-[14px] text-ink">{t("audiobooks.recapWhere", { chapter, date })}</p>
      {summary && <p className="text-[13.5px] leading-relaxed text-ink-muted">{summary}</p>}
      <div>
        <button
          type="button"
          onClick={onReplay}
          className="flex h-10 items-center gap-2 rounded-full border border-edge-soft bg-elevated/40 px-4 text-[13px] text-ink transition-colors hover:bg-elevated/70"
        >
          <RotateCcw size={15} aria-hidden="true" />
          {t("audiobooks.recapReplay", { minutes: RECAP_REPLAY_SECONDS / 60 })}
        </button>
      </div>
    </section>
  );
}
