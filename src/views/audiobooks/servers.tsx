import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link2, Loader2, LogOut, Server } from "lucide-react";
import { useT } from "@/lib/i18n";
import { activeProfileId } from "@/lib/active-profile-id";
import { signInToAudiobookshelf } from "@/lib/audiobooks/audiobookshelf";
import { signInToJellyfin } from "@/lib/audiobooks/jellyfin";
import { connectPlexServer, type PlexServerCandidate } from "@/lib/audiobooks/plex";
import { audiobookServerProvider } from "@/lib/audiobooks/server-providers";
import { pullServerProgress } from "@/lib/audiobooks/server-sync";
import {
  AudiobookServerSignInError,
  audiobookServerId,
  listAudiobookServers,
  removeAudiobookServer,
  saveAudiobookServer,
  subscribeAudiobookServers,
  type AudiobookServer,
  type AudiobookServerKind,
  type SignInFailure,
} from "@/lib/audiobooks/servers";
import {
  mediaServerConnections,
  subscribeMediaServerConnections,
} from "@/lib/media-server/connections";
import type { MediaServerConnection } from "@/lib/media-server/types";

export function useAudiobookServers(): AudiobookServer[] {
  const [servers, setServers] = useState(listAudiobookServers);
  useEffect(() => subscribeAudiobookServers(() => setServers(listAudiobookServers())), []);
  return servers;
}

function useHomeServers(): MediaServerConnection[] {
  const [connections, setConnections] = useState(mediaServerConnections);
  useEffect(
    () => subscribeMediaServerConnections(() => setConnections(mediaServerConnections())),
    [],
  );
  return connections;
}

const fieldClass =
  "h-9 min-w-0 rounded-lg border border-edge-soft bg-elevated/40 px-3 text-[13px] text-ink outline-none placeholder:text-ink-subtle focus:border-edge";
const buttonClass =
  "flex h-9 items-center gap-2 rounded-lg border border-edge-soft bg-elevated/40 px-3.5 text-[13px] text-ink transition-colors hover:bg-elevated/70 disabled:opacity-50";

const KIND_KEYS: Record<AudiobookServerKind, string> = {
  audiobookshelf: "audiobooks.abs",
  jellyfin: "audiobooks.jellyfin",
  plex: "audiobooks.plex",
};

const KINDS: AudiobookServerKind[] = ["audiobookshelf", "jellyfin", "plex"];

function failureKey(kind: AudiobookServerKind, reason: SignInFailure): string {
  if (reason === "unreachable") return "audiobooks.absUnreachable";
  if (kind === "plex")
    return reason === "credentials" ? "audiobooks.plexRefused" : "audiobooks.absUnreachable";
  if (reason === "credentials") return "audiobooks.absBadLogin";
  return kind === "jellyfin" ? "audiobooks.jfInvalid" : "audiobooks.absInvalid";
}

function errorKey(kind: AudiobookServerKind, reason: unknown): string {
  return reason instanceof AudiobookServerSignInError
    ? failureKey(kind, reason.reason)
    : "audiobooks.absUnreachable";
}

function afterSignIn(): void {
  void pullServerProgress(Date.now(), true);
}

/** A Jellyfin or Plex home server from Settings, used here with its own sign-in. */
function linkHomeServer(connection: MediaServerConnection): void {
  if (connection.provider === "emby") return;
  saveAudiobookServer(
    {
      id: audiobookServerId(`home:${connection.id}`, ""),
      profileId: connection.profileId,
      kind: connection.provider,
      origin: connection.origin,
      name: connection.name,
      username: "",
      userId: connection.userId,
      linkedConnectionId: connection.id,
    },
    null,
  );
  afterSignIn();
}

/** Server sign-ins, shown in the folders panel under the folders. */
export function AudiobookServers({ servers }: { servers: AudiobookServer[] }) {
  const t = useT();
  const homeServers = useHomeServers();
  const signedIn = servers.filter((server) => !server.signedOut);
  const [formOpen, setFormOpen] = useState(false);
  const expired = servers.find((server) => server.signedOut && !server.linkedConnectionId);
  const showForm = formOpen || signedIn.length === 0;
  const linked = new Set(servers.map((server) => server.linkedConnectionId).filter(Boolean));
  const linkable = homeServers.filter(
    (connection) => connection.provider !== "emby" && !linked.has(connection.id),
  );
  return (
    <div className="flex flex-col gap-3 border-t border-edge-soft pt-4">
      <div className="min-w-0 max-w-[70ch]">
        <h3 className="text-[15px] font-semibold tracking-tight text-ink">
          {t("audiobooks.servers")}
        </h3>
        <p className="text-[13px] text-ink-subtle">{t("audiobooks.serversHint")}</p>
        <p className="text-[13px] text-ink-subtle">{t("audiobooks.absSyncHint")}</p>
      </div>
      {servers.length > 0 && (
        <ul className="flex flex-col gap-1">
          {servers.map((server) => (
            <li
              key={server.id}
              className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-elevated/40"
            >
              {server.linkedConnectionId ? (
                <Link2 size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
              ) : (
                <Server size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13.5px] text-ink">{server.name}</span>
                <span
                  className={`truncate text-[12px] ${server.signedOut ? "text-danger" : "text-ink-subtle"}`}
                  title={server.origin}
                >
                  {t("audiobooks.serverLine", {
                    kind: t(KIND_KEYS[server.kind]),
                    status: server.signedOut
                      ? server.linkedConnectionId
                        ? t("audiobooks.linkedSignedOut")
                        : t("audiobooks.absSignInAgain")
                      : server.linkedConnectionId
                        ? t("audiobooks.linkedHomeServer")
                        : t("audiobooks.absSignedInAs", {
                            user: server.username || server.origin,
                          }),
                  })}
                </span>
              </span>
              <button
                type="button"
                onClick={() => {
                  void audiobookServerProvider(server.kind)
                    .signOut(server)
                    .finally(() => removeAudiobookServer(server));
                }}
                aria-label={t("audiobooks.absSignOut", { name: server.name })}
                title={t("audiobooks.absSignOut", { name: server.name })}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-ink-muted transition-colors hover:bg-elevated hover:text-ink"
              >
                <LogOut size={15} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {linkable.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {linkable.map((connection) => (
            <button
              key={connection.id}
              type="button"
              onClick={() => linkHomeServer(connection)}
              className={buttonClass}
            >
              <Link2 size={15} aria-hidden="true" />
              {t("audiobooks.useHomeServer", { name: connection.name })}
            </button>
          ))}
        </div>
      )}
      {showForm ? (
        <SignInForms
          key={expired?.id ?? "new"}
          initialKind={expired?.kind ?? "audiobookshelf"}
          initialOrigin={expired?.origin ?? ""}
          initialUser={expired?.username ?? ""}
          onDone={() => setFormOpen(false)}
        />
      ) : (
        <div>
          <button type="button" onClick={() => setFormOpen(true)} className={buttonClass}>
            <Server size={15} aria-hidden="true" />
            {t("audiobooks.absAnother")}
          </button>
        </div>
      )}
    </div>
  );
}

function SignInForms({
  initialKind,
  initialOrigin,
  initialUser,
  onDone,
}: {
  initialKind: AudiobookServerKind;
  initialOrigin: string;
  initialUser: string;
  onDone: () => void;
}) {
  const t = useT();
  const [kind, setKind] = useState(initialKind);
  return (
    <div className="flex flex-col gap-2">
      <div
        role="radiogroup"
        aria-label={t("audiobooks.serverKind")}
        className="flex w-fit gap-1 rounded-lg border border-edge-soft bg-elevated/30 p-0.5"
      >
        {KINDS.map((entry) => (
          <button
            key={entry}
            type="button"
            role="radio"
            aria-checked={kind === entry}
            onClick={() => setKind(entry)}
            className={`h-8 rounded-md px-3 text-[12.5px] transition-colors ${
              kind === entry ? "bg-elevated text-ink" : "text-ink-muted hover:text-ink"
            }`}
          >
            {t(KIND_KEYS[entry])}
          </button>
        ))}
      </div>
      {kind === "plex" ? (
        <PlexSignIn onDone={onDone} />
      ) : (
        <PasswordSignIn
          key={kind}
          kind={kind}
          initialOrigin={kind === initialKind ? initialOrigin : ""}
          initialUser={kind === initialKind ? initialUser : ""}
          onDone={onDone}
        />
      )}
    </div>
  );
}

function PasswordSignIn({
  kind,
  initialOrigin,
  initialUser,
  onDone,
}: {
  kind: "audiobookshelf" | "jellyfin";
  initialOrigin: string;
  initialUser: string;
  onDone: () => void;
}) {
  const t = useT();
  const [origin, setOrigin] = useState(initialOrigin);
  const [username, setUsername] = useState(initialUser);
  const [password, setPassword] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [useKey, setUseKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyAllowed = kind === "audiobookshelf";
  const withKey = keyAllowed && useKey;
  // Jellyfin accounts may have an empty password.
  const ready =
    origin.trim() &&
    (withKey ? apiKey.trim() : username.trim() && (kind === "jellyfin" || password));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    const profileId = activeProfileId();
    const signIn =
      kind === "jellyfin"
        ? signInToJellyfin({ origin, username, password }, profileId)
        : signInToAudiobookshelf(
            withKey ? { origin, apiKey } : { origin, username, password },
            profileId,
          );
    signIn
      .then(() => {
        setPassword("");
        setApiKey("");
        onDone();
        afterSignIn();
      })
      .catch((reason: unknown) => setError(t(errorKey(kind, reason))))
      .finally(() => setBusy(false));
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <input
          type="url"
          inputMode="url"
          autoComplete="url"
          value={origin}
          onChange={(event) => setOrigin(event.target.value)}
          placeholder={
            kind === "jellyfin" ? "http://192.168.1.20:8096" : "http://192.168.1.20:13378"
          }
          aria-label={t("audiobooks.absServer")}
          className={`${fieldClass} w-[260px]`}
        />
        {withKey ? (
          <input
            type="password"
            autoComplete="off"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={t("audiobooks.absApiKey")}
            aria-label={t("audiobooks.absApiKey")}
            className={`${fieldClass} w-[260px]`}
          />
        ) : (
          <>
            <input
              type="text"
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder={t("audiobooks.absUsername")}
              aria-label={t("audiobooks.absUsername")}
              className={`${fieldClass} w-[160px]`}
            />
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={t("audiobooks.absPassword")}
              aria-label={t("audiobooks.absPassword")}
              className={`${fieldClass} w-[160px]`}
            />
          </>
        )}
        <button type="submit" disabled={!ready || busy} className={buttonClass}>
          {busy && (
            <Loader2
              size={14}
              className="animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          )}
          {t("audiobooks.absSignIn")}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-[12.5px]">
        {keyAllowed && (
          <button
            type="button"
            onClick={() => setUseKey((value) => !value)}
            className="text-ink-muted underline-offset-2 hover:text-ink hover:underline"
          >
            {useKey ? t("audiobooks.absUsePassword") : t("audiobooks.absUseApiKey")}
          </button>
        )}
        <span role="status" className="text-danger empty:hidden">
          {error}
        </span>
      </div>
    </form>
  );
}

type PlexStage =
  | { step: "idle" }
  | { step: "waiting" }
  | { step: "pick"; servers: PlexServerCandidate[] }
  | { step: "connecting"; servers: PlexServerCandidate[]; id: string };

/** Plex signs in through plex.tv in the browser, then the listener picks a server. */
function PlexSignIn({ onDone }: { onDone: () => void }) {
  const t = useT();
  const [stage, setStage] = useState<PlexStage>({ step: "idle" });
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const start = () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setStage({ step: "waiting" });
    void import("@/lib/media-server/plex-auth")
      .then(({ signInWithPlex }) => signInWithPlex(controller.signal))
      .then((servers) => {
        if (controller.signal.aborted) return;
        if (servers.length === 0) {
          setError(t("audiobooks.plexNoServers"));
          setStage({ step: "idle" });
        } else setStage({ step: "pick", servers });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || (reason as Error)?.name === "AbortError") return;
        setError(t("audiobooks.plexFailed"));
        setStage({ step: "idle" });
      });
  };

  const pick = (servers: PlexServerCandidate[], candidate: PlexServerCandidate) => {
    setError(null);
    setStage({ step: "connecting", servers, id: candidate.id });
    connectPlexServer(candidate, activeProfileId())
      .then(() => {
        onDone();
        afterSignIn();
      })
      .catch((reason: unknown) => {
        setError(t(errorKey("plex", reason)));
        setStage({ step: "pick", servers });
      });
  };

  const servers = stage.step === "pick" || stage.step === "connecting" ? stage.servers : null;
  return (
    <div className="flex flex-col gap-2">
      {servers ? (
        <>
          <p className="text-[12.5px] text-ink-subtle">{t("audiobooks.plexPick")}</p>
          <div className="flex flex-wrap gap-2">
            {servers.map((candidate) => (
              <button
                key={candidate.id}
                type="button"
                disabled={stage.step === "connecting"}
                onClick={() => pick(servers, candidate)}
                className={buttonClass}
              >
                {stage.step === "connecting" && stage.id === candidate.id ? (
                  <Loader2
                    size={14}
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : (
                  <Server size={15} aria-hidden="true" />
                )}
                {candidate.name}
              </button>
            ))}
          </div>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={start}
            disabled={stage.step === "waiting"}
            className={buttonClass}
          >
            {stage.step === "waiting" && (
              <Loader2
                size={14}
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            )}
            {t("audiobooks.plexSignIn")}
          </button>
          {stage.step === "waiting" && (
            <span className="text-[12.5px] text-ink-subtle">{t("audiobooks.plexWaiting")}</span>
          )}
        </div>
      )}
      <span role="status" className="text-[12.5px] text-danger empty:hidden">
        {error}
      </span>
    </div>
  );
}
