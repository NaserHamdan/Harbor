import { useEffect, useState, type CSSProperties } from "react";
import { Headphones } from "lucide-react";
import { CoverImg } from "@/components/cover-img";
import { Row } from "@/components/row";
import { useT } from "@/lib/i18n";
import {
  durationParts,
  readRememberedAudiobooks,
  subscribeRememberedAudiobooks,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import {
  readBookProgressMap,
  subscribeBookProgress,
  type BookProgressMap,
} from "@/lib/audiobooks/progress";

type Translate = ReturnType<typeof useT>;

export function useBookProgressMap(): BookProgressMap {
  const [map, setMap] = useState(() => readBookProgressMap());
  useEffect(() => {
    const refresh = () => setMap(readBookProgressMap());
    refresh();
    return subscribeBookProgress(refresh);
  }, []);
  return map;
}

export function useRememberedAudiobooks(): AudiobookSummary[] {
  const [list, setList] = useState(() => readRememberedAudiobooks());
  useEffect(() => {
    const refresh = () => setList(readRememberedAudiobooks());
    refresh();
    return subscribeRememberedAudiobooks(refresh);
  }, []);
  return list;
}

/** A length as "3 h 12 min" or "42 min". */
export function formatLength(t: Translate, seconds: number): string {
  const { hours, minutes } = durationParts(seconds);
  return hours > 0
    ? t("audiobooks.hoursMinutes", { hours, minutes })
    : t("audiobooks.minutes", { minutes: Math.max(1, minutes) });
}

/** A playback clock as 4:05 or 1:02:09. */
export function clockLabel(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = String(whole % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
}

export function AudiobookCover({
  book,
  className = "",
}: {
  book: Pick<AudiobookSummary, "cover" | "coverThumb" | "title">;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = book.cover || book.coverThumb;
  return (
    <span
      className={`relative block aspect-square overflow-hidden rounded-xl bg-elevated ring-1 ring-inset ring-edge-soft ${className}`}
    >
      {src && !failed ? (
        <CoverImg
          src={src}
          alt=""
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      ) : (
        <span className="absolute inset-0 grid place-items-center text-ink-subtle">
          <Headphones size={32} strokeWidth={1.6} aria-hidden="true" />
        </span>
      )}
    </span>
  );
}

export function AudiobookCard({
  book,
  percent,
  onOpen,
}: {
  book: AudiobookSummary;
  /** 0 to 1 when the book has been started. */
  percent?: number;
  onOpen: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  const meta = [
    book.recording ? t("audiobooks.recording") : null,
    book.durationSec ? formatLength(t, book.durationSec) : null,
    book.chapterCount ? t("audiobooks.chapterCount", { count: book.chapterCount }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      onClick={() => onOpen(book)}
      className="group flex w-full min-w-0 flex-col gap-2 text-start"
    >
      <span className="relative block transition-transform duration-200 ease-out group-hover:-translate-y-0.5">
        <AudiobookCover book={book} />
        {percent !== undefined && (
          <span className="absolute inset-x-2 bottom-2 h-1 overflow-hidden rounded-full bg-black/45">
            <span
              className="block h-full rounded-full bg-accent"
              style={{ width: `${Math.round(Math.min(1, Math.max(0, percent)) * 100)}%` }}
            />
          </span>
        )}
      </span>
      <span className="line-clamp-2 min-h-9 text-[13px] font-medium leading-snug text-ink">
        {book.title}
      </span>
      {book.authors.length > 0 && (
        <span className="-mt-1 line-clamp-1 text-[12px] leading-snug text-ink-muted">
          {book.authors.slice(0, 2).join(", ")}
        </span>
      )}
      {meta && <span className="text-[11.5px] text-ink-subtle">{meta}</span>}
    </button>
  );
}

export function AudiobookRail({
  title,
  subtitle,
  scrollKey,
  items,
  onOpen,
  onEndReached,
}: {
  title: string;
  subtitle?: string;
  scrollKey: string;
  /** null while loading. */
  items: { book: AudiobookSummary; percent?: number }[] | null;
  onOpen: (book: AudiobookSummary) => void;
  onEndReached?: () => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-[20px] font-semibold tracking-tight text-ink">{title}</h2>
        {subtitle && <p className="text-[13px] text-ink-subtle">{subtitle}</p>}
      </div>
      <Row min={156} shape="square" scrollKey={scrollKey} onEndReached={onEndReached}>
        {items === null
          ? Array.from({ length: 8 }, (_, index) => (
              <div
                key={index}
                className="harbor-shimmer relative aspect-square"
                style={{ "--ai-delay": `${index * 80}ms`, borderRadius: 12 } as CSSProperties}
              />
            ))
          : items.map(({ book, percent }) => (
              <AudiobookCard key={book.id} book={book} percent={percent} onOpen={onOpen} />
            ))}
      </Row>
    </section>
  );
}
