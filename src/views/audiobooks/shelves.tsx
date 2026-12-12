import {
  useEffect,
  useMemo,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { Check, Loader2, Pencil, Trash2, X } from "lucide-react";
import { Row } from "@/components/row";
import { useT } from "@/lib/i18n";
import { pushBackHandler } from "@/lib/back-intercept";
import {
  deleteAudiobookCollection,
  listAudiobookCollections,
  removeFromAudiobookCollection,
  renameAudiobookCollection,
  subscribeAudiobookCollections,
  type AudiobookCollection,
} from "@/lib/audiobooks/collections";
import { audiobookSummary, type AudiobookSummary } from "@/lib/audiobooks/library";
import { seriesBooks, seriesKey, type SeriesShelfBook } from "@/lib/audiobooks/series";
import { audiobookServerProvider } from "@/lib/audiobooks/server-providers";
import { findAudiobookServer } from "@/lib/audiobooks/servers";
import { AudiobookCard, AudiobookCover } from "./shared";

/** A page of books inside the Audiobooks screen: one series or one collection. */
export type AudiobookShelf =
  | {
      kind: "series";
      name: string;
      /** Set for a series on a server; without it the series is read from folder books. */
      server?: { serverId: string; libraryId: string; seriesId: string };
    }
  | { kind: "collection"; id: string };

export function useAudiobookCollections(): AudiobookCollection[] {
  const [list, setList] = useState(() => listAudiobookCollections());
  useEffect(() => {
    const refresh = () => setList(listAudiobookCollections());
    refresh();
    return subscribeAudiobookCollections(refresh);
  }, []);
  return list;
}

const buttonClass =
  "flex h-9 items-center gap-2 rounded-lg border border-edge-soft bg-elevated/40 px-3.5 text-[13px] text-ink transition-colors hover:bg-elevated/70 disabled:opacity-50";

/** A card for a series or a collection: its first book's cover, its name and its size. */
export function ShelfCard({
  name,
  books,
  onOpen,
}: {
  name: string;
  books: readonly AudiobookSummary[];
  onOpen: () => void;
}) {
  const t = useT();
  const first = books.find((book) => book.cover || book.coverThumb) ?? books[0];
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex w-full min-w-0 flex-col gap-2 text-start"
    >
      <span className="relative block transition-transform duration-200 ease-out group-hover:-translate-y-0.5">
        {/* Two offset edges read as a stack of books. */}
        <span
          aria-hidden="true"
          className="absolute inset-x-3 -top-1.5 h-3 rounded-t-xl bg-elevated/70 ring-1 ring-inset ring-edge-soft"
        />
        <AudiobookCover book={first ?? { title: name }} className="relative" />
      </span>
      <span className="line-clamp-2 min-h-9 text-[13px] font-medium leading-snug text-ink">
        {name}
      </span>
      <span className="-mt-1 text-[11.5px] text-ink-subtle">
        {t("audiobooks.bookCount", { count: books.length })}
      </span>
    </button>
  );
}

export function ShelfRail({
  title,
  scrollKey,
  shelves,
  onOpen,
  onEndReached,
}: {
  title: string;
  scrollKey: string;
  /** null while loading. */
  shelves: { key: string; name: string; books: readonly AudiobookSummary[] }[] | null;
  onOpen: (key: string) => void;
  onEndReached?: () => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-[20px] font-semibold tracking-tight text-ink">{title}</h2>
      <Row min={156} shape="square" scrollKey={scrollKey} onEndReached={onEndReached}>
        {shelves === null
          ? Array.from({ length: 6 }, (_, index) => (
              <div
                key={index}
                className="harbor-shimmer relative aspect-square"
                style={{ "--ai-delay": `${index * 80}ms`, borderRadius: 12 } as CSSProperties}
              />
            ))
          : shelves.map((shelf) => (
              <ShelfCard
                key={shelf.key}
                name={shelf.name}
                books={shelf.books}
                onOpen={() => onOpen(shelf.key)}
              />
            ))}
      </Row>
    </section>
  );
}

/** The books of a series: from the server for a server series, else from folder books. */
export function useSeriesBooks(
  shelf: Extract<AudiobookShelf, { kind: "series" }>,
  folderBooks: readonly AudiobookSummary[],
): { books: SeriesShelfBook[] | null; failed: boolean } {
  const key = seriesKey(shelf.name);
  const remote = shelf.server;
  const [state, setState] = useState<{ books: SeriesShelfBook[] | null; failed: boolean }>({
    books: null,
    failed: false,
  });
  useEffect(() => {
    if (!remote) return;
    let live = true;
    const server = findAudiobookServer(remote.serverId);
    const load = server && audiobookServerProvider(server.kind).seriesBooks;
    if (!server || !load) {
      setState({ books: [], failed: false });
      return;
    }
    setState({ books: null, failed: false });
    load(server, remote.libraryId, remote.seriesId)
      .then((books) => {
        if (!live) return;
        const summaries = books.map(audiobookSummary);
        // Books the server lists without a series name keep the server's order.
        const ordered = seriesBooks(summaries, key);
        const listed = new Set(ordered.map((entry) => entry.book.id));
        setState({
          books: [
            ...ordered,
            ...summaries.filter((book) => !listed.has(book.id)).map((book) => ({ book })),
          ],
          failed: false,
        });
      })
      .catch(() => live && setState({ books: [], failed: true }));
    return () => {
      live = false;
    };
  }, [remote?.serverId, remote?.libraryId, remote?.seriesId, key]);
  const local = useMemo(
    () => (remote ? null : seriesBooks(folderBooks, key)),
    [remote, folderBooks, key],
  );
  return local ? { books: local, failed: false } : state;
}

/** Back closes the shelf while it is the page on screen. */
function useShelfBack(active: boolean, onClose: () => void) {
  useEffect(() => {
    if (!active) return;
    return pushBackHandler(() => {
      onClose();
      return true;
    });
  }, [active, onClose]);
}

export function ShelfPage({
  shelf,
  folderBooks,
  active,
  onClose,
  onOpenBook,
}: {
  shelf: AudiobookShelf;
  folderBooks: readonly AudiobookSummary[];
  /** False while a book page covers it. */
  active: boolean;
  onClose: () => void;
  onOpenBook: (book: AudiobookSummary) => void;
}) {
  useShelfBack(active, onClose);
  return shelf.kind === "series" ? (
    <SeriesShelfPage
      shelf={shelf}
      folderBooks={folderBooks}
      onClose={onClose}
      onOpenBook={onOpenBook}
    />
  ) : (
    <CollectionShelfPage id={shelf.id} onClose={onClose} onOpenBook={onOpenBook} />
  );
}

function ShelfHeader({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <button
          type="button"
          onClick={onClose}
          className="mb-2 text-[13px] text-ink-muted transition-colors hover:text-ink"
        >
          ← {t("audiobooks.allBooks")}
        </button>
        <h1 className="text-[30px] font-semibold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="text-[13.5px] text-ink-subtle">{subtitle}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

function SeriesShelfPage({
  shelf,
  folderBooks,
  onClose,
  onOpenBook,
}: {
  shelf: Extract<AudiobookShelf, { kind: "series" }>;
  folderBooks: readonly AudiobookSummary[];
  onClose: () => void;
  onOpenBook: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  const { books, failed } = useSeriesBooks(shelf, folderBooks);
  const server = shelf.server ? findAudiobookServer(shelf.server.serverId) : null;
  return (
    <div className="flex flex-col gap-8">
      <ShelfHeader
        title={shelf.name}
        subtitle={[
          t("audiobooks.series"),
          server ? t("audiobooks.onServer", { name: server.name }) : null,
          books ? t("audiobooks.bookCount", { count: books.length }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        onClose={onClose}
      />
      {books === null ? (
        <Loader2 size={22} className="animate-spin text-ink-subtle motion-reduce:animate-none" />
      ) : books.length === 0 ? (
        <p className="py-10 text-center text-[14px] text-ink-muted">
          {failed
            ? t("audiobooks.serverLoadError", { name: server?.name ?? "" })
            : t("audiobooks.seriesEmpty")}
        </p>
      ) : (
        <ShelfGrid
          entries={books.map((entry) => ({
            book: entry.book,
            label: entry.sequence
              ? t("audiobooks.seriesBook", { number: entry.sequence })
              : undefined,
          }))}
          onOpen={onOpenBook}
        />
      )}
    </div>
  );
}

function ShelfGrid({
  entries,
  onOpen,
  onRemove,
}: {
  entries: { book: AudiobookSummary; label?: string }[];
  onOpen: (book: AudiobookSummary) => void;
  onRemove?: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(156px,1fr))] gap-x-4 gap-y-7">
      {entries.map(({ book, label }) => (
        <div key={book.id} className="relative flex flex-col gap-1">
          {label && (
            <span className="text-[11.5px] font-medium uppercase tracking-wide text-ink-subtle">
              {label}
            </span>
          )}
          <AudiobookCard book={book} onOpen={onOpen} />
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(book)}
              aria-label={t("audiobooks.removeFromCollection")}
              title={t("audiobooks.removeFromCollection")}
              className="absolute right-2 top-2 grid h-8 w-8 place-items-center rounded-full bg-black/55 text-white opacity-80 transition-opacity hover:opacity-100 focus-visible:opacity-100"
            >
              <X size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function CollectionShelfPage({
  id,
  onClose,
  onOpenBook,
}: {
  id: string;
  onClose: () => void;
  onOpenBook: (book: AudiobookSummary) => void;
}) {
  const t = useT();
  const collections = useAudiobookCollections();
  const collection = collections.find((entry) => entry.id === id) ?? null;
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A collection deleted here or on its server closes its page.
  useEffect(() => {
    if (!collection) onClose();
  }, [collection, onClose]);
  if (!collection) return null;
  const server = collection.link ? findAudiobookServer(collection.link.serverId) : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (renameAudiobookCollection(collection.id, name)) setRenaming(false);
  };

  return (
    <div className="flex flex-col gap-8">
      <ShelfHeader
        title={collection.name}
        subtitle={[
          t("audiobooks.bookCount", { count: collection.books.length }),
          server ? t("audiobooks.syncedWith", { name: server.name }) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        onClose={onClose}
      >
        {renaming ? (
          <form onSubmit={submit} className="flex items-center gap-2">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              aria-label={t("audiobooks.collectionName")}
              maxLength={120}
              className="h-9 w-56 rounded-lg border border-edge-soft bg-elevated/40 px-3 text-[13px] text-ink outline-none focus:border-edge"
            />
            <button type="submit" className={buttonClass} disabled={!name.trim()}>
              <Check size={15} aria-hidden="true" />
              {t("audiobooks.save")}
            </button>
            <button type="button" className={buttonClass} onClick={() => setRenaming(false)}>
              {t("audiobooks.cancel")}
            </button>
          </form>
        ) : confirmDelete ? (
          <>
            <span className="text-[13px] text-ink-muted">
              {t(server ? "audiobooks.deleteCollectionSynced" : "audiobooks.deleteCollectionAsk", {
                name: server?.name ?? "",
              })}
            </span>
            <button
              type="button"
              className={`${buttonClass} text-danger`}
              onClick={() => deleteAudiobookCollection(collection.id)}
            >
              <Trash2 size={15} aria-hidden="true" />
              {t("audiobooks.deleteCollection")}
            </button>
            <button type="button" className={buttonClass} onClick={() => setConfirmDelete(false)}>
              {t("audiobooks.cancel")}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                setName(collection.name);
                setRenaming(true);
              }}
            >
              <Pencil size={15} aria-hidden="true" />
              {t("audiobooks.rename")}
            </button>
            <button type="button" className={buttonClass} onClick={() => setConfirmDelete(true)}>
              <Trash2 size={15} aria-hidden="true" />
              {t("audiobooks.deleteCollection")}
            </button>
          </>
        )}
      </ShelfHeader>
      {collection.books.length === 0 ? (
        <p className="py-10 text-center text-[14px] text-ink-muted">
          {t("audiobooks.collectionEmpty")}
        </p>
      ) : (
        <ShelfGrid
          entries={collection.books.map((book) => ({ book }))}
          onOpen={onOpenBook}
          onRemove={(book) => removeFromAudiobookCollection(collection.id, book.id)}
        />
      )}
    </div>
  );
}
