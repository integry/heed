import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceMenu } from "./WorkspaceMenu";

afterEach(cleanup);

function renderMenu(props: Partial<Parameters<typeof WorkspaceMenu>[0]> = {}) {
  const actions = {
    addItem: vi.fn(),
    openHistory: vi.fn(),
    openHidden: vi.fn(),
    toggleFinished: vi.fn(),
    openAgents: vi.fn(),
    openGuidance: vi.fn(),
  };
  const outside = vi.fn();
  const view = render(
    <>
      <WorkspaceMenu
        wordmark={<span className="wordmark">heed</span>}
        lensId="radar"
        addDisabled={false}
        hiddenCount={0}
        showFinished={false}
        guidanceDisabled={false}
        version="1.2.3"
        {...actions}
        {...props}
      />
      <div
        data-testid="outside"
        onPointerDown={outside}
        onMouseDown={outside}
        onClick={outside}
      />
    </>,
  );
  const trigger = screen.getByRole("button", { name: "Heed workspace menu" });
  const menu = () => screen.queryByRole("menu", { name: "Workspace" });
  return { ...view, actions, outside, trigger, menu };
}

it("opens from a real button trigger as a grouped menu with the version", () => {
  const { trigger, menu } = renderMenu({ hiddenCount: 1 });
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(menu()).toBeNull();
  expect(trigger.textContent).toContain("▾");

  fireEvent.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const open = menu()!;
  expect(
    screen.getAllByRole("menuitem").map((item) => item.textContent),
  ).toEqual([
    "Add item…",
    "History",
    "Hidden items · 1",
    "Agents…",
    "Guidance",
  ]);
  expect(
    screen
      .getAllByRole("group")
      .map((group) => group.getAttribute("aria-label")),
  ).toEqual(["Add", "View", "Setup"]);
  expect(screen.getAllByRole("separator")).toHaveLength(2);
  expect(open.lastElementChild?.textContent).toBe("Heed 1.2.3");
  expect(open.lastElementChild?.className).toBe("heed-version");
  // Settings appears only when the host adds screens.
  expect(screen.queryByRole("menuitem", { name: "Settings" })).toBeNull();
});

it("shows the finished-items toggle's checked state", () => {
  const { trigger, actions, rerender } = renderMenu();
  fireEvent.click(trigger);
  const toggle = screen.getByRole("menuitemcheckbox", {
    name: "Show finished items",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.textContent).not.toContain("✓");
  fireEvent.click(toggle);
  expect(actions.toggleFinished).toHaveBeenCalledOnce();

  rerender(
    <WorkspaceMenu
      wordmark="heed"
      lensId="radar"
      addDisabled={false}
      hiddenCount={0}
      showFinished
      guidanceDisabled={false}
      version="1.2.3"
      {...actions}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Heed workspace menu" }));
  const checked = screen.getByRole("menuitemcheckbox", {
    name: "Show finished items",
  });
  expect(checked.getAttribute("aria-checked")).toBe("true");
  expect(checked.textContent).toContain("✓");
});

it("closes on an outside pointerdown, which goes no further", () => {
  const { trigger, menu, outside } = renderMenu();
  fireEvent.click(trigger);
  expect(menu()).not.toBeNull();
  const target = screen.getByTestId("outside");
  fireEvent.pointerDown(target);
  fireEvent.mouseDown(target);
  fireEvent.click(target);
  expect(menu()).toBeNull();
  expect(outside).not.toHaveBeenCalled();

  // Only that gesture: the next click reaches the page again.
  fireEvent.pointerDown(target);
  fireEvent.click(target);
  expect(outside).toHaveBeenCalledTimes(2);
});

it("closes on Escape and returns focus to the trigger", () => {
  const { trigger, menu } = renderMenu();
  fireEvent.click(trigger);
  expect(document.activeElement?.textContent).toBe("Add item…");
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("closes when an item is chosen, and runs it", () => {
  const { trigger, menu, actions } = renderMenu();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitem", { name: "Agents…" }));
  expect(menu()).toBeNull();
  expect(actions.openAgents).toHaveBeenCalledOnce();
});

it("closes when the lens changes", () => {
  const { trigger, menu, actions, rerender } = renderMenu();
  fireEvent.click(trigger);
  expect(menu()).not.toBeNull();
  rerender(
    <WorkspaceMenu
      wordmark="heed"
      lensId="list"
      addDisabled={false}
      hiddenCount={0}
      showFinished={false}
      guidanceDisabled={false}
      version="1.2.3"
      {...actions}
    />,
  );
  expect(menu()).toBeNull();
});

it("moves between items with the arrow keys, Home and End", () => {
  const { trigger } = renderMenu({
    guidanceDisabled: true,
    openSettings: vi.fn(),
  });
  const focused = () => document.activeElement?.textContent;
  // ArrowDown on the trigger opens the menu at its first item.
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(focused()).toBe("Add item…");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(focused()).toBe("History");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(focused()).toBe("Hidden items");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(focused()).toBe("Show finished items");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(focused()).toBe("Agents…");
  // Disabled Guidance is skipped.
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(focused()).toBe("Settings");
  // Wraps around both ways.
  fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
  expect(focused()).toBe("Add item…");
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  expect(focused()).toBe("Settings");
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(focused()).toBe("Add item…");
  fireEvent.keyDown(document.activeElement!, { key: "End" });
  expect(focused()).toBe("Settings");
});
