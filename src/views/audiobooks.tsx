import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { FolderOpen, Loader2, Mic, Search } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useScrollMemory, useView } from "@/lib/view";
import { useSessionState } from "@/lib/session-state";
import { LIBRIVOX_PAGE_SIZE, libriVoxLatest, libriVoxSearch } from "@/lib/audiobooks/librivox";
import {
  audiobookSummary,
  continueListening,
  loadAudiobook,
  rememberAudiobook,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import {
  addAudiobookLibriVox,
  hasAudiobookLibriVox,
  subscribeAudiobookSources,
} from "@/lib/audiobooks/sources";
import { scanLocalAudiobooks, searchLocalAudiobooks } from "@/lib/audiobooks/local";
import {
  setShowRecordingBooks,
  showRecordingBooks,
  subscribeAudiobookPreferences,
} from "@/lib/audiobooks/preferences";
import { audiobookServerProvider } from "@/lib/audiobooks/server-providers";
import { pullServerProgress } from "@/lib/audiobooks/server-sync";
import { syncAudiobookCollections } from "@/lib/audiobooks/collection-sync";
import { groupSeries } from "@/lib/audiobooks/series";
import type {
  AudiobookServer,
  AudiobookServerLibrary,
  AudiobookServerSeries,
} from "@/lib/audiobooks/servers";
import { AudiobookPage } from "./audiobooks/book";
import {
  AudiobookFolders,
  pickAudiobookFolder,
  useAudiobookFolders,
  useLocalLibrary,
} from "./audiobooks/folders";
import {
  AudiobookCard,
  AudiobookRail,
  useBookProgressMap,
  useRememberedAudiobooks,
} from "./audiobooks/shared";
import { useAudiobookServers } from "./audiobooks/servers";
import {
  ShelfPage,
  ShelfRail,
  useAudiobookCollections,
  type AudiobookShelf,
} from "./audiobooks/shelves";
import { ListeningStatsCard } from "./audiobooks/stats-card";

const SEARCH_DELAY_MS = 350;
/** Positions synced from another device are looked up at most this many at a time. */
const MISSING_LOOKUPS = 8;

type Paged = { items: AudiobookSummary[]; done: boolean; error: boolean };

function usePagedBooks(
  load: ((offset: number, signal: AbortSignal) => Promise<AudiobookSummary[]>) | null,
) {
  const [state, setState] = useState<Paged | null>(null);
  const [loading, setLoading] = useState(false);
  const items = useRef<AudiobookSummary[]>([]);
  const controller = useRef<AbortController | null>(null);

  const fetchPage = useCallback(
    (reset: boolean) => {
      if (!load || (controller.current && !reset)) return;
      controller.current?.abort();
      const abort = new AbortController();
      controller.current = abort;
      if (reset) {
        items.current = [];
        setState(null);
      }
      setLoading(true);
      load(items.current.length, abort.signal)
        .then((page) => {
          if (abort.signal.aborted) return;
          const seen = new Set(items.current.map((book) => book.id));
          items.current = [...items.current, ...page.filter((book) => !seen.has(book.id))];
          setState({
            items: items.current,
            done: page.length < LIBRIVOX_PAGE_SIZE,
            error: false,
          });
        })
        .catch(() => {
          if (!abort.signal.aborted) setState({ items: items.current, done: true, error: true });
        })
        .finally(() => {
          if (controller.current !== abort) return;
          controller.current = null;
          setLoading(false);
        });
    },
    [load],
  );

  useEffect(() => {
    fetchPage(true);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [fetchPage]);

  const done = !state || state.done;
  const more = useCallback(() => {
    if (!done) fetchPage(false);
  }, [fetchPage, done]);
  const retry = useCallback(() => fetchPage(true), [fetchPage]);
  return { state, loading, more, retry };
}

function useLibriVoxEnabled(): boolean {
  const [enabled, setEnabled] = useState(hasAudiobookLibriVox);
  useEffect(() => subscribeAudiobookSources(() => setEnabled(hasAudiobookLibriVox())), []);
  return enabled;
}

function useShowRecording(): boolean {
  const [show, setShow] = useState(showRecordingBooks);
  useEffect(() => subscribeAudiobookPreferences(() => setShow(showRecordingBooks())), []);
  return show;
}

export function AudiobooksView() {
  const t = useT();
  const { audiobookId, openAudiobook, topKind } = useView();
  const browsing = !audiobookId && topKind === "audiobooks";
  const scrollRef = useRef<HTMLElement | null>(null);
  useScrollMemory("audiobooks", scrollRef, !audiobookId);
  const enabled = useLibriVoxEnabled();
  const showRecording = useShowRecording();
  const folders = useAudiobookFolders();
  const local = useLocalLibrary();
  const servers = useAudiobookServers();
  const liveServers = useMemo(() => servers.filter((server) => !server.signedOut), [servers]);
  const [showFolders, setShowFolders] = useSessionState("audiobooks.showFolders", false);
  const hasSources = enabled || folders.length > 0 || servers.length > 0;
  // The folders panel opens by itself when it has something to report.
  const foldersOpen =
    showFolders ||
    servers.some((server) => server.signedOut) ||
    !!local.error ||
    local.missingFolders.length > 0 ||
    (!enabled && servers.length === 0 && local.scannedAt > 0 && local.books.length === 0);
  // Folders are read once a session when the screen first shows; unchanged files come
  // from the native cache, and adding or removing a folder rescans by itself.
  const needsScan = browsing && folders.length > 0 && local.scannedAt === 0 && !local.scanning;
  useEffect(() => {
    if (needsScan) void scanLocalAudiobooks();
  }, [needsScan]);
  // Positions another device saved on the listener's server, at most every few minutes.
  const serverKey = liveServers.map((server) => server.id).join("|");
  useEffect(() => {
    if (!browsing || !serverKey) return;
    void pullServerProgress().then((books) => books.forEach((book) => rememberAudiobook(book)));
    void syncAudiobookCollections();
  }, [browsing, serverKey]);
  const [shelf, setShelf] = useSessionState<AudiobookShelf | null>("audiobooks.shelf", null);
  const closeShelf = useCallback(() => setShelf(null), [setShelf]);
  const collections = useAudiobookCollections();
  const [query, setQuery] = useSessionState("audiobooks.query", "");
  const [term, setTerm] = useState(query.trim());
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const localBooks = useMemo(() => local.books.map(audiobookSummary), [local.books]);
  const localSeries = useMemo(() => groupSeries(localBooks), [localBooks]);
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

  const progress = useBookProgressMap();
  const remembered = useRememberedAudiobooks();
  const resume = useMemo(() => continueListening(progress, remembered), [progress, remembered]);
  const knownBooks = useMemo(() => [...localBooks, ...remembered], [localBooks, remembered]);
  const missingKey = resume.missing.slice(0, MISSING_LOOKUPS).join("|");
  useEffect(() => {
    if (!missingKey) return;
    for (const id of missingKey.split("|"))
      void loadAudiobook(id)
        .then((book) => book && rememberAudiobook(book))
        .catch(() => {});
  }, [missingKey]);

  const open = useCallback(
    (book: AudiobookSummary) => {
      rememberAudiobook(book);
      openAudiobook(book.id);
    },
    [openAudiobook],
  );
  // From a book page, a series opens as a page of its own above it, so Back returns there.
  const openShelf = useCallback(
    (next: AudiobookShelf) => {
      setShelf(next);
      if (audiobookId) openAudiobook();
    },
    [audiobookId, openAudiobook, setShelf],
  );

  return (
    <>
      <main
        ref={scrollRef}
        data-audiobooks-page
        hidden={!!audiobookId}
        className="flex-1 overflow-y-auto overflow-x-hidden bg-canvas pb-20"
      >
        <div className="flex w-full flex-col gap-9 px-12 pt-24">
          <header className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-[30px] font-semibold tracking-tight text-ink">
                {t("audiobooks.title")}
              </h1>
              <p className="text-[13.5px] text-ink-subtle">{t("audiobooks.subtitle")}</p>
            </div>
            {hasSources && (
              <div className="flex w-full max-w-md items-center gap-2">
                <label className="flex h-12 w-full max-w-sm items-center gap-3 rounded-2xl border border-edge-soft bg-elevated/45 px-4 text-ink-muted focus-within:border-edge focus-within:bg-elevated/70">
                  <Search size={18} aria-hidden="true" />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder={t("audiobooks.search")}
                    aria-label={t("audiobooks.search")}
                    className="min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-subtle"
                  />
                </label>
                {enabled && (
                  <button
                    type="button"
                    onClick={() => setShowRecordingBooks(!showRecording)}
                    aria-pressed={showRecording}
                    aria-label={t("audiobooks.showRecording")}
                    title={t("audiobooks.showRecording")}
                    className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-edge-soft transition-colors hover:bg-elevated/70 ${showRecording ? "bg-elevated/70 text-ink" : "bg-elevated/45 text-ink-muted"}`}
                  >
                    <Mic size={18} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowFolders((open) => !open)}
                  aria-expanded={foldersOpen}
                  aria-label={t("audiobooks.folders")}
                  title={t("audiobooks.folders")}
                  className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-edge-soft transition-colors hover:bg-elevated/70 ${foldersOpen ? "bg-elevated/70 text-ink" : "bg-elevated/45 text-ink-muted"}`}
                >
                  <FolderOpen size={18} aria-hidden="true" />
                </button>
              </div>
            )}
          </header>

          {(hasSources || showFolders) && foldersOpen && (
            <AudiobookFolders folders={folders} servers={servers} />
          )}

          {!hasSources ? (
            <section className="flex flex-col items-start gap-3 rounded-2xl border border-edge-soft bg-elevated/40 px-6 py-5">
              <p className="text-[14px] text-ink">{t("audiobooks.noSources")}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => addAudiobookLibriVox()}
                  className="rounded-lg bg-ink px-4 py-2 text-[13px] font-semibold text-canvas"
                >
                  {t("audiobooks.addLibriVox")}
                </button>
                <button
                  type="button"
                  onClick={() => void pickAudiobookFolder().catch(() => {})}
                  className="rounded-lg border border-edge-soft bg-elevated/40 px-4 py-2 text-[13px] text-ink transition-colors hover:bg-elevated/70"
                >
                  {t("audiobooks.addFolder")}
                </button>
                <button
                  type="button"
                  onClick={() => setShowFolders(true)}
                  className="rounded-lg border border-edge-soft bg-elevated/40 px-4 py-2 text-[13px] text-ink transition-colors hover:bg-elevated/70"
                >
                  {t("audiobooks.serverAdd")}
                </button>
              </div>
            </section>
          ) : term ? (
            <>
              {localMatches.length > 0 && (
                <BookGrid title={t("audiobooks.yourBooks")} books={localMatches} onOpen={open} />
              )}
              {liveServers.map((server) => (
                <ServerSearch key={server.id} server={server} term={term} onOpen={open} />
              ))}
              {enabled ? (
                <SearchResults
                  term={term}
                  paged={results}
                  showRecording={showRecording}
                  onOpen={open}
                  active={browsing}
                />
              ) : (
                localMatches.length === 0 &&
                liveServers.length === 0 &&
                !local.scanning && (
                  <p className="py-10 text-center text-[14px] text-ink-muted">
                    {t("audiobooks.noResults")}
                  </p>
                )
              )}
            </>
          ) : (
            <>
              {resume.entries.length > 0 && (
                <AudiobookRail
                  title={t("audiobooks.continue")}
                  scrollKey="audiobooks:continue"
                  items={resume.entries.map((entry) => ({
                    book: entry.book,
                    percent: entry.progress.percent,
                  }))}
                  onOpen={open}
                />
              )}
              {collections.length > 0 && (
                <ShelfRail
                  title={t("audiobooks.collections")}
                  scrollKey="audiobooks:collections"
                  shelves={collections.map((collection) => ({
                    key: collection.id,
                    name: collection.name,
                    books: collection.books,
                  }))}
                  onOpen={(id) => setShelf({ kind: "collection", id })}
                />
              )}
              <ListeningStatsCard books={knownBooks} />
              {folders.length > 0 && (localBooks.length > 0 || local.scannedAt === 0) && (
                <AudiobookRail
                  title={t("audiobooks.yourBooks")}
                  scrollKey="audiobooks:local"
                  items={
                    localBooks.length === 0 && (local.scanning || local.scannedAt === 0)
                      ? null
                      : localBooks.map((book) => ({ book }))
                  }
                  onOpen={open}
                />
              )}
              {localSeries.length > 0 && (
                <ShelfRail
                  title={t("audiobooks.seriesInFolders")}
                  scrollKey="audiobooks:local-series"
                  shelves={localSeries.map((entry) => ({
                    key: entry.key,
                    name: entry.name,
                    books: entry.books.map((item) => item.book),
                  }))}
                  onOpen={(key) => {
                    const found = localSeries.find((entry) => entry.key === key);
                    if (found) setShelf({ kind: "series", name: found.name });
                  }}
                />
              )}
              {liveServers.map((server) => (
                <ServerLibraries
                  key={server.id}
                  server={server}
                  onOpen={open}
                  onOpenShelf={setShelf}
                />
              ))}
              {!enabled ? null : latest.state?.error && latest.state.items.length === 0 ? (
                <LoadError onRetry={latest.retry} />
              ) : (
                <AudiobookRail
                  title={t("audiobooks.newest")}
                  subtitle={t("audiobooks.newestHint")}
                  scrollKey="audiobooks:newest"
                  items={latest.state ? latest.state.items.map((book) => ({ book })) : null}
                  onOpen={open}
                  onEndReached={latest.more}
                />
              )}
            </>
          )}
        </div>
      </main>
      {shelf && (
        <main
          data-audiobooks-page
          hidden={!!audiobookId}
          className="flex-1 overflow-y-auto overflow-x-hidden bg-canvas pb-20"
        >
          <div className="flex w-full flex-col gap-9 px-12 pt-24">
            <ShelfPage
              shelf={shelf}
              folderBooks={localBooks}
              active={!audiobookId && browsing}
              onClose={closeShelf}
              onOpenBook={open}
            />
          </div>
        </main>
      )}
      {audiobookId && (
        <AudiobookPage
          key={audiobookId}
          bookId={audiobookId}
          onOpenShelf={openShelf}
          onOpenBook={open}
        />
      )}
    </>
  );
}

function BookGrid({
  title,
  books,
  onOpen,
}: {
  title: string;
  books: AudiobookSummary[];
  onOpen: (book: AudiobookSummary) => void;
}) {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-[20px] font-semibold tracking-tight text-ink">{title}</h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-x-4 gap-y-7">
        {books.map((book) => (
          <AudiobookCard key={book.id} book={book} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}

function LoadError({ onRetry, message }: { onRetry: () => void; message?: string }) {
  const t = useT();
  return (
    <div className="flex flex-col items-center gap-3 py-10 text-center">
      <p className="text-[14px] text-ink-muted">{message ?? t("audiobooks.loadError")}</p>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-lg border border-edge-soft bg-elevated/40 px-4 py-2 text-[13px] text-ink transition-colors hover:bg-elevated/70"
      >
        {t("audiobooks.retry")}
      </button>
    </div>
  );
}

function SearchResults({
  term,
  paged,
  showRecording,
  onOpen,
  active,
}: {
  term: string;
  paged: ReturnType<typeof usePagedBooks>;
  showRecording: boolean;
  onOpen: (book: AudiobookSummary) => void;
  active: boolean;
}) {
  const t = useT();
  const sentinel = useRef<HTMLDivElement>(null);
  const { state, loading, more, retry } = paged;
  // Paging counts every result the feed sent, so books being recorded are hidden here.
  const items = useMemo(
    () =>
      !state ? null : showRecording ? state.items : state.items.filter((book) => !book.recording),
    [state, showRecording],
  );
  useEffect(() => {
    const element = sentinel.current;
    if (!element || !active || !state || state.done) return;
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && more(), {
      rootMargin: "800px 0px",
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [active, state, more]);

  if (state?.error && state.items.length === 0) return <LoadError onRetry={retry} />;
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-[20px] font-semibold tracking-tight text-ink">
        {t("audiobooks.results", { query: term })}
      </h2>
      {items && items.length === 0 && state?.done ? (
        <p className="py-10 text-center text-[14px] text-ink-muted">{t("audiobooks.noResults")}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-x-4 gap-y-7">
          {items === null
            ? Array.from({ length: 12 }, (_, index) => (
                <div
                  key={index}
                  className="harbor-shimmer relative aspect-square"
                  style={{ "--ai-delay": `${index * 70}ms`, borderRadius: 12 } as CSSProperties}
                />
              ))
            : items.map((book) => <AudiobookCard key={book.id} book={book} onOpen={onOpen} />)}
        </div>
      )}
      <div ref={sentinel} className="h-4" />
      {loading && state && (
        <div className="flex justify-center py-4">
          <Loader2 size={22} className="animate-spin text-ink-subtle motion-reduce:animate-none" />
        </div>
      )}
    </section>
  );
}

function ServerLibraries({
  server,
  onOpen,
  onOpenShelf,
}: {
  server: AudiobookServer;
  onOpen: (book: AudiobookSummary) => void;
  onOpenShelf: (shelf: AudiobookShelf) => void;
}) {
  const t = useT();
  const [libraries, setLibraries] = useState<AudiobookServerLibrary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    audiobookServerProvider(server.kind)
      .libraries(server)
      .then((list) => live && setLibraries(list))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
    // The server object changes identity on every store write; its id and origin do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, server.origin, attempt]);
  if (failed)
    return (
      <LoadError
        message={t("audiobooks.serverLoadError", { name: server.name })}
        onRetry={() => setAttempt((value) => value + 1)}
      />
    );
  if (!libraries)
    return (
      <AudiobookRail
        title={server.name}
        scrollKey={`audiobooks:${server.id}`}
        items={null}
        onOpen={onOpen}
      />
    );
  return (
    <>
      {libraries.map((library) => (
        <ServerLibraryRail
          key={library.id}
          server={server}
          library={library}
          title={libraries.length === 1 ? server.name : library.name || server.name}
          onOpen={onOpen}
        />
      ))}
      {libraries.map((library) => (
        <ServerSeriesRail
          key={`series:${library.id}`}
          server={server}
          library={library}
          title={t("audiobooks.seriesOn", {
            name: libraries.length === 1 ? server.name : library.name || server.name,
          })}
          onOpenShelf={onOpenShelf}
        />
      ))}
    </>
  );
}

function ServerLibraryRail({
  server,
  library,
  title,
  onOpen,
}: {
  server: AudiobookServer;
  library: AudiobookServerLibrary;
  title: string;
  onOpen: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  const loader = useMemo(
    () => (offset: number, signal: AbortSignal) =>
      audiobookServerProvider(server.kind)
        .libraryPage(server, library.id, offset, signal)
        .then((books) => books.map(audiobookSummary)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [server.id, server.origin, library.id],
  );
  const paged = usePagedBooks(loader);
  if (paged.state?.error && paged.state.items.length === 0)
    return (
      <LoadError
        message={t("audiobooks.serverLoadError", { name: server.name })}
        onRetry={paged.retry}
      />
    );
  if (paged.state?.done && paged.state.items.length === 0) return null;
  return (
    <AudiobookRail
      title={title}
      subtitle={t("audiobooks.absNewest")}
      scrollKey={`audiobooks:${server.id}:${library.id}`}
      items={paged.state ? paged.state.items.map((book) => ({ book })) : null}
      onOpen={onOpen}
      onEndReached={paged.more}
    />
  );
}

function ServerSeriesRail({
  server,
  library,
  title,
  onOpenShelf,
}: {
  server: AudiobookServer;
  library: AudiobookServerLibrary;
  title: string;
  onOpenShelf: (shelf: AudiobookShelf) => void;
}) {
  const [series, setSeries] = useState<AudiobookServerSeries[] | null>(null);
  const [done, setDone] = useState(false);
  const loading = useRef(false);
  const page = useCallback(
    (offset: number) => {
      const load = audiobookServerProvider(server.kind).seriesPage;
      if (!load || loading.current) return;
      loading.current = true;
      load(server, library.id, offset)
        .then((found) => {
          setSeries((current) => {
            const seen = new Set((current ?? []).map((entry) => entry.id));
            return [...(current ?? []), ...found.filter((entry) => !seen.has(entry.id))];
          });
          if (found.length < LIBRIVOX_PAGE_SIZE) setDone(true);
        })
        .catch(() => {
          setSeries((current) => current ?? []);
          setDone(true);
        })
        .finally(() => {
          loading.current = false;
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [server.id, server.origin, library.id],
  );
  useEffect(() => {
    setSeries(null);
    setDone(false);
    page(0);
  }, [page]);
  if (series !== null && series.length === 0) return null;
  return (
    <ShelfRail
      title={title}
      scrollKey={`audiobooks:${server.id}:${library.id}:series`}
      shelves={
        series
          ? series.map((entry) => ({ key: entry.id, name: entry.name, books: entry.books }))
          : null
      }
      onOpen={(id) => {
        const found = series?.find((entry) => entry.id === id);
        if (found)
          onOpenShelf({
            kind: "series",
            name: found.name,
            server: { serverId: server.id, libraryId: library.id, seriesId: found.id },
          });
      }}
      onEndReached={done || !series ? undefined : () => page(series.length)}
    />
  );
}

function ServerSearch({
  server,
  term,
  onOpen,
}: {
  server: AudiobookServer;
  term: string;
  onOpen: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  const [books, setBooks] = useState<AudiobookSummary[] | null>(null);
  useEffect(() => {
    let live = true;
    setBooks(null);
    const abort = new AbortController();
    audiobookServerProvider(server.kind)
      .search(server, term, abort.signal)
      .then((found) => live && setBooks(found.map(audiobookSummary)))
      .catch(() => live && setBooks([]));
    return () => {
      live = false;
      abort.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server.id, server.origin, term]);
  if (!books || books.length === 0) return null;
  return (
    <BookGrid
      title={t("audiobooks.onServer", { name: server.name })}
      books={books}
      onOpen={onOpen}
    />
  );
}
