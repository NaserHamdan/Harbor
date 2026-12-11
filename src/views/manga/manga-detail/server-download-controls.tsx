import { useState } from "react";
import { Check, Loader2, Server } from "lucide-react";
import { useT } from "@/lib/i18n";
import { emitListToast } from "@/components/lists/list-toast";
import { suwayomiTargetFor } from "@/lib/manga/suwayomi-target";
import { makeClient, makeServer } from "@/lib/manga/sources/suwayomi/model";
import {
  gqlEnqueueChapterDownloads,
  gqlUnreadUndownloadedChapterIds,
} from "@/lib/manga/sources/suwayomi/graphql";
import { setAutoDeleteRead, useAutoDeleteRead } from "@/lib/manga/sources/suwayomi/auto-delete";

const BUTTON =
  "flex h-11 items-center gap-2 rounded-xl border border-edge-soft bg-surface/60 px-3.5 text-[13px] font-medium text-ink-muted transition-[color,background-color,transform] hover:bg-elevated/60 hover:text-ink active:scale-[0.96] motion-reduce:active:scale-100 disabled:opacity-60";

/** Server-side download actions for a title that lives on a Suwayomi server. */
export function ServerDownloadControls({
  mangaId,
  sourceId,
}: {
  mangaId: string;
  sourceId?: string;
}) {
  const t = useT();
  const autoDelete = useAutoDeleteRead();
  const [busy, setBusy] = useState(false);
  const target = suwayomiTargetFor({ id: mangaId, sourceId });
  if (!target) return null;

  const downloadUnread = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const client = makeClient(makeServer(target.base));
      const ids = await gqlUnreadUndownloadedChapterIds(client, target.mangaId);
      await gqlEnqueueChapterDownloads(client, ids);
      emitListToast(
        ids.length === 0
          ? t("Every unread chapter is already on the server.")
          : t("Queued {n} unread chapters on the server.", { n: ids.length }),
      );
    } catch (error) {
      emitListToast(
        error instanceof Error && error.message
          ? error.message
          : t("The server did not accept the downloads."),
        "error",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void downloadUnread()}
        title={t("Download every unread chapter on your Suwayomi server")}
        className={BUTTON}
      >
        {busy ? (
          <Loader2 size={16} className="animate-spin motion-reduce:animate-none" />
        ) : (
          <Server size={16} />
        )}
        {t("Download unread to server")}
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={autoDelete}
        onClick={() => setAutoDeleteRead(!autoDelete)}
        title={t("Delete a chapter's server download after you finish reading it in Harbor")}
        className={`${BUTTON} ${autoDelete ? "border-accent text-ink" : ""}`}
      >
        <span
          aria-hidden
          className={`grid h-4 w-4 place-items-center rounded border ${
            autoDelete ? "border-accent bg-accent text-canvas" : "border-edge-soft"
          }`}
        >
          {autoDelete && <Check size={12} strokeWidth={3} />}
        </span>
        {t("Auto-delete when read")}
      </button>
    </>
  );
}
