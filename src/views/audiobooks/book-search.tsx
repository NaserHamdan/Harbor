import { useEffect, useMemo, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { useT } from "@/lib/i18n";
import { chapterList } from "@/lib/audiobooks/book-mode/chapters";
import { BOOK_SEARCH_MIN_LENGTH, searchBook } from "@/lib/audiobooks/book-search";
import { loadReadAlong, type ReadAlong } from "@/lib/audiobooks/read-along";
import type { Audiobook } from "@/lib/audiobooks/types";
import { clockLabel } from "./shared";

type Load =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; text: ReadAlong }
  | { status: "error" };

const SEARCH_DELAY_MS = 250;

/**
 * Searches the Gutenberg text a LibriVox recording was read from and jumps to the
 * matching spot. Times are estimated from where the passage falls in its chapter.
 */
export function BookSearch({
  book,
  onJump,
}: {
  book: Audiobook;
  onJump: (chapterIndex: number, offset: number) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [settled, setSettled] = useState("");
  const [load, setLoad] = useState<Load>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);
  const wanted = settled.trim().length >= BOOK_SEARCH_MIN_LENGTH;

  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(query), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setLoad({ status: "idle" });
  }, [book]);

  // The text loads on the first real query, not when the page opens.
  const needsLoad = wanted && load.status === "idle";
  useEffect(() => {
    if (!needsLoad) return;
    let live = true;
    setLoad({ status: "loading" });
    loadReadAlong(book)
      .then((text) => live && setLoad(text ? { status: "ready", text } : { status: "error" }))
      .catch(() => live && setLoad({ status: "error" }));
    return () => {
      live = false;
    };
  }, [book, needsLoad, attempt]);

  const chapters = useMemo(() => chapterList(book), [book]);
  const result = useMemo(
    () =>
      load.status === "ready" && wanted
        ? searchBook(
            load.text,
            chapters.map((chapter) => chapter.durationSec),
            settled,
          )
        : null,
    [load, wanted, chapters, settled],
  );

  return (
    <section
      data-audiobooks-book-search
      data-tv-nav-zone="audiobooks-book-search"
      className="flex flex-col gap-3"
    >
      <label className="flex h-12 w-full max-w-md items-center gap-3 rounded-2xl border border-edge-soft bg-elevated/45 px-4 text-ink-muted focus-within:border-edge focus-within:bg-elevated/70">
        <Search size={18} aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("audiobooks.searchInBook")}
          aria-label={t("audiobooks.searchInBook")}
          className="min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-subtle"
        />
        {wanted && load.status === "loading" && (
          <Loader2
            size={16}
            className="shrink-0 animate-spin text-ink-subtle motion-reduce:animate-none"
          />
        )}
      </label>

      {wanted && load.status === "error" && (
        <div className="flex items-center gap-3 text-[13px] text-ink-muted">
          <span>{t("audiobooks.readAlongError")}</span>
          <button
            type="button"
            onClick={() => {
              setLoad({ status: "idle" });
              setAttempt((value) => value + 1);
            }}
            className="rounded-lg border border-edge-soft bg-elevated/40 px-3 py-1.5 text-ink transition-colors hover:bg-elevated/70"
          >
            {t("audiobooks.retry")}
          </button>
        </div>
      )}

      {result && (
        <div className="flex flex-col gap-2">
          <p className="text-[12.5px] text-ink-subtle">
            {result.total === 0
              ? t("audiobooks.searchInBookNone")
              : result.total > result.hits.length
                ? t("audiobooks.searchInBookFirst", {
                    count: result.hits.length,
                    total: result.total,
                  })
                : t("audiobooks.searchInBookCount", { count: result.total })}
            {result.total > 0 && ` ${t("audiobooks.searchInBookEstimate")}`}
          </p>
          {result.hits.length > 0 && (
            <ol className="flex max-h-[420px] flex-col overflow-y-auto">
              {result.hits.map((hit, index) => {
                const chapter = chapters[hit.chapterIndex];
                const title =
                  chapter?.title ||
                  t("audiobooks.chapterNumber", { number: hit.chapterIndex + 1 });
                return (
                  <li key={`${hit.chapterIndex}:${index}`}>
                    <button
                      type="button"
                      onClick={() => onJump(hit.chapterIndex, hit.offset)}
                      aria-label={t("audiobooks.searchInBookPlay", {
                        chapter: title,
                        time: clockLabel(hit.offset),
                      })}
                      className="flex w-full flex-col gap-1 rounded-xl px-3 py-2.5 text-start transition-colors hover:bg-elevated/60"
                    >
                      <span className="flex items-center gap-2 text-[12.5px] text-ink-subtle">
                        <span className="min-w-0 truncate">{title}</span>
                        <span className="shrink-0 tabular-nums">~{clockLabel(hit.offset)}</span>
                      </span>
                      <span className="text-[14px] leading-relaxed text-ink-muted">
                        {hit.before}
                        <mark className="rounded bg-accent/25 px-0.5 text-ink">{hit.match}</mark>
                        {hit.after}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}
    </section>
  );
}
