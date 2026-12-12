import { useCallback, useEffect, useMemo, useState } from "react";

const TOAST_MS = 8000;
const BRIEF_TOAST_MS = 2500;

export interface ToastMessage {
  text: string;
  undo?: () => void;
  /** A handoff's countdown or acknowledgement belongs to the question,
   * not the conversation: it neither reopens nor closes with chat. */
  handoff?: boolean;
  /** Clears sooner than other messages. */
  brief?: boolean;
  /** Replaces the shown toast with the same key. Plain repeats use the text. */
  key?: string;
  /** Clears after this many milliseconds and shows a bar draining to zero. */
  countdown?: number;
  /**
   * A view change's one-line note ("Zoomed into Today · Undo"). The text line
   * draws it in its own row, in flow, so it never covers the radar toolbar.
   */
  quiet?: boolean;
}

export type Toast = ToastMessage & { id: number };

export interface Toasts {
  show: (message: ToastMessage) => number;
  dismiss: (id: number) => void;
  clear: () => void;
}

let sequence = 0;

/** The workspace's confirmations, newest first. The actions are stable. */
export function useToasts() {
  const [list, setList] = useState<readonly Toast[]>([]);
  const actions = useMemo<Toasts>(
    () => ({
      show(message) {
        const id = ++sequence;
        const key = message.key ?? (message.undo ? undefined : message.text);
        setList((current) => [
          { ...message, key, id },
          ...current.filter((toast) => !key || toast.key !== key),
        ]);
        return id;
      },
      dismiss(id) {
        setList((current) => current.filter((toast) => toast.id !== id));
      },
      clear() {
        setList((current) => (current.length ? [] : current));
      },
    }),
    [],
  );
  return { list, actions };
}

function ToastRow({
  toast,
  dismiss,
}: {
  toast: Toast;
  dismiss: Toasts["dismiss"];
}) {
  const { id, text, undo, brief, countdown } = toast;
  const close = useCallback(() => dismiss(id), [dismiss, id]);
  useEffect(() => {
    const timer = setTimeout(
      close,
      countdown ?? (brief ? BRIEF_TOAST_MS : TOAST_MS),
    );
    return () => clearTimeout(timer);
  }, [brief, countdown, close]);
  return (
    <div
      className="toast"
      role="status"
      data-countdown={countdown ? true : undefined}
    >
      <span>{text}</span>
      {undo && (
        <button
          type="button"
          className="subtle toast-undo"
          aria-label="Undo"
          onClick={() => {
            undo();
            close();
          }}
        >
          Undo
        </button>
      )}
      {countdown ? (
        <span
          className="toast-countdown"
          aria-hidden="true"
          style={{ animationDuration: `${countdown}ms` }}
        />
      ) : null}
    </div>
  );
}

/** The only place toasts are drawn: in flow above the chat card. */
export function ToastRegion({
  list,
  dismiss,
  className = "toast-region",
  label = "Confirmations",
}: {
  list: readonly Toast[];
  dismiss: Toasts["dismiss"];
  className?: string;
  label?: string;
}) {
  return (
    <section
      className={className}
      aria-label={label}
      // Using a toast must not count as chat activity.
      onClick={(event) => event.stopPropagation()}
    >
      {list.map((toast) => (
        <ToastRow key={toast.id} {...{ toast, dismiss }} />
      ))}
    </section>
  );
}
