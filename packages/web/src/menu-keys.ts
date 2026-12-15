import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { useDismiss } from "./popover";

/** Everything in a menu that can take focus, in order. */
export const MENU_ITEMS =
  "[role=menuitem]:not(:disabled), [role=menuitemcheckbox]:not(:disabled), button:not(:disabled), a[href]";

/**
 * The keyboard and dismissal behaviour every `role=menu` popover shares (the
 * heed ▾ menu and the account menu): ArrowDown/ArrowUp on the trigger open it
 * at the first or last item, arrows, Home and End move inside it, Tab
 * closes it, and Escape or a pointerdown outside closes it with focus back
 * on the trigger.
 */
export function useMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  // Where focus goes when the menu opens: the first item or, from ArrowUp,
  // the last.
  const focusOnOpen = useRef<"first" | "last">("first");

  useDismiss({
    open,
    root,
    trigger,
    close: () => setOpen(false),
    consume: true,
  });

  useEffect(() => {
    if (!open) return;
    const items = menuItems();
    const item = focusOnOpen.current === "last" ? items.at(-1) : items[0];
    item?.focus({ preventScroll: true });
    focusOnOpen.current = "first";
  }, [open]);

  function menuItems() {
    return [...(menu.current?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? [])];
  }

  function onTriggerKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    focusOnOpen.current = event.key === "ArrowUp" ? "last" : "first";
    if (open)
      menuItems()
        .at(event.key === "ArrowUp" ? -1 : 0)
        ?.focus();
    else setOpen(true);
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLElement>) {
    const items = menuItems();
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: number;
    switch (event.key) {
      case "ArrowDown":
        next = index < 0 ? 0 : (index + 1) % items.length;
        break;
      case "ArrowUp":
        next =
          index < 0
            ? items.length - 1
            : (index - 1 + items.length) % items.length;
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      case "Tab":
        // Leaving the menu closes it, as choosing would.
        setOpen(false);
        return;
      default:
        return;
    }
    event.preventDefault();
    items[next]!.focus({ preventScroll: true });
  }

  return {
    open,
    setOpen,
    root,
    trigger,
    menu,
    menuId,
    onTriggerKeyDown,
    onMenuKeyDown,
  };
}
