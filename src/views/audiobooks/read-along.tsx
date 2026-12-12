import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, ChevronLeft, ChevronRight, Loader2, LocateFixed, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useView } from "@/lib/view";
import { listEBookSources } from "@/lib/ebook/sources";
import { loadReadAlong, type ReadAlong } from "@/lib/audiobooks/read-along";
import type { Audiobook } from "@/lib/audiobooks/types";

type Load = { status: "loading" } | { status: "ready"; text: ReadAlong } | { status: "error" };

/**
 * The book's Gutenberg text beside its chapter list. It follows the chapter being listened
 * to until the reader turns pages by hand, then waits for "Follow the narration".
 */
export function ReadAlongPanel({
  book,
  chapterIndex,
  onClose,
}: {
  book: Audiobook;
  /** The recording's chapter (play order) the listener is on, or -1 for none yet. */
  chapterIndex: number;
  onClose: () => void;
}) {
  const t = useT();
  const { openEBook } = useView();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [follow, setFollow] = useState(true);
  const [manual, setManual] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    setLoad({ status: "loading" });
    loadReadAlong(book)
      .then((text) => live && setLoad(text ? { status: "ready", text } : { status: "error" }))
      .catch(() => live && setLoad({ status: "error" }));
    return () => {
      live = false;
    };
  }, [book, attempt]);

  const text = load.status === "ready" ? load.text : null;
  const matched = useMemo(
    () => (text && chapterIndex >= 0 ? (text.sections[chapterIndex] ?? []) : []),
    [text, chapterIndex],
  );
  const shown = useMemo(
    () => (follow && matched.length ? matched : text?.chapters.length ? [manual] : []),
    [follow, matched, manual, text],
  );
  const first = shown[0] ?? 0;

  // Turning pages starts from what is on screen, so following and paging hand over cleanly.
  useEffect(() => {
    if (follow && matched.length) setManual(matched[0]);
  }, [follow, matched]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [shown]);

  const paragraphs = useMemo(
    () =>
      text
        ? shown.map((index) => ({
            index,
            title: text.chapters[index]?.title ?? "",
            blocks: text
              .text(index)
              .split(/\n{2,}/)
              .filter(Boolean),
          }))
        : [],
    [text, shown],
  );

  const turn = (step: number) => {
    if (!text) return;
    const from = step > 0 ? (shown.at(-1) ?? 0) : first;
    setManual(Math.min(text.chapters.length - 1, Math.max(0, from + step)));
    setFollow(false);
  };

  const ebookSource = listEBookSources().find((source) => source.kind === "gutendex");

  return (
    <aside
      data-audiobooks-read-along
      data-tv-nav-zone="audiobooks-read-along"
      aria-label={t("audiobooks.readAlong")}
      className="sticky top-6 flex max-h-[calc(100vh-8rem)] min-w-0 flex-col overflow-hidden rounded-2xl border border-edge-soft bg-elevated/30"
    >
      <header className="flex items-center gap-2 border-b border-edge-soft px-4 py-3">
        <BookOpen size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-[13px] text-ink-muted">
          {t("audiobooks.readAlongSource")}
        </span>
        {text && (
          <>
            <button
              type="button"
              onClick={() => turn(-1)}
              disabled={first <= 0}
              aria-label={t("audiobooks.readAlongPrevious")}
              className="grid size-8 place-items-center rounded-full text-ink transition-colors hover:bg-elevated/70 disabled:opacity-40"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => turn(1)}
              disabled={(shown.at(-1) ?? 0) >= text.chapters.length - 1}
              aria-label={t("audiobooks.readAlongNext")}
              className="grid size-8 place-items-center rounded-full text-ink transition-colors hover:bg-elevated/70 disabled:opacity-40"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label={t("audiobooks.readAlongClose")}
          className="grid size-8 place-items-center rounded-full text-ink transition-colors hover:bg-elevated/70"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      {text && (!follow || !matched.length) && (
        <div className="flex flex-wrap items-center gap-3 border-b border-edge-soft px-4 py-2.5 text-[12.5px] text-ink-muted">
          {chapterIndex >= 0 && !matched.length && <span>{t("audiobooks.readAlongNoMatch")}</span>}
          {!follow && matched.length > 0 && (
            <button
              type="button"
              onClick={() => setFollow(true)}
              className="flex items-center gap-1.5 rounded-full border border-edge-soft px-3 py-1 text-ink transition-colors hover:bg-elevated/70"
            >
              <LocateFixed size={14} aria-hidden="true" />
              {t("audiobooks.readAlongFollow")}
            </button>
          )}
        </div>
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {load.status === "loading" && (
          <Loader2 size={20} className="animate-spin text-ink-subtle motion-reduce:animate-none" />
        )}
        {load.status === "error" && (
          <div className="flex flex-col items-start gap-3">
            <p className="text-[14px] text-ink-muted">{t("audiobooks.readAlongError")}</p>
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="rounded-lg border border-edge-soft bg-elevated/40 px-4 py-2 text-[13px] text-ink transition-colors hover:bg-elevated/70"
            >
              {t("audiobooks.retry")}
            </button>
          </div>
        )}
        {text && !text.chapters.length && (
          <p className="text-[14px] text-ink-muted">{t("audiobooks.readAlongError")}</p>
        )}
        {paragraphs.map((chapter) => (
          <article key={chapter.index} className="mb-8 max-w-[70ch]">
            <h3 className="mb-4 text-[17px] font-semibold tracking-tight text-ink">
              {chapter.title}
            </h3>
            {chapter.blocks.map((block, index) => (
              <p
                key={index}
                className="mb-3 whitespace-pre-line text-[15px] leading-relaxed text-ink"
              >
                {block}
              </p>
            ))}
          </article>
        ))}
        {text && ebookSource && (
          <button
            type="button"
            onClick={() =>
              openEBook(
                `source:${encodeURIComponent(ebookSource.id)}:${encodeURIComponent(text.gutenbergId)}`,
              )
            }
            className="text-[13px] font-medium text-ink underline-offset-2 hover:underline"
          >
            {t("audiobooks.readAlongOpenEbook")}
          </button>
        )}
      </div>
    </aside>
  );
}
