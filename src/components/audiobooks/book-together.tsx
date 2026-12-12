import { useState } from "react";
import { Copy, LogOut, Radio, Users } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useSettings } from "@/lib/settings";
import { useTogether } from "@/lib/together/provider";
import { HARBOR_PUBLIC_RELAY } from "@/lib/together/relay-version";
import { useSelfIdentity } from "@/lib/together/use-self-identity";
import {
  joinBookRoom,
  leaveBookRoom,
  startBookRoom,
  useBookRoom,
  type BookRoomIdentity,
} from "@/lib/audiobooks/together/book-room";

const ERROR_KEYS = {
  badCode: "audiobooks.togetherBadCode",
  notShareable: "audiobooks.togetherNotShareable",
} as const;

/**
 * The Listen Together menu in the book dock (a preview behind its switch). Rendered as the
 * menu's direct children so the dock's menu styles and focus order apply.
 */
export function BookTogetherItems() {
  const t = useT();
  const room = useBookRoom();
  const { settings } = useSettings();
  const { displayName } = useTogether();
  const self = useSelfIdentity();
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);

  const identity = (): BookRoomIdentity => ({
    relayUrl: settings.togetherRelayUrl || HARBOR_PUBLIC_RELAY,
    name: displayName,
    avatar: self.avatar,
    color: self.color,
  });

  const error = room.error
    ? t(ERROR_KEYS[room.error])
    : room.relayError
      ? t("audiobooks.togetherRelayError")
      : room.unavailable
        ? t("audiobooks.togetherUnavailable")
        : null;

  if (!room.room) {
    return (
      <>
        <button type="button" role="menuitem" onClick={() => startBookRoom(identity())}>
          <span aria-hidden="true">
            <Radio size={16} />
          </span>
          {t("audiobooks.togetherStart")}
        </button>
        <form
          className="flex items-center gap-2 px-2 py-1"
          onSubmit={(event) => {
            event.preventDefault();
            if (joinBookRoom(code, identity())) setCode("");
          }}
        >
          <input
            type="text"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            aria-label={t("audiobooks.togetherCodeLabel")}
            placeholder={t("audiobooks.togetherCodeLabel")}
            data-tv-text-field
            autoComplete="off"
            spellCheck={false}
            maxLength={12}
            className="h-9 min-w-0 flex-1 rounded-md border border-edge-soft bg-canvas px-2 text-[13px] uppercase tracking-wider text-ink"
          />
          <button
            type="submit"
            role="menuitem"
            disabled={!code.trim()}
            className="h-9 rounded-md bg-ink px-3 text-[13px] font-semibold text-canvas disabled:opacity-50"
          >
            {t("audiobooks.togetherJoin")}
          </button>
        </form>
        {error && (
          <p role="alert" className="px-3 py-1 text-[12.5px] text-danger">
            {error}
          </p>
        )}
      </>
    );
  }

  return (
    <>
      <p className="flex flex-col gap-0.5 px-3 py-2 text-[13px] text-ink">
        <span className="font-semibold tracking-wider">
          {t("audiobooks.togetherCode", { code: room.room })}
        </span>
        <span className="flex items-center gap-1.5 text-[12.5px] text-ink-muted">
          <Users size={14} aria-hidden="true" />
          {room.connecting
            ? t("audiobooks.togetherConnecting")
            : t("audiobooks.togetherListeners", { count: room.listeners })}
          {!room.connecting &&
            ` · ${t(room.isHost ? "audiobooks.togetherHost" : "audiobooks.togetherFollowing")}`}
        </span>
      </p>
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(room.room ?? "")
            .then(() => setCopied(true))
            .catch(() => {});
        }}
      >
        <span aria-hidden="true">
          <Copy size={16} />
        </span>
        {copied ? t("audiobooks.togetherCopied") : t("audiobooks.togetherCopy")}
      </button>
      <button type="button" role="menuitem" onClick={leaveBookRoom}>
        <span aria-hidden="true">
          <LogOut size={16} />
        </span>
        {t("audiobooks.togetherLeave")}
      </button>
      {error && (
        <p role="alert" className="px-3 py-1 text-[12.5px] text-danger">
          {error}
        </p>
      )}
    </>
  );
}
