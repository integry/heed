import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

const globe = ".radar-field > circle[data-band=backlog]";
const key = "heed.radarView";
const query = "(min-width: 1600px)";
function watch(change: () => void) {
  const media = window.matchMedia?.(query);
  media?.addEventListener?.("change", change);
  return () => media?.removeEventListener?.("change", change);
}

function readView() {
  try {
    const saved = localStorage.getItem(key);
    return {
      large: saved === "large" || saved === "pinned",
      pinned: saved === "pinned",
    };
  } catch {
    return { large: false, pinned: false };
  }
}

/** Session shell and workspace read the same preference before their first paint. */
export function useLargeView(
  radar: boolean,
  shell?: RefObject<HTMLElement | null>,
) {
  const wide = useSyncExternalStore(
    watch,
    () => !!window.matchMedia?.(query).matches,
    () => false,
  );
  const [view, setView] = useState(readView);
  const available = radar && wide;
  const large = available && view.large;
  const first = useRef<{ box: DOMRect; ring?: DOMRect; dock?: DOMRect } | null>(
    null,
  );
  const animations = useRef<Animation[]>([]);
  const scroll = useRef<{
    node: HTMLElement;
    top: number;
    topWhenTaller?: number;
  } | null>(null);

  function change(next: boolean, pinned = false) {
    if (view.large === next && view.pinned === pinned) return;
    const frame = shell?.current?.querySelector<HTMLElement>(".radar-frame");
    first.current = frame
      ? {
          box: frame.getBoundingClientRect(),
          dock: shell?.current
            ?.querySelector(".command-controls")
            ?.getBoundingClientRect(),
          ring: frame.querySelector(globe)?.getBoundingClientRect(),
        }
      : null;
    for (const animation of animations.current) animation.cancel();
    const rail =
      shell?.current?.querySelector<HTMLElement>(".attention-stream");
    if (next && !large && rail)
      scroll.current = { node: rail, top: rail.scrollTop };
    setView({ large: next, pinned });
    try {
      localStorage.setItem(
        key,
        next ? (pinned ? "pinned" : "large") : "normal",
      );
    } catch {
      // Storage disabled: the setting lasts for this visit.
    }
  }

  useLayoutEffect(() => {
    const from = first.current?.box;
    const ring = first.current?.ring;
    const dock = first.current?.dock;
    first.current = null;
    const frame = shell?.current?.querySelector<HTMLElement>(".radar-frame");
    const saved = scroll.current;
    if (!large && saved) {
      // A taller rail can clamp scrollTop, even while the stack covers it.
      if (
        saved.node.isConnected &&
        saved.node.scrollTop === saved.topWhenTaller
      )
        saved.node.scrollTop = saved.top;
      scroll.current = null;
    } else if (large && saved && saved.topWhenTaller === undefined) {
      saved.topWhenTaller = saved.node.scrollTop;
    }
    if (
      !frame?.animate ||
      !from?.width ||
      !from.height ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    // The lens measures in a layout effect. Let React commit its new
    // viewBox before reading the final bounds, still before paint.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled || !frame.isConnected) return;
      const to = frame.getBoundingClientRect();
      if (!to.width || !to.height) return;
      const next = frame.querySelector(globe)?.getBoundingClientRect();
      const timing = { duration: 270, easing: "cubic-bezier(.2,.7,.25,1)" };
      const sx = from.width / to.width;
      const sy = from.height / to.height;
      animations.current = [
        frame.animate(
          [
            {
              transformOrigin: "top left",
              transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${sx},${sy})`,
            },
            { transformOrigin: "top left", transform: "none" },
          ],
          timing,
        ),
      ];
      // Align the actual input row, not the prompts above it (which vanish
      // in focus view). Keep replies attached as the bar tracks the radar.
      const bar = shell?.current?.querySelector<HTMLElement>(".command-bar");
      const line = bar
        ?.querySelector(".command-controls")
        ?.getBoundingClientRect();
      if (dock && line && bar?.animate)
        animations.current.push(
          bar.animate(
            [
              {
                transform: `translate(${dock.left - line.left}px,${dock.top - line.top}px)`,
              },
              { transform: "none" },
            ],
            timing,
          ),
        );
      // The card stretches in two axes, but its globe should stay round
      // and start at exactly the old centre, including asymmetric gutters.
      const chart = frame.querySelector<HTMLElement>(".radar-chart");
      if (!chart?.animate || !ring?.width || !next?.width) return;
      const x =
        (ring.left - from.left + ring.width / 2) / sx -
        (next.left - to.left + next.width / 2);
      const y =
        (ring.top - from.top + ring.height / 2) / sy -
        (next.top - to.top + next.height / 2);
      const scale = ring.width / next.width;
      const origin = `${next.left - to.left + next.width / 2 - frame.clientLeft}px ${next.top - to.top + next.height / 2 - frame.clientTop}px`;
      animations.current.push(
        chart.animate(
          [
            {
              transformOrigin: origin,
              transform: `translate(${x}px,${y}px) scale(${scale / sx},${scale / sy})`,
            },
            { transformOrigin: origin, transform: "none" },
          ],
          timing,
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [large, view.pinned, shell]);

  return { available, large, pinned: view.pinned, change };
}

export function LargeViewControls({
  view,
}: {
  view: ReturnType<typeof useLargeView>;
}) {
  const { large, pinned, change } = view;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [failed, setFailed] = useState(false);
  const title = large ? "Normal view" : "Larger view";
  function fullscreen() {
    setOpen(false);
    setFailed(false);
    const root = document.documentElement;
    const request = document.fullscreenElement
      ? document.exitFullscreen()
      : root.requestFullscreen();
    request.catch(() => setFailed(true));
    trigger.current?.focus();
  }
  return (
    <div
      className="radar-view-controls"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      {large && (
        <button
          type="button"
          aria-pressed={pinned}
          onClick={() => change(true, !pinned)}
        >
          {pinned ? "Unpin rail" : "Pin rail"}
        </button>
      )}
      <button
        type="button"
        aria-pressed={large}
        aria-label={title}
        aria-keyshortcuts="F"
        title={title + " (F)"}
        onClick={() => {
          setOpen(false);
          change(!large);
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            stroke="currentColor"
            strokeWidth="1.5"
            fill="none"
            d={
              large
                ? "M1 5h4V1m6 0v4h4M1 11h4v4m6 0v-4h4"
                : "M1 6V1h5m4 0h5v5M1 10v5h5m4 0h5v-5"
            }
          />
        </svg>
      </button>
      {document.fullscreenEnabled && (
        <>
          <button
            ref={trigger}
            aria-label="View options"
            type="button"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
              setFailed(false);
            }}
          >
            ▾
          </button>
          {open && (
            <button
              className="radar-fullscreen"
              type="button"
              onClick={fullscreen}
            >
              {document.fullscreenElement ? "Exit full screen" : "Full screen"}
            </button>
          )}
          {failed && <span role="status">Full screen unavailable</span>}
        </>
      )}
    </div>
  );
}
