import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, FolderPlus, Plus } from "lucide-react";
import { useT } from "@/lib/i18n";
import { pushBackHandler } from "@/lib/back-intercept";
import {
  addToAudiobookCollection,
  collectionsWithBook,
  createAudiobookCollection,
  removeFromAudiobookCollection,
} from "@/lib/audiobooks/collections";
import type { AudiobookSummary } from "@/lib/audiobooks/library";
import type { Audiobook } from "@/lib/audiobooks/types";
import { useAudiobookCollections } from "./shelves";

/** The book page's "Add to collection" button and its list of collections. */
export function CollectionMenu({ book }: { book: Audiobook | AudiobookSummary }) {
  const t = useT();
  const collections = useAudiobookCollections();
  const holding = collectionsWithBook(collections, book.id);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = () => {
      setOpen(false);
      setCreating(false);
    };
    const unback = pushBackHandler(() => {
      close();
      return true;
    });
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", onPointer);
    return () => {
      unback();
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (createAudiobookCollection(name, [book])) {
      setName("");
      setCreating(false);
    }
  };

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="true"
        className="flex h-12 items-center gap-2 rounded-full border border-edge-soft bg-elevated/40 px-5 text-[13.5px] text-ink transition-colors hover:bg-elevated/70"
      >
        {holding.size > 0 ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <FolderPlus size={16} aria-hidden="true" />
        )}
        {t("audiobooks.addToCollection")}
      </button>
      {open && (
        <div
          role="menu"
          data-tv-nav-zone
          className="absolute left-0 top-full z-30 mt-2 flex w-72 flex-col gap-1 rounded-2xl border border-edge-soft bg-elevated p-2 shadow-xl"
        >
          {collections.map((collection) => {
            const inside = holding.has(collection.id);
            return (
              <button
                key={collection.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={inside}
                onClick={() =>
                  inside
                    ? removeFromAudiobookCollection(collection.id, book.id)
                    : addToAudiobookCollection(collection.id, book)
                }
                className="flex items-center gap-3 rounded-xl px-3 py-2 text-start text-[13.5px] text-ink transition-colors hover:bg-canvas/50"
              >
                <span className="grid h-5 w-5 shrink-0 place-items-center rounded-md border border-edge-soft">
                  {inside && <Check size={13} aria-hidden="true" />}
                </span>
                <span className="min-w-0 flex-1 truncate">{collection.name}</span>
              </button>
            );
          })}
          {creating ? (
            <form onSubmit={submit} className="flex items-center gap-2 px-1 py-1">
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("audiobooks.collectionName")}
                aria-label={t("audiobooks.collectionName")}
                maxLength={120}
                className="h-9 min-w-0 flex-1 rounded-lg border border-edge-soft bg-canvas/40 px-3 text-[13px] text-ink outline-none placeholder:text-ink-subtle focus:border-edge"
              />
              <button
                type="submit"
                disabled={!name.trim()}
                className="h-9 rounded-lg bg-ink px-3 text-[13px] font-semibold text-canvas disabled:opacity-50"
              >
                {t("audiobooks.create")}
              </button>
            </form>
          ) : (
            <button
              type="button"
              role="menuitem"
              onClick={() => setCreating(true)}
              className="flex items-center gap-3 rounded-xl px-3 py-2 text-start text-[13.5px] text-ink-muted transition-colors hover:bg-canvas/50 hover:text-ink"
            >
              <Plus size={16} aria-hidden="true" />
              {t("audiobooks.newCollection")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
