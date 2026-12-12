import { useEffect, useState, type FormEvent } from "react";
import { Loader2, LogOut, Server } from "lucide-react";
import { useT } from "@/lib/i18n";
import { activeProfileId } from "@/lib/active-profile-id";
import {
  AudiobookshelfSignInError,
  signInToAudiobookshelf,
  type SignInFailure,
} from "@/lib/audiobooks/audiobookshelf";
import { audiobookServerProvider } from "@/lib/audiobooks/server-providers";
import { pullServerProgress } from "@/lib/audiobooks/server-sync";
import {
  listAudiobookServers,
  removeAudiobookServer,
  subscribeAudiobookServers,
  type AudiobookServer,
} from "@/lib/audiobooks/servers";

export function useAudiobookServers(): AudiobookServer[] {
  const [servers, setServers] = useState(listAudiobookServers);
  useEffect(() => subscribeAudiobookServers(() => setServers(listAudiobookServers())), []);
  return servers;
}

const fieldClass =
  "h-9 min-w-0 rounded-lg border border-edge-soft bg-elevated/40 px-3 text-[13px] text-ink outline-none placeholder:text-ink-subtle focus:border-edge";
const buttonClass =
  "flex h-9 items-center gap-2 rounded-lg border border-edge-soft bg-elevated/40 px-3.5 text-[13px] text-ink transition-colors hover:bg-elevated/70 disabled:opacity-50";

const FAILURE_KEYS: Record<SignInFailure, string> = {
  credentials: "audiobooks.absBadLogin",
  unreachable: "audiobooks.absUnreachable",
  invalid: "audiobooks.absInvalid",
};

/** Audiobookshelf sign-in, shown in the folders panel under the folders. */
export function AudiobookServers({ servers }: { servers: AudiobookServer[] }) {
  const t = useT();
  const signedIn = servers.filter((server) => !server.signedOut);
  const [formOpen, setFormOpen] = useState(false);
  const expired = servers.find((server) => server.signedOut);
  const showForm = formOpen || signedIn.length === 0;
  return (
    <div className="flex flex-col gap-3 border-t border-edge-soft pt-4">
      <div className="min-w-0 max-w-[70ch]">
        <h3 className="text-[15px] font-semibold tracking-tight text-ink">{t("audiobooks.abs")}</h3>
        <p className="text-[13px] text-ink-subtle">{t("audiobooks.absHint")}</p>
        <p className="text-[13px] text-ink-subtle">{t("audiobooks.absSyncHint")}</p>
      </div>
      {servers.length > 0 && (
        <ul className="flex flex-col gap-1">
          {servers.map((server) => (
            <li
              key={server.id}
              className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-elevated/40"
            >
              <Server size={16} className="shrink-0 text-ink-subtle" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13.5px] text-ink">{server.name}</span>
                <span
                  className={`truncate text-[12px] ${server.signedOut ? "text-danger" : "text-ink-subtle"}`}
                  title={server.origin}
                >
                  {server.signedOut
                    ? t("audiobooks.absSignInAgain")
                    : t("audiobooks.absSignedInAs", { user: server.username || server.origin })}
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
      {showForm ? (
        <SignInForm
          key={expired?.id ?? "new"}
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

function SignInForm({
  initialOrigin,
  initialUser,
  onDone,
}: {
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
  const ready = origin.trim() && (useKey ? apiKey.trim() : username.trim() && password);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    signInToAudiobookshelf(
      useKey ? { origin, apiKey } : { origin, username, password },
      activeProfileId(),
    )
      .then(() => {
        setPassword("");
        setApiKey("");
        onDone();
        void pullServerProgress(Date.now(), true);
      })
      .catch((reason: unknown) => {
        setError(
          reason instanceof AudiobookshelfSignInError
            ? t(FAILURE_KEYS[reason.reason])
            : t("audiobooks.absUnreachable"),
        );
      })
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
          placeholder="http://192.168.1.20:13378"
          aria-label={t("audiobooks.absServer")}
          className={`${fieldClass} w-[260px]`}
        />
        {useKey ? (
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
        <button
          type="button"
          onClick={() => setUseKey((value) => !value)}
          className="text-ink-muted underline-offset-2 hover:text-ink hover:underline"
        >
          {useKey ? t("audiobooks.absUsePassword") : t("audiobooks.absUseApiKey")}
        </button>
        <span role="status" className="text-danger empty:hidden">
          {error}
        </span>
      </div>
    </form>
  );
}
