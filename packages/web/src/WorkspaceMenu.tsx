import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useDismiss } from "./popover";

/** Everything in the menu that can take focus, in order. */
const ITEMS =
  "[role=menuitem]:not(:disabled), [role=menuitemcheckbox]:not(:disabled), button:not(:disabled), a[href]";

function Row({
  children,
  onSelect,
  disabled,
}: {
  children: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className="workspace-menu-item"
      tabIndex={-1}
      disabled={disabled}
      onClick={onSelect}
    >
      {children}
    </button>
  );
}

/**
 * The menu under the "heed" wordmark: Add item, the views (History, Hidden
 * items, finished items) and setup (Agents, Guidance, Settings), with the
 * version at the foot. It closes on a pointerdown outside (which goes no
 * further, so dismissing it never acts on the radar underneath), on Escape,
 * on choosing an item and when the lens changes.
 */
export function WorkspaceMenu({
  wordmark,
  lensId,
  headerStart,
  headerEnd,
  backToRadar,
  addItem,
  addDisabled,
  openHistory,
  openHidden,
  hiddenCount,
  showFinished,
  toggleFinished,
  openAgents,
  openGuidance,
  guidanceDisabled,
  openSettings,
  version,
}: {
  wordmark: ReactNode;
  /** The menu closes when this changes. */
  lensId: string;
  headerStart?: ReactNode;
  headerEnd?: ReactNode;
  backToRadar?: () => void;
  addItem: () => void;
  addDisabled: boolean;
  openHistory: () => void;
  openHidden: () => void;
  hiddenCount: number;
  showFinished: boolean;
  toggleFinished: () => void;
  openAgents: () => void;
  openGuidance: () => void;
  guidanceDisabled: boolean;
  /** Present only when the host adds settings screens. */
  openSettings?: () => void;
  version: string;
}) {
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

  useEffect(() => setOpen(false), [lensId]);

  useEffect(() => {
    if (!open) return;
    const items = menuItems();
    const item = focusOnOpen.current === "last" ? items.at(-1) : items[0];
    item?.focus({ preventScroll: true });
    focusOnOpen.current = "first";
  }, [open]);

  function menuItems() {
    return [...(menu.current?.querySelectorAll<HTMLElement>(ITEMS) ?? [])];
  }

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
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

  /** Runs a menu item's action, closing the menu first. */
  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  return (
    <div className="wordmark-menu" ref={root} data-open={open || undefined}>
      <button
        ref={trigger}
        type="button"
        className="wordmark-trigger"
        aria-label="Heed workspace menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          focusOnOpen.current = event.key === "ArrowUp" ? "last" : "first";
          if (open)
            menuItems()
              .at(event.key === "ArrowUp" ? -1 : 0)
              ?.focus();
          else setOpen(true);
        }}
      >
        {wordmark}
        <span className="wordmark-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {/* Kept mounted while closed, so the host's slots keep their state. */}
      <div
        ref={menu}
        id={menuId}
        className="wordmark-actions"
        role="menu"
        aria-label="Workspace"
        hidden={!open}
        onKeyDown={onMenuKeyDown}
        onClick={(event) => {
          // The host's own controls in the slots close the menu too.
          if (
            event.target instanceof Element &&
            event.target.closest("button, a")
          )
            setOpen(false);
        }}
      >
        {headerStart && (
          <>
            <div className="workspace-menu-group workspace-menu-slot">
              {headerStart}
            </div>
            <div role="separator" className="workspace-menu-divider" />
          </>
        )}
        <div role="group" aria-label="Add" className="workspace-menu-group">
          <Row onSelect={choose(addItem)} disabled={addDisabled}>
            Add item…
          </Row>
        </div>
        <div role="separator" className="workspace-menu-divider" />
        <div role="group" aria-label="View" className="workspace-menu-group">
          {backToRadar && (
            <Row onSelect={choose(backToRadar)}>Back to Radar</Row>
          )}
          <Row onSelect={choose(openHistory)}>History</Row>
          <Row onSelect={choose(openHidden)}>
            <span>
              Hidden items
              {hiddenCount > 0 && (
                <span className="workspace-menu-count"> · {hiddenCount}</span>
              )}
            </span>
          </Row>
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={showFinished}
            className="workspace-menu-item"
            tabIndex={-1}
            onClick={choose(toggleFinished)}
          >
            <span>Show finished items</span>
            <span className="workspace-menu-check" aria-hidden="true">
              {showFinished ? "✓" : ""}
            </span>
          </button>
        </div>
        <div role="separator" className="workspace-menu-divider" />
        <div role="group" aria-label="Setup" className="workspace-menu-group">
          <Row onSelect={choose(openAgents)}>Agents…</Row>
          <Row onSelect={choose(openGuidance)} disabled={guidanceDisabled}>
            Guidance
          </Row>
          {openSettings && <Row onSelect={choose(openSettings)}>Settings</Row>}
        </div>
        {headerEnd && (
          <>
            <div role="separator" className="workspace-menu-divider" />
            <div className="workspace-menu-group workspace-menu-slot">
              {headerEnd}
            </div>
          </>
        )}
        <small className="heed-version">Heed {version}</small>
      </div>
    </div>
  );
}
