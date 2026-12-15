/// <reference types="node" />

import { readFileSync } from "node:fs";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SocketMessage } from "@heedwork/core";
import { App } from "./App";
import type { AccountSlotProps, MountAppOptions } from "./web-options";
import { snapshot } from "./workspace-fixtures";

class TestSocket extends EventTarget {
  static OPEN = 1;
  static current: TestSocket | undefined;
  readyState = TestSocket.OPEN;
  send = vi.fn();
  constructor() {
    super();
    TestSocket.current = this;
  }
  receive(message: SocketMessage) {
    act(() =>
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify(message) }),
      ),
    );
  }
  close() {
    this.readyState = 3;
  }
}

Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
  configurable: true,
  value(this: HTMLDialogElement) {
    this.open = true;
  },
});

const fetchMock = vi.fn();

function mockViewport(desktop: boolean) {
  vi.stubGlobal("matchMedia", (query: string) =>
    Object.assign(new EventTarget(), {
      matches: query === "(min-width: 761px)" ? desktop : false,
    }),
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("WebSocket", TestSocket);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2024-04-03T12:00:00Z"));
  fetchMock.mockImplementation(async (path: string) => {
    if (path === "/api/me")
      return Response.json({
        workspaceId: "launch",
        role: "owner",
        user: { id: "user-1", name: "Ada Host", email: "ada@example.test" },
        managed: true,
      });
    return Response.json([]);
  });
});

afterEach(() => {
  cleanup();
  TestSocket.current = undefined;
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

/** A stand-in for heed-cloud's account menu. */
const seen: AccountSlotProps[] = [];
function StubAccount(props: AccountSlotProps) {
  seen.push(props);
  const { part, user, workspaceId, openSettings, signOut } = props;
  if (part === "trigger") return <img alt="" src="data:," />;
  if (part === "row")
    return (
      <>
        <img alt="" src="data:," />
        <span>{user.name}</span>
        <small>{workspaceId}</small>
      </>
    );
  return (
    <>
      <button type="button" onClick={() => openSettings("usage")}>
        Usage & billing
      </button>
      <button type="button" onClick={() => openSettings()}>
        Settings
      </button>
      <button type="button" onClick={() => void signOut()}>
        Sign out
      </button>
    </>
  );
}

const hostScreens: MountAppOptions["extraSettingsScreens"] = [
  {
    id: "plan",
    label: "Plan",
    group: "usage",
    component: () => <p>Team plan</p>,
  },
];

async function open(options?: MountAppOptions) {
  render(<App options={options} />);
  await waitFor(() => expect(TestSocket.current).toBeDefined());
  TestSocket.current!.receive(snapshot);
  await screen.findByRole("textbox", { name: "Workspace command" });
}

function workspaceMenu() {
  const trigger = screen.getByRole("button", { name: "Heed workspace menu" });
  if (trigger.getAttribute("aria-expanded") !== "true")
    fireEvent.click(trigger);
  return screen.getByRole("menu", { name: "Workspace" });
}

it("shows no account at all without the host's accountMenu", async () => {
  mockViewport(true);
  await open({ extraSettingsScreens: hostScreens });
  expect(screen.queryByRole("button", { name: "Account menu" })).toBeNull();
  expect(document.querySelector(".account-menu")).toBeNull();
  // Settings stays in the heed ▾ menu.
  expect(
    within(workspaceMenu()).getByRole("menuitem", { name: "Settings" }),
  ).toBeTruthy();
});

it("puts the account trigger last in the top bar, after the agent pill, and moves Settings into it", async () => {
  mockViewport(true);
  await open({
    extraSettingsScreens: hostScreens,
    accountMenu: StubAccount,
  });
  const meta = document.querySelector(".attention-header .attention-meta")!;
  const trigger = screen.getByRole("button", { name: "Account menu" });
  expect(meta.lastElementChild).toBe(trigger.closest(".account-menu"));
  expect(meta.querySelector(".agent-status-menu")).toBeTruthy();
  expect(
    meta.querySelector(".agent-status-menu")!.compareDocumentPosition(trigger) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The heed ▾ menu no longer holds Settings.
  expect(
    within(workspaceMenu()).queryByRole("menuitem", { name: "Settings" }),
  ).toBeNull();
  // The host gets the same props as the other slots, plus the actions.
  const props = seen.at(-1)!;
  expect(props.workspaceId).toBe("launch");
  expect(props.user.name).toBe("Ada Host");
  expect(typeof props.openSettings).toBe("function");
  expect(typeof props.signOut).toBe("function");
});

it("opens Settings at a group, and signs out, from the account menu", async () => {
  mockViewport(true);
  const onSignOut = vi.fn(async () => {});
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.dataset.settingsId ?? "");
  };
  await open({
    extraSettingsScreens: hostScreens,
    accountMenu: StubAccount,
    onSignOut,
    signIn: () => <h1>Host sign-in</h1>,
  });
  fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
  const menu = screen.getByRole("menu", { name: "Account" });
  fireEvent.click(
    within(menu).getByRole("button", { name: "Usage & billing" }),
  );
  expect(menu.hidden).toBe(true);
  const settings = screen.getByRole("dialog", { name: "Settings" });
  expect(within(settings).getByText("Team plan")).toBeTruthy();
  expect(scrolled).toEqual(["usage"]);
  fireEvent.click(within(settings).getByRole("button", { name: "Close" }));

  fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
  await act(async () =>
    fireEvent.click(
      within(screen.getByRole("menu", { name: "Account" })).getByRole(
        "button",
        { name: "Sign out" },
      ),
    ),
  );
  expect(onSignOut).toHaveBeenCalledOnce();
  expect(
    await screen.findByRole("heading", { name: "Host sign-in" }),
  ).toBeTruthy();
});

it("opens and closes the account menu from the keyboard, returning focus to the trigger", async () => {
  mockViewport(true);
  await open({ accountMenu: StubAccount });
  const trigger = screen.getByRole("button", { name: "Account menu" });
  const menu = document.getElementById(trigger.getAttribute("aria-controls")!)!;
  expect(menu.getAttribute("role")).toBe("menu");
  expect(menu.hidden).toBe(true);
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");

  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(menu.hidden).toBe(false);
  const items = within(menu).getAllByRole("button");
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[1]);
  fireEvent.keyDown(menu, { key: "End" });
  expect(document.activeElement).toBe(items.at(-1));
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(items[0]);
  fireEvent.keyDown(menu, { key: "Home" });
  expect(document.activeElement).toBe(items[0]);

  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(menu.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);

  // ArrowUp opens at the last item.
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  expect(document.activeElement).toBe(items.at(-1));
});

it("starts the phone drawer with the account row instead of a trigger in the top bar", async () => {
  mockViewport(false);
  await open({ extraSettingsScreens: hostScreens, accountMenu: StubAccount });
  expect(screen.queryByRole("button", { name: "Account menu" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  const drawer = screen.getByRole("dialog", { name: "heed" });
  const row = drawer.querySelector<HTMLButtonElement>(".account-row-trigger")!;
  // First in the drawer, before the places.
  expect(drawer.querySelector(".account-row, nav")?.className).toBe(
    "account-row",
  );
  expect(row.textContent).toContain("Ada Host");
  expect(row.textContent).toContain("launch");
  // Settings is in the account menu, not the drawer's own list.
  expect(
    within(
      within(drawer).getByRole("navigation", { name: "Settings" }),
    ).queryByRole("button", { name: "Settings" }),
  ).toBeNull();

  fireEvent.click(row);
  const menu = within(drawer).getByRole("menu", { name: "Account" });
  expect(menu.hidden).toBe(false);
  fireEvent.click(within(menu).getByRole("button", { name: "Settings" }));
  expect(screen.queryByRole("dialog", { name: "heed" })).toBeNull();
  expect(screen.getByRole("dialog", { name: "Settings" })).toBeTruthy();
});

it("keeps the phone drawer's Settings without an account menu", async () => {
  mockViewport(false);
  await open({ extraSettingsScreens: hostScreens });
  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  const drawer = screen.getByRole("dialog", { name: "heed" });
  expect(drawer.querySelector(".account-row")).toBeNull();
  expect(
    within(
      within(drawer).getByRole("navigation", { name: "Settings" }),
    ).getByRole("button", { name: "Settings" }),
  ).toBeTruthy();
});

const css = (name: string) =>
  readFileSync(`${import.meta.dirname}/${name}`, "utf8").replace(/\s+/g, " ");

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(source: string, selector: string) {
  const at = source.indexOf(`${selector} {`);
  expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return source.slice(source.indexOf("{", at) + 1, source.indexOf("}", at));
}

it("keeps the headline's own track, truncating it before the trigger moves at 1280 and 1920", () => {
  const attention = css("attention.css");
  // One desktop grid from 761 px up, 1280 and 1920 included: the headline's
  // track shrinks to nothing, the meta (pill, then trigger) keeps its width.
  const header = rule(attention, ".attention-header");
  expect(attention).toContain("@media (min-width: 761px) { .attention-app {");
  expect(attention).toMatch(
    /\.attention-header \{ display: grid; grid-template-columns: auto minmax\(0, 1fr\) auto;/,
  );
  expect(header).toMatch(/align-items: center/);
  expect(attention).toMatch(
    /\.attention-meta \{ align-items: center; flex-wrap: nowrap;/,
  );
  expect(attention).toMatch(
    /\.attention-header :is\(\.day-sentence h1:not\(\[data-needs="true"\]\), \.needs-headline\) \{ overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/,
  );
  // The trigger is a fixed 28 px circle that never shrinks.
  const trigger = rule(attention, ".account-trigger");
  expect(trigger).toMatch(/width: 28px/);
  expect(trigger).toMatch(/height: 28px/);
  expect(trigger).toMatch(/border-radius: 50%/);
  expect(rule(attention, ".account-menu")).toMatch(/flex: none/);
  // The popover hangs from the trigger's right edge.
  expect(rule(attention, ".account-actions")).toMatch(
    /inset: calc\(100% \+ 8px\) 0 auto auto/,
  );
});
