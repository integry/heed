import { type ReactNode, useEffect } from "react";
import { useMenu } from "./menu-keys";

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
  /** @deprecated Hosts move these controls into `accountMenu`. */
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
  /**
   * Present only when the host adds settings screens and has no account
   * menu (Settings then lives there instead).
   */
  openSettings?: () => void;
  version: string;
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

  useEffect(() => setOpen(false), [lensId, setOpen]);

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
        onKeyDown={onTriggerKeyDown}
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
          <Row onSelect={choose(openAgents)}>Agents</Row>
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
