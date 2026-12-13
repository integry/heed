import { useEffect, useEffectEvent } from "react";
import { PHONE_TAP_MS, PHONE_TAP_SLOP } from "./use-canvas-drag";

/** The open item card on a phone's Radar view: a bottom sheet. */
export const PHONE_SHEET = ".attention-stream[data-card]";
/** Its grab handle, which a mouse or pen can also drag down. */
export const PHONE_SHEET_HANDLE = ".phone-sheet-handle";

/** A swipe down this far, in CSS pixels, closes the sheet... */
export const SHEET_SWIPE_CLOSE = 80;
/** ...as does a quicker flick, in pixels a millisecond, past the tap slop. */
export const SHEET_FLICK_SPEED = 0.5;

/**
 * Where a tap leaves the sheet open: the radar's bubbles and their labels
 * (a tap there opens that item instead), the text line and its dock (which
 * act on the open item), dialogs, popovers and toasts.
 */
const KEEPS_SHEET = [
  "[data-radar-bubble]",
  "[data-label-for]",
  ".attention-footer",
  ".attention-header",
  "dialog",
  "[role='dialog']",
  ".radar-popover",
  ".toast-region",
].join(", ");

/** Whether a swipe down the sheet closes it. */
export function sheetSwipeCloses(dy: number, dx: number, ms: number) {
  if (dy <= PHONE_TAP_SLOP || Math.abs(dx) > dy) return false;
  return dy >= SHEET_SWIPE_CLOSE || dy / Math.max(1, ms) >= SHEET_FLICK_SPEED;
}

/**
 * Whether the sheet, or something scrolling inside it under `target` (the
 * card's body), is scrolled down: a swipe down there scrolls it back up
 * rather than closing the sheet.
 */
export function scrolledInSheet(target: EventTarget | null, sheet: Element) {
  if (!(target instanceof Element) || !sheet.contains(target)) return false;
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node.scrollTop > 0) return true;
    if (node === sheet) break;
  }
  return false;
}

/** Whether a press released here, after this long, was a tap. */
export function isTap(dx: number, dy: number, ms: number) {
  return Math.hypot(dx, dy) <= PHONE_TAP_SLOP && ms <= PHONE_TAP_MS * 2;
}

/** How long a closing tap's click may lag its pointerup and still be swallowed. */
export const SWALLOW_CLICK_MS = 500;

/**
 * Swallows the next click, the one a tap that just closed the sheet is about
 * to fire. Closing re-renders with the sheet shut and removes the sheet's own
 * listeners before that click arrives, so this one-shot listener lives on its
 * own: it ends with that click, the next press, or after `SWALLOW_CLICK_MS`.
 */
function swallowNextClick() {
  const options = { capture: true } as const;
  const stop = () => {
    clearTimeout(timer);
    document.removeEventListener("click", click, options);
    document.removeEventListener("pointerdown", stop, options);
  };
  function click(event: MouseEvent) {
    stop();
    event.stopPropagation();
    event.preventDefault();
  }
  const timer = setTimeout(stop, SWALLOW_CLICK_MS);
  document.addEventListener("click", click, options);
  document.addEventListener("pointerdown", stop, options);
}

/**
 * Closes the phone's bottom sheet (the open item card over the radar) on a
 * tap outside it, or a swipe down from its top or its handle. Its own ×
 * closes it as everywhere else. A tap on the radar's empty space only
 * closes the sheet: it does not also start a new item there.
 */
export function usePhoneSheet(open: boolean, close: () => void) {
  const onClose = useEffectEvent(close);
  useEffect(() => {
    if (!open) return;
    const sheetOf = (target: EventTarget | null) =>
      target instanceof Element
        ? target.closest<HTMLElement>(PHONE_SHEET)
        : null;
    let swipe: {
      sheet: HTMLElement;
      x: number;
      y: number;
      time: number;
      id: number | "touch";
      dy: number;
    } | null = null;
    let outside: { x: number; y: number; time: number; id: number } | null =
      null;

    const follow = (dy: number) => {
      if (!swipe) return;
      swipe.dy = dy;
      swipe.sheet.style.transform =
        dy > 0 ? `translateY(${Math.round(dy)}px)` : "";
    };
    const finish = (x: number, y: number, time: number) => {
      if (!swipe) return;
      const { sheet } = swipe;
      const closes = sheetSwipeCloses(
        y - swipe.y,
        x - swipe.x,
        time - swipe.time,
      );
      swipe = null;
      sheet.style.transform = "";
      if (closes) onClose();
    };

    function pointerDown(event: PointerEvent) {
      if (!event.isPrimary) return;
      const sheet = sheetOf(event.target);
      if (sheet) {
        // Touch swipes are followed by touch events, which scrolling does
        // not cancel; a mouse or pen drags the handle.
        if (
          event.pointerType !== "touch" &&
          (event.target as Element).closest(PHONE_SHEET_HANDLE)
        ) {
          swipe = {
            sheet,
            x: event.clientX,
            y: event.clientY,
            time: event.timeStamp,
            id: event.pointerId,
            dy: 0,
          };
          event.preventDefault();
        }
        return;
      }
      if (event.target instanceof Element && event.target.closest(KEEPS_SHEET))
        return;
      outside = {
        x: event.clientX,
        y: event.clientY,
        time: event.timeStamp,
        id: event.pointerId,
      };
    }
    function pointerMove(event: PointerEvent) {
      if (swipe?.id === event.pointerId) follow(event.clientY - swipe.y);
    }
    function pointerUp(event: PointerEvent) {
      if (swipe?.id === event.pointerId) {
        finish(event.clientX, event.clientY, event.timeStamp);
        return;
      }
      const press = outside;
      outside = null;
      if (
        press?.id !== event.pointerId ||
        !isTap(
          event.clientX - press.x,
          event.clientY - press.y,
          event.timeStamp - press.time,
        )
      )
        return;
      // A tap on the radar's empty space would also start an item there.
      if (event.target instanceof Element && event.target.closest(".radar-svg"))
        swallowNextClick();
      onClose();
    }
    function pointerCancel(event: PointerEvent) {
      if (outside?.id === event.pointerId) outside = null;
      if (swipe?.id === event.pointerId) {
        swipe.sheet.style.transform = "";
        swipe = null;
      }
    }
    function touchStart(event: TouchEvent) {
      const sheet = sheetOf(event.target);
      if (!sheet || event.touches.length !== 1) return;
      // From the handle, or anywhere while the card is scrolled to its top.
      const handle =
        event.target instanceof Element &&
        Boolean(event.target.closest(PHONE_SHEET_HANDLE));
      if (!handle && scrolledInSheet(event.target, sheet)) return;
      const [touch] = event.touches;
      swipe = {
        sheet,
        x: touch.clientX,
        y: touch.clientY,
        time: event.timeStamp,
        id: "touch",
        dy: 0,
      };
    }
    function touchMove(event: TouchEvent) {
      if (swipe?.id !== "touch") return;
      const [touch] = event.touches;
      if (!touch) return;
      const dy = touch.clientY - swipe.y;
      // Scrolling the card up is the card's own: the swipe ends there.
      if (dy < 0 || scrolledInSheet(event.target, swipe.sheet)) {
        follow(0);
        swipe = null;
        return;
      }
      follow(dy);
      if (dy > PHONE_TAP_SLOP && event.cancelable) event.preventDefault();
    }
    function touchEnd(event: TouchEvent) {
      if (swipe?.id !== "touch") return;
      const [touch] = event.changedTouches;
      if (touch) finish(touch.clientX, touch.clientY, event.timeStamp);
      else follow(0);
      swipe = null;
    }

    const options = { capture: true } as const;
    document.addEventListener("pointerdown", pointerDown, options);
    document.addEventListener("pointermove", pointerMove, options);
    document.addEventListener("pointerup", pointerUp, options);
    document.addEventListener("pointercancel", pointerCancel, options);
    document.addEventListener("touchstart", touchStart, {
      capture: true,
      passive: true,
    });
    document.addEventListener("touchmove", touchMove, {
      capture: true,
      passive: false,
    });
    document.addEventListener("touchend", touchEnd, options);
    document.addEventListener("touchcancel", touchEnd, options);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, options);
      document.removeEventListener("pointermove", pointerMove, options);
      document.removeEventListener("pointerup", pointerUp, options);
      document.removeEventListener("pointercancel", pointerCancel, options);
      document.removeEventListener("touchstart", touchStart, options);
      document.removeEventListener("touchmove", touchMove, options);
      document.removeEventListener("touchend", touchEnd, options);
      document.removeEventListener("touchcancel", touchEnd, options);
      const sheet = document.querySelector<HTMLElement>(PHONE_SHEET);
      if (sheet) sheet.style.transform = "";
    };
  }, [open]);
}
