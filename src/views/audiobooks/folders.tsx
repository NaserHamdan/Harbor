import { useEffect, useState, useSyncExternalStore } from "react";
import { Download, FolderOpen, FolderPlus, Loader2, RefreshCw, Trash2, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import {
  getLocalLibrary,
  scanLocalAudiobooks,
  subscribeLocalLibrary,
  type LocalLibrary,
} from "@/lib/audiobooks/local";
import {
  deleteAudiobookDownload,
  downloadSizeLabel,
  useAudiobookDownloads,
} from "@/lib/audiobooks/downloads";
import {
  addAudiobookFolder,
  listAudiobookFolders,
  removeAudiobookSource,
  subscribeAudiobookSources,
} from "@/lib/audiobooks/sources";
import type { AudiobookServer } from "@/lib/audiobooks/servers";
import type { AudiobookSource } from "@/lib/audiobooks/types";
import { AudiobookServers } from "./servers";

export function useAudiobookFolders(): AudiobookSource[] {
  const [folders, setFolders] = useState(listAudiobookFolders);
  useEffect(() => subscribeAudiobookSources(() => setFolders(listAudiobookFolders())), []);
  return folders;
}

export function useLocalLibrary(): LocalLibrary {
  return useSyncExternalStore(subscribeLocalLibrary, getLocalLibrary, getLocalLibrary);
}

/** Opens the system folder picker and adds the choice; the folder watcher rescans. */
export async function pickAudiobookFolder(): Promise<void> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false });
  if (typeof picked === "string" && picked) addAudiobookFolder(picked);
}

const buttonClass =
  "flex h-9 items-center gap-2 rounded-lg border border-edge-soft bg-elevated/40 px-3.5 text-[13px] text-ink transition-colors hover:bg-elevated/70 disabled:opacity-50";

export function AudiobookFolders({
  folders,
  servers,
}: {
  folders: AudiobookSource[];
  servers: AudiobookServer[];
}) {
  const t = useT();
  const library = useLocalLibrary();
  const missing = new Set(library.missingFolders);
  return (
    <section
      aria-label={t("audiobooks.folders")}
      className="flex flex-col gap-4 rounded-2xl border border-edge-soft bg-elevated/30 px-6 py-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 max-w-[70ch]">
          <h2 className="text-[17px] font-semibold tracking-tight text-ink">
            {t("audiobooks.folders")}
          </h2>
          <p className="text-[13px] text-ink-subtle">{t("audiobooks.foldersHint")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {folders.length > 0 && (
            <button
              type="button"
              onClick={() => void scanLocalAudiobooks()}
              disabled={library.scanning}
              className={buttonClass}
            >
              <RefreshCw size={15} aria-hidden="true" />
              {t("audiobooks.rescan")}
            </button>
          )}
          <button
            type="button"
            onClick={() => void pickAudiobookFolder().catch(() => {})}
            className={buttonClass}
          >
            <FolderPlus size={15} aria-hidden="true" />
            {t("audiobooks.addFolder")}
          </button>
        </div>
      </div>

      {folders.length > 0 && (
        <ul className="flex flex-col gap-1">
          {folders.map((folder) => (
            <li
              key={folder.id}
              className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-elevated/40"
            >
              <FolderOpen size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13.5px] text-ink">{folder.name}</span>
                <span className="truncate text-[12px] text-ink-subtle" title={folder.location}>
                  {missing.has(folder.location) ? t("audiobooks.folderMissing") : folder.location}
                </span>
              </span>
              <button
                type="button"
                onClick={() => removeAudiobookSource(folder.id)}
                aria-label={t("audiobooks.removeFolder", { name: folder.name })}
                title={t("audiobooks.removeFolder", { name: folder.name })}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-elevated hover:text-ink"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div role="status" className="flex flex-col gap-1 text-[12.5px] text-ink-muted empty:hidden">
        {library.scanning && (
          <span className="flex items-center gap-2">
            <Loader2
              size={14}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
            {t("audiobooks.scanning")}
          </span>
        )}
        {!library.scanning && library.error && (
          <span className="text-danger">{t("audiobooks.scanError", { error: library.error })}</span>
        )}
        {!library.scanning && library.unreadable > 0 && (
          <span>{t("audiobooks.unreadable", { count: library.unreadable })}</span>
        )}
        {!library.scanning && library.truncated && <span>{t("audiobooks.truncated")}</span>}
        {!library.scanning &&
          !library.error &&
          library.scannedAt > 0 &&
          folders.length > 0 &&
          library.books.length === 0 && <span>{t("audiobooks.noFolderBooks")}</span>}
      </div>

      <AudiobookDownloadsList />
      <AudiobookServers servers={servers} />
    </section>
  );
}

/** What downloaded books take on this device, with a way to free the space. */
function AudiobookDownloadsList() {
  const t = useT();
  const downloads = useAudiobookDownloads();
  const books = Object.values(downloads.books);
  return (
    <div className="flex flex-col gap-2 border-t border-edge-soft pt-4">
      <h3 className="text-[14px] font-semibold text-ink">{t("audiobooks.downloads")}</h3>
      <p className="text-[12.5px] text-ink-subtle">
        {books.length > 0
          ? t("audiobooks.downloadsHint", { size: downloadSizeLabel(downloads.totalBytes) })
          : t("audiobooks.noDownloads")}
      </p>
      {books.length > 0 && (
        <ul className="flex flex-col gap-1">
          {books.map((book) => (
            <li
              key={book.bookId}
              className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-elevated/40"
            >
              <Download size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13.5px] text-ink">{book.title}</span>
                <span className="truncate text-[12px] text-ink-subtle">
                  {[
                    downloadSizeLabel(book.bytes),
                    book.chaptersDone < book.chapterCount
                      ? t("audiobooks.downloadPartial", {
                          done: book.chaptersDone,
                          count: book.chapterCount,
                        })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <button
                type="button"
                onClick={() => void deleteAudiobookDownload(book.bookId).catch(() => {})}
                aria-label={t("audiobooks.removeDownloadOf", { title: book.title })}
                title={t("audiobooks.removeDownloadOf", { title: book.title })}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-elevated hover:text-ink"
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
