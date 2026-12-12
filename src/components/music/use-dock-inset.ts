import { useEffect, useState, type RefObject } from "react";

/** Width of the sidebar the player bar sits beside; music and audiobooks share it. */
export function useDockInset(
  ref: RefObject<HTMLElement | null>,
  visible: boolean,
  collapsed: boolean,
  gamesActive: boolean,
): number {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const dock = ref.current;
    const root = dock?.parentElement;
    if (!dock || !root || !visible) return;
    let sizeObserver: ResizeObserver | null = null;
    let observed: HTMLElement | null | undefined;
    const attach = () => {
      let rail: HTMLElement | null = null;
      for (const child of Array.from(root.children)) {
        if (child === dock) break;
        if (child instanceof HTMLElement && child.tagName === "ASIDE") rail = child;
      }
      // Games swaps navigation in one reserved column. Themes without a main
      // sidebar keep their normal full-width player, including on leaving Games.
      const gamesRail =
        gamesActive && rail
          ? root.querySelector<HTMLElement>(".games-workspace .games-library-sidebar")
          : null;
      const measured = gamesRail ?? rail;
      if (observed === measured) return;
      observed = measured;
      sizeObserver?.disconnect();
      sizeObserver = null;
      if (!measured) {
        setInset(0);
        return;
      }
      // A rail the theme takes out of flow reserves no width, so the dock stays full bleed.
      const apply = () => {
        const position = getComputedStyle(measured).position;
        const outOfFlow = position === "fixed" || position === "absolute";
        setInset(gamesActive && rail ? measured.offsetWidth : outOfFlow ? 0 : measured.offsetWidth);
      };
      apply();
      sizeObserver = new ResizeObserver(apply);
      sizeObserver.observe(measured);
    };
    attach();
    const treeObserver = new MutationObserver(attach);
    treeObserver.observe(root, { childList: true, subtree: gamesActive });
    return () => {
      treeObserver.disconnect();
      sizeObserver?.disconnect();
    };
  }, [ref, visible, collapsed, gamesActive]);
  return inset;
}
