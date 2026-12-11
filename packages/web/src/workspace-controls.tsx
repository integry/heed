import { useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import type { createWorkspaceConnection } from "./workspace-connection";

export type SaveMutation = ReturnType<typeof createWorkspaceConnection>["save"];

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  async function run(action: () => Promise<unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : "The request failed.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return { busy, error, run };
}

/**
 * The one close control every dialog and the item card use: a borderless ×
 * in a fixed 28 px square in the top-right corner, ringed only for keyboard
 * focus. Escape does the same.
 */
export function CloseButton({
  label = "Close",
  disabled,
  onClick,
}: {
  label?: string;
  disabled?: boolean;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      className="close-control"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      ×
    </button>
  );
}

export function Panel({
  title,
  close,
  className,
  busy = false,
  children,
}: {
  title: string;
  close: () => void;
  className?: string;
  busy?: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    // The dialog's main field, when it marks one, takes focus on open rather
    // than the close control (showModal focuses the first control). With no
    // such field the dialog itself takes it, so × never opens ringed.
    const field =
      dialog.current?.querySelector<HTMLElement>("[data-autofocus]") ??
      dialog.current;
    field?.focus({ preventScroll: true });
  }, []);
  return (
    <dialog
      ref={dialog}
      className={className}
      tabIndex={-1}
      onClose={close}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      aria-labelledby="panel-title"
    >
      <div className="panel-heading">
        <h2 id="panel-title">{title}</h2>
        <CloseButton disabled={busy} onClick={close} />
      </div>
      {children}
    </dialog>
  );
}

export function parseInstant(value: string) {
  return Date.parse(
    value.includes(" ") ? value.replace(" ", "T") + "Z" : value,
  );
}

export function dateLabel(value: string, timezone: string) {
  const instant = parseInstant(value);
  return Number.isFinite(instant)
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: timezone,
      }).format(instant)
    : value;
}

function timeFormatter(timezone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
}

function localTime(instant: number, formatter: Intl.DateTimeFormat) {
  return formatter.format(instant).replace(" ", "T");
}

/**
 * The same wall-clock time as `value`, on `date` in the workspace timezone.
 * A time that falls in a clock change on that day moves to noon.
 */
export function timeOnDate(value: string, date: string, timezone: string) {
  const instant = parseInstant(value);
  const clock = Number.isFinite(instant)
    ? localTime(instant, timeFormatter(timezone)).slice(11, 16)
    : "12:00";
  try {
    return timeInputInstant(`${date}T${clock}`, timezone);
  } catch {
    return timeInputInstant(`${date}T12:00`, timezone);
  }
}

export function timeInputInstant(value: string, timezone: string) {
  const wallTime = Date.parse(value + "Z");
  if (!Number.isFinite(wallTime)) throw new Error("Enter a date and time.");
  const formatter = timeFormatter(timezone);
  const day = 86_400_000;
  // Check both offsets around a clock change. A repeated time uses its earlier occurrence.
  for (const probe of [wallTime - day, wallTime + day]) {
    const offset = Date.parse(localTime(probe, formatter) + "Z") - probe;
    const instant = wallTime - offset;
    if (localTime(instant, formatter).slice(0, 16) === value)
      return new Date(instant).toISOString();
  }
  throw new Error("That time falls in a clock change. Choose another time.");
}
