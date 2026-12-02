import { useEffect, useEffectEvent, useRef, useState } from "react";

/**
 * A view opened on top of the radar: an item's own radar, or the graph. The
 * graph shows a goal, or the chain of `id` with `chain`; a URL does not say
 * which. With a null `id` it is the goal list.
 */
export type OpenView =
  | { kind: "item"; id: string }
  | { kind: "graph"; id: string | null; chain?: boolean };

/** The key in history.state that holds an entry's open views, outermost first. */
const STATE_KEY = "heedViews";

function viewHash({ kind, id }: OpenView) {
  return id === null ? `#${kind}` : `#${kind}-${encodeURIComponent(id)}`;
}

/** Tells views apart, including graphs that share a hash. */
function viewKey(view: OpenView) {
  const chain = view.kind === "graph" && view.chain;
  return viewHash(view) + (chain ? ":chain" : "");
}

function parseHash(hash: string): OpenView | null {
  if (hash === "#graph") return { kind: "graph", id: null };
  const match = /^#(item|graph)-(.+)$/.exec(hash);
  if (!match) return null;
  try {
    const id = decodeURIComponent(match[2]);
    return match[1] === "item" ? { kind: "item", id } : { kind: "graph", id };
  } catch {
    return null;
  }
}

function historyState() {
  const state: unknown = window.history.state;
  return state && typeof state === "object"
    ? (state as Record<string, unknown>)
    : {};
}

function storedViews(): OpenView[] | null {
  const views = historyState()[STATE_KEY];
  return Array.isArray(views) ? (views as OpenView[]) : null;
}

function write(method: "pushState" | "replaceState", views: OpenView[]) {
  const { pathname, search } = window.location;
  const last = views.at(-1);
  window.history[method](
    { ...historyState(), [STATE_KEY]: views },
    "",
    pathname + search + (last ? viewHash(last) : ""),
  );
}

/**
 * Keeps one browser history entry per open view, so the back button goes up
 * one level. `views` is what is on screen, outermost first; `apply` shows the
 * views of the entry the person navigated to, or of the URL on load. Nothing
 * happens until `ready`, when the workspace's items are known.
 */
export function useViewHistory(
  views: OpenView[],
  ready: boolean,
  apply: (views: OpenView[]) => void,
) {
  const [applied, setApplied] = useState(false);
  // Navigations that changed nothing on screen still need the entry corrected.
  const [navigations, setNavigations] = useState(0);
  const traversing = useRef(false);

  function applyEntry() {
    const view = parseHash(window.location.hash);
    apply(storedViews() ?? (view ? [view] : []));
  }

  const load = useEffectEvent(applyEntry);
  useEffect(() => {
    if (!ready) return;
    load();
    setApplied(true);
  }, [ready]);

  const sync = useEffectEvent(() => {
    if (traversing.current) return;
    const stored = storedViews();
    // A link or an edited address: put the plain radar under what it opens.
    if (!stored && parseHash(window.location.hash)) write("replaceState", []);
    const current = stored ?? [];
    let common = 0;
    while (
      common < current.length &&
      common < views.length &&
      viewKey(current[common]) === viewKey(views[common])
    )
      common++;
    if (common < current.length) {
      if (current.length === views.length && common === views.length - 1) {
        write("replaceState", views);
      } else {
        // Leaving goes back over the entries; popstate finishes the rest.
        traversing.current = true;
        window.history.go(common - current.length);
      }
      return;
    }
    for (; common < views.length; common++)
      write("pushState", views.slice(0, common + 1));
  });
  const key = views.map(viewKey).join("/");
  useEffect(() => {
    if (applied) sync();
  }, [applied, key, navigations]);

  const onPopState = useEffectEvent(() => {
    if (traversing.current) {
      traversing.current = false;
      sync();
      return;
    }
    if (!applied) return;
    applyEntry();
    setNavigations((count) => count + 1);
  });
  useEffect(() => {
    const listener = () => onPopState();
    window.addEventListener("popstate", listener);
    return () => window.removeEventListener("popstate", listener);
  }, []);
}
