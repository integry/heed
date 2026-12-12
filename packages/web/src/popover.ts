import { type RefObject, useEffect, useEffectEvent } from "react";

/**
 * Closes an open popover or menu on a pointerdown outside `root`, and on
 * Escape (focus goes back to `trigger`). Both listen in the capture phase,
 * ahead of the workspace's own Escape handling and the radar's gestures.
 *
 * With `consume`, the outside pointerdown that closes the popover is used up:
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
      if (consume) {
        event.preventDefault();
        event.stopPropagation();
        swallowGesture();
      }
      onClose();
    }
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open, consume, root, trigger]);
}

/**
 * Stops the rest of a consumed pointer gesture (its mouse events and its
 * click) from reaching the page. It ends at that click, or at the next
 * pointerdown when the gesture never produced one (a drag off, a scroll).
 */
function swallowGesture() {
  const events = ["mousedown", "mouseup", "pointerup", "click"] as const;
  function swallow(event: Event) {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click") done();
  }
  function done() {
    for (const type of events)
      document.removeEventListener(type, swallow, true);
    document.removeEventListener("pointerdown", done, true);
  }
  for (const type of events) document.addEventListener(type, swallow, true);
  // Registered after the dismissing listener has run, so it sees only the
  // next gesture's pointerdown.
  queueMicrotask(() => document.addEventListener("pointerdown", done, true));
}
