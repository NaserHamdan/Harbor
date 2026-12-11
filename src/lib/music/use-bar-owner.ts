import { useSyncExternalStore } from "react";
import { getPlayerBarOwner, subscribePlayerBarOwner, type PlayerBarOwner } from "./bar-owner";

/** Which player owns the bar, for components; bar-owner.ts itself stays free of React. */
export function usePlayerBarOwner(): PlayerBarOwner {
  return useSyncExternalStore(subscribePlayerBarOwner, getPlayerBarOwner, getPlayerBarOwner);
}
