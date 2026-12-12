import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { BookmarkPlus, Check, Pencil, Trash2, X } from "lucide-react";
import { pushBackHandler } from "@/lib/back-intercept";
import { useT } from "@/lib/i18n";
import {
  addBookmark,
  BOOKMARK_NOTE_MAX,
  bookmarksStorageKey,
  readBookmarkMap,
  removeBookmark,
  subscribeBookmarks,
  updateBookmarkNote,
  type Bookmark,
  type BookmarkMap,
} from "@/lib/audiobooks/bookmarks";
import { chapterList } from "@/lib/audiobooks/book-mode/chapters";
import type { BookModeState } from "@/lib/audiobooks/book-mode/player";
import { rowAt, type ChapterRow } from "@/lib/audiobooks/chapter-rows";
import { clockLabel } from "@/views/audiobooks/shared";

const EMPTY: Bookmark[] = [];
let cachedMap: BookmarkMap = {};
let cachedKey: string | null = null;

// Re-parses only when the stored text or the profile changed, so the snapshot stays stable.
function snapshot(): BookmarkMap {
  const key = bookmarksStorageKey();
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    raw = null;
  }
  const stamp = `${key}\n${raw ?? ""}`;
  if (stamp !== cachedKey) {
    cachedKey = stamp;
    cachedMap = readBookmarkMap();
  }
  return cachedMap;
}

function subscribe(listener: () => void) {
  window.addEventListener("harbor:active-profile-changed", listener);
  const stop = subscribeBookmarks(listener);
  return () => {
    window.removeEventListener("harbor:active-profile-changed", listener);
    stop();
  };
}

/** This profile's bookmarks for one book, in listening order. */
export function useBookmarks(bookId: string | undefined): Bookmark[] {
  const map = useSyncExternalStore(subscribe, snapshot, snapshot);
  return (bookId && map[bookId]) || EMPTY;
}

/** Saves a bookmark where the loaded book is playing now. */
export function bookmarkHere(state: BookModeState): Bookmark | null {
  const book = state.book;
  const chapter = book ? chapterList(book)[state.chapterIndex] : undefined;
  if (!book || !chapter) return null;
  return addBookmark({
    bookId: book.id,
    chapterId: chapter.id,
    chapterIndex: state.chapterIndex,
    offset: state.position,
  });
}

/**
 * A book's bookmarks: activate one to play from there, edit its note or delete it. With
 * `onAdd`, the list starts with a button that bookmarks the current spot and opens its note.
 */
export function BookmarkList({
  bookId,
  rows,
  onJump,
  onAdd,
  className = "",
}: {
  bookId: string;
  rows: readonly ChapterRow[];
  onJump: (bookmark: Bookmark) => void;
  onAdd?: () => Bookmark | null;
  className?: string;
}) {
  const t = useT();
  const bookmarks = useBookmarks(bookId);
  const [editing, setEditing] = useState<string | null>(null);
  const stopEditing = useCallback(() => setEditing(null), []);

  return (
    <div className={`flex flex-col gap-1 ${className}`}>
      {onAdd && (
        <button
          type="button"
          onClick={() => {
            const added = onAdd();
            if (added) setEditing(added.id);
          }}
          className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-start text-[13.5px] font-medium text-ink transition-colors hover:bg-elevated/60"
        >
          <BookmarkPlus size={17} aria-hidden="true" />
          {t("audiobooks.addBookmark")}
        </button>
      )}
      {bookmarks.length === 0 ? (
        <p className="px-3 py-2 text-[13px] text-ink-subtle">{t("audiobooks.noBookmarks")}</p>
      ) : (
        <ol className="flex flex-col">
          {bookmarks.map((bookmark) => (
            <li key={bookmark.id}>
              {editing === bookmark.id ? (
                <NoteEditor
                  bookmark={bookmark}
                  onDone={stopEditing}
                  label={spotLabel(t, rows, bookmark)}
                />
              ) : (
                <div className="group flex items-center gap-1 rounded-xl transition-colors hover:bg-elevated/60">
                  <button
                    type="button"
                    onClick={() => onJump(bookmark)}
                    className="flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2 text-start"
                  >
                    <span className="truncate text-[13px] text-ink tabular-nums">
                      {spotLabel(t, rows, bookmark)}
                    </span>
                    {bookmark.note && (
                      <span className="line-clamp-2 whitespace-pre-line text-[12.5px] text-ink-muted">
                        {bookmark.note}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(bookmark.id)}
                    aria-label={t("audiobooks.editBookmark")}
                    title={t("audiobooks.editBookmark")}
                    className="grid size-9 shrink-0 place-items-center rounded-lg text-ink-subtle transition-colors hover:text-ink"
                  >
                    <Pencil size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeBookmark(bookId, bookmark.id)}
                    aria-label={t("audiobooks.deleteBookmark")}
                    title={t("audiobooks.deleteBookmark")}
                    className="me-1 grid size-9 shrink-0 place-items-center rounded-lg text-ink-subtle transition-colors hover:text-danger"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** "Chapter title · 12:34", the chapter found the same way the chapter list finds it. */
function spotLabel(
  t: ReturnType<typeof useT>,
  rows: readonly ChapterRow[],
  bookmark: Bookmark,
): string {
  const index = rowAt(rows, bookmark.chapterIndex, bookmark.offset);
  const row = index >= 0 ? rows[index] : undefined;
  const title =
    row?.title ||
    t("audiobooks.chapterNumber", { number: (index >= 0 ? index : bookmark.chapterIndex) + 1 });
  return `${title} · ${clockLabel(bookmark.offset)}`;
}

function NoteEditor({
  bookmark,
  label,
  onDone,
}: {
  bookmark: Bookmark;
  label: string;
  onDone: () => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState(bookmark.note);
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Opening the editor is the explicit activation, so the field starts ready to type.
  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  // Back and Escape leave the note, not the menu or view around it.
  useEffect(
    () =>
      pushBackHandler(() => {
        onDone();
        return true;
      }),
    [onDone],
  );
  const save = () => {
    updateBookmarkNote(bookmark.bookId, bookmark.id, draft);
    onDone();
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
      className="flex flex-col gap-1.5 rounded-xl bg-elevated/40 px-3 py-2"
    >
      <span className="truncate text-[12.5px] text-ink-subtle tabular-nums">{label}</span>
      <div data-tv-text-field className="flex items-center gap-1">
        <input
          ref={inputRef}
          type="text"
          value={draft}
          maxLength={BOOKMARK_NOTE_MAX}
          placeholder={t("audiobooks.bookmarkNote")}
          aria-label={t("audiobooks.bookmarkNote")}
          onChange={(event) => setDraft(event.currentTarget.value)}
          className="h-9 min-w-0 flex-1 rounded-lg border border-edge-soft bg-canvas px-3 text-[13px] text-ink outline-none transition-colors focus:border-ink-subtle"
        />
        <button
          type="submit"
          aria-label={t("audiobooks.saveNote")}
          title={t("audiobooks.saveNote")}
          className="grid size-9 shrink-0 place-items-center rounded-lg text-ink transition-colors hover:bg-elevated"
        >
          <Check size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onDone}
          aria-label={t("audiobooks.cancel")}
          title={t("audiobooks.cancel")}
          className="grid size-9 shrink-0 place-items-center rounded-lg text-ink-subtle transition-colors hover:bg-elevated hover:text-ink"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}
