import { type MouseEvent, type ReactNode } from "react";
import { useMenu } from "./menu-keys";

/** A click on the host's own button or link closes the menu. */
function choseItem(event: MouseEvent) {
  return (
    event.target instanceof Element &&
    Boolean(event.target.closest("button, a[href]"))
  );
}

/**
 * The account at the top right of a desktop header: a 28 px round trigger
 * holding the host's picture, and a right-aligned `role=menu` popover with
 * the host's items. It shares the heed ▾ menu's keyboard handling. The
 * engine renders it only when the host supplies `accountMenu`.
 */
export function AccountMenu({
  trigger: picture,
  children,
}: {
  /** The host's picture, drawn inside the round trigger. */
  trigger: ReactNode;
  /** The host's menu items. */
  children: ReactNode;
}) {
  const {
    open,
    setOpen,
    root,
    trigger,
    menu,
    menuId,
    onTriggerKeyDown,
    onMenuKeyDown,
  } = useMenu();
  return (
    <div className="account-menu" ref={root} data-open={open || undefined}>
      <button
        ref={trigger}
        type="button"
        className="account-trigger"
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKeyDown}
      >
        {picture}
      </button>
      {/* Kept mounted while closed, so the host's items keep their state. */}
      <div
        ref={menu}
        id={menuId}
        className="account-actions"
        role="menu"
        aria-label="Account"
        hidden={!open}
        onKeyDown={onMenuKeyDown}
        onClick={(event) => {
          if (choseItem(event)) setOpen(false);
        }}
      >
        <div className="workspace-menu-group workspace-menu-slot">
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * The phone drawer's first row: the host's picture, name and workspace,
 * opening the same menu items beneath it. Choosing an item closes the
 * drawer through `chose`.
 */
export function AccountRow({
  row,
  children,
  chose,
}: {
  row: ReactNode;
  children: ReactNode;
  chose: () => void;
}) {
  const {
    open,
    setOpen,
    root,
    trigger,
    menu,
    menuId,
    onTriggerKeyDown,
    onMenuKeyDown,
  } = useMenu();
  return (
    <div className="account-row" ref={root} data-open={open || undefined}>
      <button
        ref={trigger}
        type="button"
        className="account-row-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKeyDown}
      >
        {row}
      </button>
      <div
        ref={menu}
        id={menuId}
        className="account-row-actions"
        role="menu"
        aria-label="Account"
        hidden={!open}
        onKeyDown={onMenuKeyDown}
        onClick={(event) => {
          if (!choseItem(event)) return;
          setOpen(false);
          chose();
        }}
      >
        <div className="workspace-menu-group workspace-menu-slot">
          {children}
        </div>
      </div>
    </div>
  );
}
