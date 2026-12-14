import { useState, useSyncExternalStore } from "react";

function subscribe(update: () => void) {
  document.addEventListener("fullscreenchange", update);
  return () => document.removeEventListener("fullscreenchange", update);
}

export function FullScreenButton() {
  const active = useSyncExternalStore(
    subscribe,
    () => !!document.fullscreenElement,
  );
  const [failed, setFailed] = useState(false);
  const label = active ? "Exit full screen" : "Full screen";
  async function toggle() {
    setFailed(false);
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="radar-view-controls">
      <button type="button" aria-label={label} title={label} onClick={toggle}>
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path
            stroke="currentColor"
            strokeWidth="1.5"
            fill="none"
            d={
              active
                ? "M1 5h4V1m6 0v4h4M1 11h4v4m6 0v-4h4"
                : "M1 6V1h5m4 0h5v5M1 10v5h5m4 0h5v-5"
            }
          />
        </svg>
      </button>
      {failed && <span role="status">Full screen unavailable</span>}
    </div>
  );
}
