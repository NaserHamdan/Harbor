import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LIBRIVOX_PAGE_SIZE } from "@/lib/audiobooks/librivox";
import {
  continueListening,
  loadAudiobook,
  rememberAudiobook,
  type AudiobookSummary,
} from "@/lib/audiobooks/library";
import { hasAudiobookLibriVox, subscribeAudiobookSources } from "@/lib/audiobooks/sources";
import { showRecordingBooks, subscribeAudiobookPreferences } from "@/lib/audiobooks/preferences";
import { useBookProgressMap, useRememberedAudiobooks } from "./shared";

/** Positions synced from another device are looked up at most this many at a time. */
const MISSING_LOOKUPS = 8;

export type Paged = { items: AudiobookSummary[]; done: boolean; error: boolean };

export function usePagedBooks(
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

export function useLibriVoxEnabled(): boolean {
  const [enabled, setEnabled] = useState(hasAudiobookLibriVox);
  useEffect(() => subscribeAudiobookSources(() => setEnabled(hasAudiobookLibriVox())), []);
  return enabled;
}

export function useShowRecording(): boolean {
  const [show, setShow] = useState(showRecordingBooks);
  useEffect(() => subscribeAudiobookPreferences(() => setShow(showRecordingBooks())), []);
  return show;
}

/** Books with a saved position, newest first; books synced from elsewhere are looked up. */
export function useContinueListening() {
  const progress = useBookProgressMap();
  const remembered = useRememberedAudiobooks();
  const resume = useMemo(() => continueListening(progress, remembered), [progress, remembered]);
  const missingKey = resume.missing.slice(0, MISSING_LOOKUPS).join("|");
  useEffect(() => {
    if (!missingKey) return;
    for (const id of missingKey.split("|"))
      void loadAudiobook(id)
        .then((book) => book && rememberAudiobook(book))
        .catch(() => {});
  }, [missingKey]);
  return resume;
}
