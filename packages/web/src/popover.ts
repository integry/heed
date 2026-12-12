import { type RefObject, useEffect, useEffectEvent } from "react";

/**
 * Closes an open popover or menu on a pointerdown outside `root`, and on
 * Escape (focus goes back to `trigger`). Both listen in the capture phase,
 * ahead of the workspace's own Escape handling and the radar's gestures.
 *
 * Listen on the window before the phone sheet observes a press on the
 * document. On touch (or for every pointer with `consume`), the outside
 * pointerdown that closes the popover is used up:
 * it, the mouse events and the click that follow it never reach what is
 * underneath, so a click that only dismisses never also starts something
 * there (a radar draft, a rotation, a selection).
 */
export function useDismiss({
  open,
  root,
  trigger,
  close,
  consume = false,
}: {
  open: boolean;
  root: RefObject<HTMLElement | null>;
  trigger?: RefObject<HTMLElement | null>;
  close: () => void;
  consume?: boolean;
}) {
  const onClose = useEffectEvent(close);
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      trigger?.current?.focus({ preventScroll: true });
    }
    function onPointerDown(event: PointerEvent) {
      if (
        !(event.target instanceof Node) ||
        root.current?.contains(event.target)
      )
        return;
      consumeDismissal(event, consume);
      onClose();
    }
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, consume, root, trigger]);
}

/**
 * Stops the rest of a consumed pointer gesture (its mouse events and its
 * click) from reaching the page. It ends at that click, or at the next
 * pointerdown when the gesture never produced one (a drag off, a scroll).
 */
export function consumeDismissal(event: PointerEvent, allPointers = false) {
  if (!allPointers && event.pointerType !== "touch") return;
  event.preventDefault();
  event.stopPropagation();
  const events = ["mousedown", "mouseup", "pointerup", "click"] as const;
  function swallow(event: Event) {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click") done();
  }
  function done() {
    for (const type of events)
      document.removeEventListener(type, swallow, true);
    window.removeEventListener("pointerdown", done, true);
    document.removeEventListener("keydown", done, true);
    document.removeEventListener("pointercancel", done, true);
  }
  for (const type of events) document.addEventListener(type, swallow, true);
  document.addEventListener("keydown", done, true);
  document.addEventListener("pointercancel", done, true);
  // Registered after the dismissing listener has run, so it sees only the
  // next gesture's pointerdown.
  queueMicrotask(() => window.addEventListener("pointerdown", done, true));
}
