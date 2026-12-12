import type { BookEngine, BookEngineEvent } from "./engine";

type Track = { id?: string; connectorId?: string | null; playbackUrl?: string };

/**
 * Book mode on one `<audio>` element, for builds without the native music engine (Android
 * TV). It answers the music engine commands player.ts sends and reports the same events,
 * so the player logic stays one code path. Chapter markers inside a file and the audio
 * filters need the native engine, so `music_book_chapters` lists none and filters are off.
 */
export function createWebBookEngine(make: () => HTMLAudioElement = () => new Audio()): BookEngine {
  let audio: HTMLAudioElement | null = null;
  let track: Track | null = null;
  /** Between a new source and its metadata: play and pause events are the load's own. */
  let loading = false;
  const handlers = new Set<(event: BookEngineEvent) => void>();

  const emit = (event: Omit<BookEngineEvent, "trackId" | "connectorId">) => {
    if (!track?.id) return;
    const payload = { ...event, trackId: track.id, connectorId: track.connectorId ?? null };
    for (const handler of handlers) handler(payload);
  };
  const property = (name: string, data: unknown) => emit({ event: "property-change", name, data });

  const element = (): HTMLAudioElement => {
    if (audio) return audio;
    const node = make();
    node.preload = "auto";
    node.addEventListener("loadedmetadata", () => {
      if (!loading) return;
      loading = false;
      if (Number.isFinite(node.duration) && node.duration > 0) property("duration", node.duration);
      emit({ event: "file-loaded" });
      property("pause", node.paused);
    });
    node.addEventListener("durationchange", () => {
      if (Number.isFinite(node.duration) && node.duration > 0) property("duration", node.duration);
    });
    node.addEventListener("timeupdate", () => {
      if (!loading) property("time-pos", node.currentTime);
    });
    node.addEventListener("play", () => !loading && property("pause", false));
    node.addEventListener("pause", () => !loading && !node.ended && property("pause", true));
    node.addEventListener("ended", () => emit({ event: "end-file", reason: "eof" }));
    node.addEventListener("error", () => {
      if (!node.getAttribute("src")) return;
      loading = false;
      emit({ event: "end-file", reason: "error" });
    });
    audio = node;
    return node;
  };

  const resume = (node: HTMLAudioElement) =>
    node.play().catch(() => {
      // Refused without a key press first: show it paused so the next press starts it.
      if (!loading) property("pause", true);
    });

  const run = async (command: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    const node = element();
    switch (command) {
      case "music_book_play": {
        track = (args.track as Track) ?? null;
        const speed = Number(args.speed) || 1;
        loading = true;
        node.src = track?.playbackUrl ?? "";
        node.playbackRate = speed;
        node.preservesPitch = true;
        node.volume = clampVolume(args.volume);
        void resume(node);
        return speed;
      }
      case "music_engine_pause":
        if (args.paused) node.pause();
        else void resume(node);
        return null;
      case "music_engine_seek": {
        const position = Number(args.position);
        if (Number.isFinite(position)) node.currentTime = Math.max(0, position);
        return null;
      }
      case "music_book_speed": {
        const speed = Number(args.speed) || 1;
        node.playbackRate = speed;
        return speed;
      }
      case "music_engine_set_volume":
        node.volume = clampVolume(args.volume);
        return null;
      case "music_book_chapters":
        return [];
      case "music_engine_stop":
        loading = false;
        track = null;
        node.pause();
        node.removeAttribute("src");
        node.load();
        return null;
      default:
        // music_book_filters and anything else the native engine alone can do.
        return null;
    }
  };

  return {
    invoke: <T>(command: string, args?: Record<string, unknown>) =>
      run(command, args) as Promise<T>,
    listen: async (handler) => {
      handlers.add(handler);
    },
    filters: false,
  };
}

function clampVolume(value: unknown): number {
  const volume = Number(value);
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 1;
}
