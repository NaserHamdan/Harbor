import { useEffect, useRef, useState, type ReactNode } from "react";
import { Headphones } from "lucide-react";
import { SFX } from "@/lib/sfx";
import type { AudiobookSummary } from "@/lib/audiobooks/library";
import { BP_ACTION_RING, BP_ACTION_SOLID } from "./bp-action-style";
import { BP_ROW_TITLE } from "./bp-row-header";

/** Tiles left in a row when it asks for its next page. */
const NEAR_END = 4;

const TILE_WIDTH = "clamp(132px, 11.5vw, 232px)";

/** The house primary action: solid ink plate on focus. */
export const BP_BOOK_ACTION = `flex h-[clamp(48px,5.6vh,66px)] shrink-0 items-center gap-[clamp(7px,0.6vw,12px)] px-[clamp(20px,1.8vw,36px)] text-[clamp(13.5px,1.9vh,22px)] ${BP_ACTION_SOLID} ${BP_ACTION_RING}`;

/** A square cover, or a headphones plate when the book has none. */
export function BpBookCover({
  book,
  className = "",
}: {
  book: Pick<AudiobookSummary, "cover" | "coverThumb">;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = book.cover || book.coverThumb;
  return (
    <span
      className={`relative block aspect-square overflow-hidden rounded-[var(--bp-r-xs)] bg-[var(--bp-panel)] ${className}`}
    >
      {src && !failed ? (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          loading="lazy"
          onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-ink-subtle">
          <Headphones size={40} strokeWidth={1.6} aria-hidden="true" />
        </span>
      )}
    </span>
  );
}

export function BpBookTile({
  book,
  percent,
  autofocus,
  onOpen,
}: {
  book: AudiobookSummary;
  /** 0 to 1 once the book has been started. */
  percent?: number;
  autofocus?: boolean;
  onOpen: (book: AudiobookSummary) => void;
}) {
  return (
    <div
      className="flex shrink-0 flex-col gap-[clamp(6px,0.8vh,12px)]"
      style={{ width: TILE_WIDTH }}
    >
      <button
        type="button"
        data-bp-focusable
        data-bp-tile="poster"
        data-bp-autofocus={autofocus ? "true" : undefined}
        data-bp-restore-key={`audiobook:${book.id}`}
        aria-label={book.title}
        onClick={() => {
          SFX.click();
          onOpen(book);
        }}
        className="relative block aspect-square w-full overflow-hidden rounded-[var(--bp-r-xs)]"
      >
        <BpBookCover book={book} className="h-full w-full" />
        {percent !== undefined && (
          <span className="absolute inset-x-[8%] bottom-[7%] h-[5px] overflow-hidden rounded-full bg-black/55">
            <span
              className="block h-full rounded-full bg-[var(--bp-touch)]"
              style={{ width: `${Math.round(Math.min(1, Math.max(0, percent)) * 100)}%` }}
            />
          </span>
        )}
      </button>
      <span className="line-clamp-2 text-[clamp(12px,1.6vh,18px)] font-semibold leading-tight text-ink">
        {book.title}
      </span>
      {book.authors.length > 0 && (
        <span className="-mt-[2px] line-clamp-1 text-[clamp(11px,1.45vh,16px)] text-ink-subtle">
          {book.authors.slice(0, 2).join(", ")}
        </span>
      )}
    </div>
  );
}

function BpTileSkeleton() {
  return (
    <div
      aria-hidden
      className="aspect-square shrink-0 rounded-[var(--bp-r-xs)] bg-[var(--bp-panel)] opacity-60"
      style={{ width: TILE_WIDTH }}
    />
  );
}

/**
 * A titled row of book tiles. `items` is null while it loads; `onEndReached` runs when the
 * ring comes within a few tiles of the end, so a long feed pages in as the remote walks it.
 */
export function BpBookRow({
  title,
  subtitle,
  items,
  autofocusFirst,
  onOpen,
  onEndReached,
}: {
  title: string;
  subtitle?: string;
  items: { book: AudiobookSummary; percent?: number }[] | null;
  autofocusFirst?: boolean;
  onOpen: (book: AudiobookSummary) => void;
  onEndReached?: () => void;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const count = items?.length ?? 0;
  useEffect(() => {
    const track = trackRef.current;
    if (!track || !onEndReached) return;
    const onFocus = (event: FocusEvent) => {
      const cell = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        "[data-bp-focusable]",
      );
      if (!cell) return;
      const cells = [...track.querySelectorAll<HTMLElement>("[data-bp-focusable]")];
      if (cells.indexOf(cell) >= cells.length - NEAR_END) onEndReached();
    };
    track.addEventListener("focusin", onFocus);
    return () => track.removeEventListener("focusin", onFocus);
  }, [onEndReached, count]);

  if (items && items.length === 0) return null;
  return (
    <section data-bp-row data-bp-row-key={title} className="relative">
      <div className="mb-[clamp(4px,0.5vh,10px)] flex flex-col">
        <h2 className={BP_ROW_TITLE}>{title}</h2>
        {subtitle && <p className="text-[clamp(11px,1.5vh,17px)] text-ink-subtle">{subtitle}</p>}
      </div>
      <div
        ref={trackRef}
        data-bp-scroll-x
        className="flex items-start gap-[var(--bp-track-gap)] overflow-x-auto px-[14px] -mx-[14px] pb-[clamp(14px,2vh,30px)] pt-[clamp(12px,1.5vh,24px)] [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {items === null
          ? Array.from({ length: 8 }, (_, index) => <BpTileSkeleton key={index} />)
          : items.map(({ book, percent }, index) => (
              <BpBookTile
                key={book.id}
                book={book}
                percent={percent}
                autofocus={autofocusFirst && index === 0}
                onOpen={onOpen}
              />
            ))}
      </div>
    </section>
  );
}

/** A focusable round transport button: the play button is `big`. */
export function BpRoundButton({
  label,
  big,
  disabled,
  autofocus,
  onPress,
  children,
}: {
  label: string;
  big?: boolean;
  disabled?: boolean;
  autofocus?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-bp-focusable
      data-bp-chip
      data-bp-disabled={disabled ? "true" : undefined}
      data-bp-autofocus={autofocus ? "true" : undefined}
      aria-disabled={disabled || undefined}
      aria-label={label}
      title={label}
      onClick={() => {
        if (disabled) return;
        SFX.click();
        onPress();
      }}
      className={`grid shrink-0 place-items-center rounded-full border transition-colors duration-[var(--bp-dur-fast)] ${
        big
          ? "size-[clamp(68px,9vh,112px)] border-transparent bg-[var(--bp-on)] text-ink"
          : "size-[clamp(52px,6.6vh,82px)] border-[var(--bp-edge)] text-ink"
      } ${disabled ? "opacity-45" : ""}`}
    >
      {children}
    </button>
  );
}

/** One focusable line in a list: chapters, bookmarks. */
export function BpListRow({
  current,
  autofocus,
  restoreKey,
  onPress,
  children,
}: {
  current?: boolean;
  autofocus?: boolean;
  restoreKey?: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-bp-focusable
      data-bp-chip
      data-bp-autofocus={autofocus ? "true" : undefined}
      data-bp-restore-key={restoreKey}
      aria-current={current ? "true" : undefined}
      onClick={() => {
        SFX.click();
        onPress();
      }}
      className={`grid min-h-[clamp(52px,6.2vh,76px)] w-full grid-cols-[clamp(32px,3vw,52px)_1fr_auto] items-center gap-[clamp(10px,1vw,18px)] rounded-[var(--bp-r-sm)] px-[clamp(14px,1.2vw,24px)] text-start text-[clamp(13.5px,1.9vh,22px)] font-semibold transition-colors duration-[var(--bp-dur-fast)] ${
        current ? "bg-[var(--bp-on)] text-ink" : "text-ink"
      }`}
    >
      {children}
    </button>
  );
}
