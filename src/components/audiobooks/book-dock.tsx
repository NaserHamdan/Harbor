import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Bookmark as BookmarkIcon,
  Gauge,
  ListOrdered,
  Moon,
  RotateCcw,
  RotateCw,
  Users,
} from "lucide-react";
import { AnchoredMenu } from "@/components/anchored-menu";
import { MusicGlyph } from "@/components/icons/music-glyph";
import { useDockInset } from "@/components/music/use-dock-inset";
import { pushBackHandler } from "@/lib/back-intercept";
import { useT } from "@/lib/i18n";
import { useView } from "@/lib/view";
import { usePlayerBarOwner } from "@/lib/music/use-bar-owner";
import { trackViewportBottom } from "@/lib/viewport-bottom";
import { bookmarkTarget, type Bookmark } from "@/lib/audiobooks/bookmarks";
import {
  closeBook,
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
  useBookMode,
} from "@/lib/audiobooks/book-mode/player";
import { SLEEP_TIMER_MINUTES, type SleepTimerChoice } from "@/lib/audiobooks/book-mode/sleep-timer";
import {
  audiobookSwitch,
  setAudiobookSwitch,
  subscribeAudiobookPreferences,
  type AudiobookSwitch,
} from "@/lib/audiobooks/preferences";
import { leaveBookRoom, useBookRoom } from "@/lib/audiobooks/together/book-room";
import { AudiobookCover, clockLabel } from "@/views/audiobooks/shared";
import { BookTogetherItems } from "./book-together";
import {
  BOOK_SPEEDS,
  speedLabel,
  useBookDisplay,
  useScrub,
  useSleepRemaining,
} from "./book-display";
import { BookNowPlaying } from "./book-now-playing";
import { BookmarkList, bookmarkHere } from "./bookmark-list";
import "@/components/music/music-dock.css";
import "@/components/music/music-dock-overflow.css";

const DOCK_HEIGHT = 76;

const ICON_BUTTON =
  "music-dock-icon grid h-11 w-11 shrink-0 place-items-center text-ink-muted transition-colors duration-200 ease-out";

type Menu = "speed" | "sleep" | "chapters" | "bookmarks" | "together" | null;

/**
 * The player bar while an audiobook owns it. Music keeps its own dock; exactly one of the
 * two shows, whichever was started last (lib/music/bar-owner.ts).
 */
export function BookDock() {
  const t = useT();
  const state = useBookMode();
  const owner = usePlayerBarOwner();
  const { topKind, chromeHidden, openAudiobook } = useView();
  const dockRef = useRef<HTMLElement | null>(null);
  const speedButton = useRef<HTMLButtonElement | null>(null);
  const sleepButton = useRef<HTMLButtonElement | null>(null);
  const chaptersButton = useRef<HTMLButtonElement | null>(null);
  const togetherButton = useRef<HTMLButtonElement | null>(null);
  const togetherOn = useSyncExternalStore(subscribeAudiobookPreferences, () =>
    audiobookSwitch("listenTogether"),
  );
  const bookRoom = useBookRoom();
  const bookmarksButton = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<Menu>(null);
  const [nowPlaying, setNowPlaying] = useState(false);
  const [scrub, setScrub] = useScrub(state);
  const view = useBookDisplay(state, scrub);
  const book = state.book;
  const visible = owner === "book" && !!book && topKind !== "player" && topKind !== "picker";
  const measuredInset = useDockInset(dockRef, visible, false, topKind === "games");
  const inset = chromeHidden ? 0 : measuredInset;
  const sleepLeft = useSleepRemaining(state);
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeNowPlaying = useCallback(() => setNowPlaying(false), []);

  useEffect(() => trackViewportBottom(), []);

  // Turning the preview off, or closing the book, ends any book room.
  useEffect(() => {
    if ((!togetherOn || !book) && bookRoom.room) leaveBookRoom();
  }, [togetherOn, book, bookRoom.room]);

  // A video takes the screen and the speakers; the book waits where it was.
  useEffect(() => {
    if (topKind === "player" && state.phase === "playing" && owner === "book") toggleBook();
    // Only the switch to the video player pauses; a later Play is the listener's choice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topKind]);

  useEffect(() => {
    if (!visible) {
      setMenu(null);
      setNowPlaying(false);
      return;
    }
    const root = document.documentElement;
    root.dataset.musicDockActive = "on";
    root.style.setProperty("--harbor-music-dock", `${DOCK_HEIGHT}px`);
    root.style.setProperty(
      "--harbor-dock-gap",
      `calc(var(--harbor-music-dock, 0px) + var(--harbor-viewport-bottom, 0px))`,
    );
    return () => {
      delete root.dataset.musicDockActive;
      root.style.removeProperty("--harbor-music-dock");
      root.style.removeProperty("--harbor-dock-gap");
    };
  }, [visible]);

  useEffect(() => {
    if (!menu) return;
    return pushBackHandler(() => {
      setMenu(null);
      return true;
    });
  }, [menu]);

  if (!visible || !book) return null;

  const { chapterTitle, duration, position, percent, rows, currentRow, hasNext, loading, playing } =
    view;
  const jump = (bookmark: Bookmark) => {
    const target = bookmarkTarget(view.chapters, bookmark);
    if (target) playBookAt(target.chapterIndex, target.offset);
    closeMenu();
  };
  const toggle = (next: Exclude<Menu, null>) => setMenu((open) => (open === next ? null : next));

  return (
    <aside
      ref={dockRef}
      data-music-dock
      data-book-dock
      aria-label={t("audiobooks.player")}
      style={{
        insetInlineStart: inset,
        insetInlineEnd: 0,
        height: DOCK_HEIGHT,
        bottom: "var(--harbor-viewport-bottom, 0px)",
      }}
      className="@container fixed bottom-0 z-[120] border-t border-edge bg-canvas text-ink"
    >
      <div className="music-dock-seek">
        <span className="music-dock-seek-track" aria-hidden="true">
          <span className="music-dock-seek-fill" style={{ width: percent }} />
        </span>
        <input
          type="range"
          min={0}
          max={duration}
          step={1}
          value={position}
          disabled={loading}
          aria-label={t("audiobooks.position")}
          aria-valuetext={`${clockLabel(position)} / ${clockLabel(duration)}`}
          onChange={(event) => setScrub(Number(event.currentTarget.value))}
          onPointerUp={(event) => seekBook(Number(event.currentTarget.value))}
          onKeyUp={(event) => seekBook(Number(event.currentTarget.value))}
          className="absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent opacity-0 disabled:cursor-default"
        />
      </div>

      <div className="grid h-full grid-cols-[1fr_auto_auto] items-center gap-1 px-3 pt-2 pb-2 @[700px]:gap-2 @[700px]:px-5 @[900px]:grid-cols-[1fr_auto_1fr]">
        <button
          type="button"
          onClick={() => {
            setMenu(null);
            setNowPlaying(true);
          }}
          aria-haspopup="dialog"
          title={t("audiobooks.openNowPlaying")}
          className="flex min-w-0 items-center gap-3 text-start"
        >
          <AudiobookCover book={{ ...book, title: book.title }} className="size-11 rounded-md" />
          <span className="flex min-w-0 max-w-[32ch] flex-col">
            <span className="truncate text-[13px] font-semibold text-ink">{book.title}</span>
            <span className="truncate text-[12px] text-ink-subtle">
              {chapterTitle}
              <span className="tabular-nums">
                {" · "}
                {clockLabel(position)} / {clockLabel(duration)}
              </span>
            </span>
          </span>
        </button>

        <div className="flex items-center justify-center gap-0.5">
          <button
            type="button"
            onClick={() => previousBookChapter()}
            aria-label={t("audiobooks.previousChapter")}
            title={t("audiobooks.previousChapter")}
            className={`hidden @[600px]:grid ${ICON_BUTTON}`}
          >
            <MusicGlyph name="previous" size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => skipBook(-SKIP_BACK_SECONDS)}
            aria-label={t("audiobooks.skipBack", { seconds: SKIP_BACK_SECONDS })}
            title={t("audiobooks.skipBack", { seconds: SKIP_BACK_SECONDS })}
            className={ICON_BUTTON}
          >
            <RotateCcw size={19} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={toggleBook}
            disabled={loading}
            aria-label={playing ? t("audiobooks.pause") : t("audiobooks.play")}
            className="music-dock-play grid h-11 w-11 shrink-0 place-items-center rounded-full bg-ink text-canvas transition-opacity duration-200 ease-out disabled:opacity-55"
          >
            <MusicGlyph
              name={loading ? "loading" : playing ? "pause" : "play"}
              size={20}
              className={loading ? "animate-spin" : undefined}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            onClick={() => skipBook(SKIP_FORWARD_SECONDS)}
            aria-label={t("audiobooks.skipForward", { seconds: SKIP_FORWARD_SECONDS })}
            title={t("audiobooks.skipForward", { seconds: SKIP_FORWARD_SECONDS })}
            className={ICON_BUTTON}
          >
            <RotateCw size={19} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => nextBookChapter()}
            disabled={!hasNext}
            aria-label={t("audiobooks.nextChapter")}
            title={t("audiobooks.nextChapter")}
            className={`hidden @[600px]:grid disabled:opacity-40 ${ICON_BUTTON}`}
          >
            <MusicGlyph name="next" size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center justify-end gap-1">
          <button
            ref={speedButton}
            type="button"
            onClick={() => toggle("speed")}
            aria-haspopup="menu"
            aria-expanded={menu === "speed"}
            aria-label={t("audiobooks.speed")}
            title={t("audiobooks.speed")}
            className={`${ICON_BUTTON} w-auto min-w-11 px-2 text-[12.5px] font-semibold tabular-nums`}
          >
            {state.speed === 1 ? <Gauge size={19} aria-hidden="true" /> : speedLabel(state.speed)}
          </button>
          <button
            ref={sleepButton}
            type="button"
            onClick={() => toggle("sleep")}
            aria-haspopup="menu"
            aria-expanded={menu === "sleep"}
            aria-label={t("audiobooks.sleep")}
            title={t("audiobooks.sleep")}
            className={`${ICON_BUTTON} ${state.sleep ? "music-dock-icon-on" : ""} w-auto min-w-11 gap-1 px-2 text-[12px] tabular-nums [grid-auto-flow:column]`}
          >
            <Moon size={18} aria-hidden="true" />
            {sleepLeft !== null && <span>{clockLabel(sleepLeft)}</span>}
          </button>
          {togetherOn && (
            <button
              ref={togetherButton}
              type="button"
              onClick={() => toggle("together")}
              aria-haspopup="menu"
              aria-expanded={menu === "together"}
              aria-label={t("audiobooks.together")}
              title={t("audiobooks.together")}
              className={`${ICON_BUTTON} ${bookRoom.room ? "music-dock-icon-on" : ""}`}
            >
              <Users size={18} aria-hidden="true" />
            </button>
          )}
          <button
            ref={chaptersButton}
            type="button"
            onClick={() => toggle("chapters")}
            aria-haspopup="menu"
            aria-expanded={menu === "chapters"}
            aria-label={t("audiobooks.chapters")}
            title={t("audiobooks.chapters")}
            className={`hidden @[700px]:grid ${ICON_BUTTON}`}
          >
            <ListOrdered size={19} aria-hidden="true" />
          </button>
          <button
            ref={bookmarksButton}
            type="button"
            onClick={() => toggle("bookmarks")}
            aria-haspopup="dialog"
            aria-expanded={menu === "bookmarks"}
            aria-label={t("audiobooks.bookmarks")}
            title={t("audiobooks.bookmarks")}
            className={`hidden @[500px]:grid ${ICON_BUTTON}`}
          >
            <BookmarkIcon size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => void closeBook()}
            aria-label={t("audiobooks.close")}
            title={t("audiobooks.close")}
            className={ICON_BUTTON}
          >
            <MusicGlyph name="close" size={18} aria-hidden="true" />
          </button>
        </div>
      </div>

      <DockMenu
        anchorRef={speedButton}
        open={menu === "speed"}
        onClose={closeMenu}
        label={t("audiobooks.speed")}
      >
        {BOOK_SPEEDS.map((speed) => (
          <MenuItem
            key={speed}
            selected={Math.abs(state.speed - speed) < 0.001}
            onSelect={() => {
              setBookSpeed(speed);
              closeMenu();
            }}
          >
            {speedLabel(speed)}
          </MenuItem>
        ))}
        <div role="separator" className="my-1 h-px shrink-0 bg-edge-soft" />
        <SwitchItem name="smartRewind" label={t("audiobooks.smartRewind")} />
        <SwitchItem name="voiceBoost" label={t("audiobooks.voiceBoost")} />
        <SwitchItem name="skipSilence" label={t("audiobooks.skipSilence")} />
        <div role="separator" className="my-1 h-px shrink-0 bg-edge-soft" />
        <SwitchItem name="listenTogether" label={t("audiobooks.listenTogetherSwitch")} />
        <SwitchItem name="recap" label={t("audiobooks.recapSwitch")} />
      </DockMenu>

      {togetherOn && (
        <DockMenu
          anchorRef={togetherButton}
          open={menu === "together"}
          onClose={closeMenu}
          label={t("audiobooks.together")}
          width={280}
        >
          <BookTogetherItems />
        </DockMenu>
      )}

      <DockMenu
        anchorRef={sleepButton}
        open={menu === "sleep"}
        onClose={closeMenu}
        label={t("audiobooks.sleep")}
      >
        <MenuItem
          selected={!state.sleep}
          onSelect={() => {
            setBookSleepTimer(null);
            closeMenu();
          }}
        >
          {t("audiobooks.sleepOff")}
        </MenuItem>
        {SLEEP_TIMER_MINUTES.map((minutes) => (
          <MenuItem
            key={minutes}
            selected={state.sleep?.kind === "minutes" && state.sleep.minutes === minutes}
            onSelect={() => {
              setBookSleepTimer(minutes satisfies SleepTimerChoice);
              closeMenu();
            }}
          >
            {t("audiobooks.minutes", { minutes })}
          </MenuItem>
        ))}
        <MenuItem
          selected={state.sleep?.kind === "chapter"}
          onSelect={() => {
            setBookSleepTimer("chapter");
            closeMenu();
          }}
        >
          {t("audiobooks.sleepEndOfChapter")}
        </MenuItem>
      </DockMenu>

      <DockMenu
        anchorRef={chaptersButton}
        open={menu === "chapters"}
        onClose={closeMenu}
        label={t("audiobooks.chapters")}
        width={340}
      >
        {rows.map((item, index) => (
          <MenuItem
            key={item.key}
            selected={index === currentRow}
            onSelect={() => {
              playBookAt(item.fileIndex, item.start);
              closeMenu();
            }}
          >
            <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
              <span className="truncate">
                {item.title || t("audiobooks.chapterNumber", { number: index + 1 })}
              </span>
              {item.durationSec ? (
                <span className="shrink-0 text-[12px] tabular-nums text-ink-subtle">
                  {clockLabel(item.durationSec)}
                </span>
              ) : null}
            </span>
          </MenuItem>
        ))}
      </DockMenu>

      <DockMenu
        anchorRef={bookmarksButton}
        open={menu === "bookmarks"}
        onClose={closeMenu}
        label={t("audiobooks.bookmarks")}
        role="dialog"
        width={340}
      >
        <BookmarkList
          bookId={book.id}
          rows={rows}
          onJump={jump}
          onAdd={() => bookmarkHere(state)}
        />
      </DockMenu>

      {nowPlaying && (
        <BookNowPlaying
          state={state}
          onClose={closeNowPlaying}
          onOpenBook={() => {
            setNowPlaying(false);
            openAudiobook(book.id);
          }}
        />
      )}
    </aside>
  );
}

function DockMenu({
  anchorRef,
  open,
  onClose,
  label,
  width = 200,
  role = "menu",
  children,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  label: string;
  width?: number;
  /** "dialog" for a panel of ordinary buttons and fields rather than menu items. */
  role?: "menu" | "dialog";
  children: ReactNode;
}) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Keyboard and gamepad users land on the chosen item, or the first one.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>(
        "[role='menuitemradio'], [role='menuitemcheckbox'], [role='menuitem']",
      );
      const chosen = menuRef.current?.querySelector<HTMLButtonElement>(
        "[role='menuitemradio'][aria-checked='true']",
      );
      const first = menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      (chosen ?? items?.[0] ?? first)?.focus({ preventScroll: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return (
    <AnchoredMenu anchorRef={anchorRef} open={open} onClose={onClose} width={width} align="center">
      <div
        ref={menuRef}
        role={role}
        aria-label={label}
        className="music-dock-overflow-menu animate-menu-in-up max-h-[60vh] overflow-y-auto"
      >
        {children}
      </div>
    </AnchoredMenu>
  );
}

function MenuItem({
  selected,
  onSelect,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span aria-hidden="true">{selected ? <MusicGlyph name="check" size={16} /> : null}</span>
      {children}
    </button>
  );
}

/** A listening switch kept on this device; voice boost and skip silence apply at once. */
function SwitchItem({ name, label }: { name: AudiobookSwitch; label: string }) {
  const on = useSyncExternalStore(subscribeAudiobookPreferences, () => audiobookSwitch(name));
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      onClick={() => {
        setAudiobookSwitch(name, !on);
        if (name === "voiceBoost" || name === "skipSilence") refreshBookFilters();
      }}
    >
      <span aria-hidden="true">{on ? <MusicGlyph name="check" size={16} /> : null}</span>
      {label}
    </button>
  );
}
