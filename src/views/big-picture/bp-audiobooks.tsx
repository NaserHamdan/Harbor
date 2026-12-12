import { useCallback, useEffect, useMemo, useState } from "react";
import { Mic, Pause, Play, Search } from "lucide-react";
import { pushBigPicture } from "@/lib/big-picture";
import { useSessionState } from "@/lib/session-state";
import { SFX } from "@/lib/sfx";
import { libriVoxLatest, libriVoxSearch } from "@/lib/audiobooks/librivox";
import {
  audiobookSummary,
  rememberAudiobook,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import { scanLocalAudiobooks, searchLocalAudiobooks } from "@/lib/audiobooks/local";
import { setShowRecordingBooks } from "@/lib/audiobooks/preferences";
import { addAudiobookLibriVox } from "@/lib/audiobooks/sources";
import { toggleBook, useBookMode } from "@/lib/audiobooks/book-mode/player";
import { useAudiobookFolders, useLocalLibrary } from "@/views/audiobooks/folders";
import {
  useContinueListening,
  useLibriVoxEnabled,
  usePagedBooks,
  useShowRecording,
} from "@/views/audiobooks/use-browse";
import { useBookDisplay } from "@/components/audiobooks/book-display";
import { BpChip, BpChipRow } from "./bp-library-chips";
import { BpEmptyState } from "./bp-empty";
import { BpGrid, BpGridScroller } from "./bp-grid";
import { BpKeyboardSheet } from "./bp-keyboard-sheet";
import { useBpT } from "./bp-i18n";
import { BP_BOOK_ACTION, BpBookCover, BpBookRow, BpBookTile } from "./bp-book-parts";

const SEARCH_DELAY_MS = 450;
const GRID_COLUMNS = "repeat(auto-fill, minmax(clamp(132px, 11.5vw, 232px), 1fr))";

function openBook(book: AudiobookSummary): void {
  rememberAudiobook(book);
  pushBigPicture({ kind: "audiobook", bookId: book.id });
}

export function BpAudiobooks() {
  const t = useBpT();
  const enabled = useLibriVoxEnabled();
  const showRecording = useShowRecording();
  const folders = useAudiobookFolders();
  const local = useLocalLibrary();
  const hasSources = enabled || folders.length > 0;
  const needsScan = folders.length > 0 && local.scannedAt === 0 && !local.scanning;
  useEffect(() => {
    if (needsScan) void scanLocalAudiobooks();
  }, [needsScan]);

  const [query, setQuery] = useSessionState("bp.audiobooks.query", "");
  const [typing, setTyping] = useState(false);
  const [term, setTerm] = useState(query.trim());
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const localBooks = useMemo(() => local.books.map(audiobookSummary), [local.books]);
  const localMatches = useMemo(
    () => (term ? searchLocalAudiobooks(local.books, term).map(audiobookSummary) : []),
    [local.books, term],
  );
  const latestLoader = useMemo(
    () =>
      enabled
        ? (offset: number, signal: AbortSignal) =>
            libriVoxLatest(offset, signal, showRecording).then((books) =>
              books.map(audiobookSummary),
            )
        : null,
    [enabled, showRecording],
  );
  const searchLoader = useMemo(
    () =>
      enabled && term
        ? (offset: number, signal: AbortSignal) =>
            libriVoxSearch(term, offset, signal).then((books) => books.map(audiobookSummary))
        : null,
    [enabled, term],
  );
  const latest = usePagedBooks(latestLoader);
  const results = usePagedBooks(searchLoader);
  const resume = useContinueListening();
  const mode = useBookMode();

  const closeKeyboard = useCallback(() => setTyping(false), []);

  if (!hasSources) {
    return (
      <div className="flex h-full flex-col bg-[var(--bp-void)] pt-[var(--bp-page-top)]">
        <BpEmptyState
          message={t("audiobooks.noSources")}
          action={t("audiobooks.addLibriVox")}
          icon="setup"
          onAction={() => addAudiobookLibriVox()}
        />
      </div>
    );
  }

  const found = term
    ? [
        ...localMatches,
        ...(results.state?.items ?? []).filter((book) => showRecording || !book.recording),
      ]
    : [];

  return (
    <div className="flex h-full flex-col bg-[var(--bp-void)] pt-[var(--bp-page-top)]">
      <BpGridScroller>
        <div className="flex flex-col gap-[var(--bp-row-gap)] px-[var(--bp-gutter)]">
          <BpChipRow>
            <BpChip
              label={query || t("audiobooks.search")}
              icon={<Search size={18} strokeWidth={2.3} aria-hidden />}
              ariaLabel={t("audiobooks.search")}
              selected={!!query}
              restoreKey="audiobooks:search"
              autofocus={!mode.book && resume.entries.length === 0 && !term}
              onSelect={() => setTyping(true)}
            />
            {enabled && (
              <BpChip
                label={t("audiobooks.showRecording")}
                icon={<Mic size={18} strokeWidth={2.3} aria-hidden />}
                selected={showRecording}
                restoreKey="audiobooks:recording"
                onSelect={() => setShowRecordingBooks(!showRecording)}
              />
            )}
          </BpChipRow>

          {mode.book && !term && <BpNowPlayingBand />}

          {term ? (
            <section>
              {found.length === 0 && (!enabled || results.state?.done) ? (
                <p className="py-[6vh] text-center text-[clamp(13.5px,1.95vh,22px)] font-medium text-ink-subtle">
                  {results.state?.error ? t("audiobooks.loadError") : t("audiobooks.noResults")}
                </p>
              ) : (
                <BpGrid columns={GRID_COLUMNS} gap="clamp(14px,1.4vw,28px)">
                  {found.map((book, index) => (
                    <BpBookTile
                      key={book.id}
                      book={book}
                      autofocus={index === 0}
                      onOpen={openBook}
                    />
                  ))}
                </BpGrid>
              )}
              {enabled && !results.state?.done && found.length > 0 && (
                <div className="flex justify-center pb-6">
                  <BpChip
                    label={t("audiobooks.showMore")}
                    restoreKey="audiobooks:more"
                    onSelect={results.more}
                  />
                </div>
              )}
            </section>
          ) : (
            <>
              <BpBookRow
                title={t("audiobooks.continue")}
                items={resume.entries.map((entry) => ({
                  book: entry.book,
                  percent: entry.progress.percent,
                }))}
                autofocusFirst={!mode.book}
                onOpen={openBook}
              />
              {folders.length > 0 && (
                <BpBookRow
                  title={t("audiobooks.yourBooks")}
                  items={
                    localBooks.length === 0 && (local.scanning || local.scannedAt === 0)
                      ? null
                      : localBooks.map((book) => ({ book }))
                  }
                  onOpen={openBook}
                />
              )}
              {enabled &&
                (latest.state?.error && latest.state.items.length === 0 ? (
                  <BpEmptyState
                    message={t("audiobooks.loadError")}
                    action={t("audiobooks.retry")}
                    onAction={latest.retry}
                  />
                ) : (
                  <BpBookRow
                    title={t("audiobooks.newest")}
                    subtitle={t("audiobooks.newestHint")}
                    items={latest.state ? latest.state.items.map((book) => ({ book })) : null}
                    onOpen={openBook}
                    onEndReached={latest.more}
                  />
                ))}
            </>
          )}
        </div>
      </BpGridScroller>
      <BpKeyboardSheet
        open={typing}
        onChar={(c) => setQuery((value) => value + c)}
        onBackspace={() => setQuery((value) => value.slice(0, -1))}
        onClear={() => setQuery("")}
        onDone={closeKeyboard}
      />
    </div>
  );
}

/** The loaded book at the top of the tab: open the full player or play and pause here. */
function BpNowPlayingBand() {
  const t = useBpT();
  const mode = useBookMode();
  const view = useBookDisplay(mode, null);
  const book = mode.book;
  if (!book) return null;
  return (
    <section data-bp-row>
      <div className="flex items-center gap-[clamp(16px,1.8vw,34px)] rounded-[var(--bp-r-md)] bg-[var(--bp-panel)] p-[clamp(14px,1.6vw,28px)]">
        <BpBookCover book={book} className="w-[clamp(92px,12vh,150px)] shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-[clamp(3px,0.5vh,8px)]">
          <span className="text-[clamp(11px,1.45vh,16px)] font-semibold uppercase tracking-[0.14em] text-ink-subtle">
            {t("audiobooks.nowPlaying")}
          </span>
          <span className="truncate text-[clamp(16px,2.4vh,30px)] font-bold text-ink">
            {book.title}
          </span>
          <span className="truncate text-[clamp(12.5px,1.75vh,20px)] text-ink-muted">
            {view.chapterTitle}
          </span>
          <span className="mt-[clamp(4px,0.6vh,10px)] block h-[5px] w-full max-w-[520px] overflow-hidden rounded-full bg-[var(--bp-edge)]">
            <span className="block h-full rounded-full bg-ink" style={{ width: view.percent }} />
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-[clamp(8px,0.8vw,16px)]">
          <button
            type="button"
            data-bp-focusable
            data-bp-autofocus="true"
            data-bp-restore-key="audiobooks:now-playing"
            onClick={() => {
              SFX.click();
              pushBigPicture({ kind: "audiobook-playing" });
            }}
            className={BP_BOOK_ACTION}
          >
            {t("audiobooks.openNowPlaying")}
          </button>
          <button
            type="button"
            data-bp-focusable
            data-bp-restore-key="audiobooks:toggle"
            aria-label={view.playing ? t("audiobooks.pause") : t("audiobooks.play")}
            onClick={() => {
              SFX.click();
              toggleBook();
            }}
            className={BP_BOOK_ACTION}
          >
            {view.playing ? (
              <Pause size={20} fill="currentColor" aria-hidden />
            ) : (
              <Play size={20} fill="currentColor" aria-hidden />
            )}
          </button>
        </div>
      </div>
    </section>
  );
}
