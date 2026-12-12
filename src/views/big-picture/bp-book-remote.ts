import { useEffect, useRef } from "react";
import {
  getBookModeState,
  nextBookChapter,
  previousBookChapter,
  skipBook,
  SKIP_BACK_SECONDS,
  SKIP_FORWARD_SECONDS,
  toggleBook,
} from "@/lib/audiobooks/book-mode/player";
import { getPlayerBarOwner } from "@/lib/music/bar-owner";

/** What a remote's media key does to the loaded book, or null when it is not one of them. */
export function bookRemoteAction(key: string, playing: boolean): (() => void) | null {
  switch (key) {
    case "MediaPlayPause":
      return toggleBook;
    case "MediaPlay":
      return playing ? null : toggleBook;
    case "MediaPause":
    case "MediaStop":
      return playing ? toggleBook : null;
    case "MediaFastForward":
      return () => skipBook(SKIP_FORWARD_SECONDS);
    case "MediaRewind":
      return () => skipBook(-SKIP_BACK_SECONDS);
    case "MediaTrackNext":
      return nextBookChapter;
    case "MediaTrackPrevious":
      return previousBookChapter;
    default:
      return null;
  }
}

/**
 * The television's book controls outside the player: its media keys reach the loaded book
 * (the desktop gets them through the system media session instead), and opening a video
 * pauses the book where it was, as the desktop dock does.
 */
export function useBpBookRemote(videoOpen: boolean): void {
  const videoRef = useRef(videoOpen);
  videoRef.current = videoOpen;

  useEffect(() => {
    if (!videoOpen) return;
    const state = getBookModeState();
    if (state.book && state.phase === "playing" && getPlayerBarOwner() === "book") toggleBook();
  }, [videoOpen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (videoRef.current || event.repeat) return;
      const state = getBookModeState();
      if (!state.book || getPlayerBarOwner() !== "book") return;
      const action = bookRemoteAction(event.key, state.phase === "playing");
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
