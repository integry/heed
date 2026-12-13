import { useSyncExternalStore } from "react";

/**
 * Wider screens than a phone; phones get the List | Radar switch. Matches the
 * CSS breakpoint (max-width: 760px) and the app's other desktop checks.
 */
export const DESKTOP_QUERY = "(min-width: 761px)";
export const PHONE_TAB_KEY = "heed.phoneTab";
export type PhoneTab = "list" | "radar";

function phoneQuery() {
  return typeof window.matchMedia === "function"
    ? window.matchMedia(DESKTOP_QUERY)
    : undefined;
}

function subscribe(change: () => void) {
  const query = phoneQuery();
  query?.addEventListener?.("change", change);
  return () => query?.removeEventListener?.("change", change);
}

/** Whether the screen is phone-sized. */
export function usePhone() {
  return useSyncExternalStore(
    subscribe,
    () => {
      const query = phoneQuery();
      return query ? !query.matches : false;
    },
    () => false,
  );
}

/** The phone tab chosen on this device; the list by default. */
export function readPhoneTab(): PhoneTab {
  try {
    return localStorage.getItem(PHONE_TAB_KEY) === "radar" ? "radar" : "list";
  } catch {
    return "list";
  }
}

export function savePhoneTab(tab: PhoneTab) {
  try {
    localStorage.setItem(PHONE_TAB_KEY, tab);
  } catch {
    // Private browsing can refuse storage. The choice lasts for this visit.
  }
}
