import { useEffect, useMemo, useState } from "react";
import { useBookmarks } from "@/components/audiobooks/bookmark-list";
import { bookmarkTarget, type Bookmark } from "@/lib/audiobooks/bookmarks";
import { chapterList } from "@/lib/audiobooks/book-mode/chapters";
import { playBook, playBookAt, toggleBook, useBookMode } from "@/lib/audiobooks/book-mode/player";
import { chapterRows, rowAt, type ChapterRow } from "@/lib/audiobooks/chapter-rows";
import {
  bookSecondsLeft,
  loadAudiobook,
  rememberAudiobook,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import type { Audiobook } from "@/lib/audiobooks/types";
import { useBookProgressMap, useRememberedAudiobooks } from "./shared";

export type AudiobookLoad =
  | { status: "loading" }
  | { status: "ready"; book: Audiobook }
  | { status: "missing" | "error" };

export type PrimaryAction = "pause" | "listenAgain" | "resume" | "play";

/**
 * Everything a book page shows and does, for the desktop page and the Big Picture one:
 * the loaded detail, where the listener is in it, and the play actions.
 */
export function useAudiobookDetail(bookId: string) {
  const remembered = useRememberedAudiobooks();
  const summary: AudiobookSummary | undefined = remembered.find((book) => book.id === bookId);
  const [load, setLoad] = useState<AudiobookLoad>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [playError, setPlayError] = useState<string | null>(null);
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
  const savedIndex = progress
    ? chapters.findIndex((chapter) => chapter.id === progress.chapterId)
    : -1;
  const currentIndex = loaded
    ? mode.chapterIndex
    : progress && !progress.finished
      ? Math.max(
          0,
          savedIndex >= 0 ? savedIndex : Math.min(progress.chapterIndex, chapters.length - 1),
        )
      : -1;
  // The row under the listener: within the file, a marker row follows the position.
  const position = loaded ? mode.position : (progress?.offset ?? 0);
  const currentRow = currentIndex >= 0 ? rowAt(rows, currentIndex, position) : -1;
  const started =
    !!progress && !progress.finished && (progress.offset > 0 || progress.chapterIndex > 0);
  const left = bookSecondsLeft(chapters, progress);

  const start = (from?: { chapterIndex: number; offset: number }) => {
    if (!book) return;
    setPlayError(null);
    rememberAudiobook(book);
    playBook(book, from).catch((error: unknown) =>
      setPlayError(error instanceof Error ? error.message : String(error)),
    );
  };

  const playRow = (row: ChapterRow) => {
    if (loaded) playBookAt(row.fileIndex, row.start);
    else start({ chapterIndex: row.fileIndex, offset: row.start });
  };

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

  const primaryAction: PrimaryAction = playing
    ? "pause"
    : progress?.finished
      ? "listenAgain"
      : started || loaded
        ? "resume"
        : "play";

  return {
    load,
    retry: () => setAttempt((value) => value + 1),
    book,
    header,
    chapters,
    rows,
    mode,
    progress,
    bookmarks,
    loaded,
    playing,
    position,
    currentRow,
    started,
    left,
    start,
    playRow,
    jumpTo,
    primary,
    primaryAction,
    error: playError ?? (loaded && mode.phase === "error" ? mode.error : null),
  };
}
