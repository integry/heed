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
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { HistoryItem, Project } from "@heedwork/core";
import { ApiContext, createApi, getJson, postJson, useResource } from "./api";
import { Guidance, GUIDANCE_PLACEHOLDER } from "./Guidance";
import {
  SettingsActions,
  SettingsPanel,
  SettingsRow,
  SettingsSection,
  SettingsTextField,
} from "./SettingsPanel";
import { StreamHistory, HISTORY_SEARCH_DELAY_MS } from "./stream-history";
import { Panel } from "./workspace-controls";
import type { SettingsScreen } from "./web-options";
import { goal, project, settings } from "./workspace-fixtures";

const css = readFileSync(`${import.meta.dirname}/styles.css`, "utf8");
/** The declarations of the first rule whose selector list is `selector`. */
function rule(selector: string) {
  const start = css.indexOf(`\n${selector} {`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
}

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const other: Project = { ...project, id: "other", name: "Goforex" };
const done: HistoryItem = {
  ...goal,
  id: "shipped",
  title: "Shipped release",
  status: "done",
  history_at: "2024-04-02T12:00:00.000Z",
} as HistoryItem;
const cancelled: HistoryItem = {
  ...done,
  id: "dropped",
  title: "Dropped idea",
  status: "cancelled",
};

function renderHistory(fetcher: (url: URL) => HistoryItem[]) {
  const requests: URL[] = [];
  const api = {
    ...createApi(),
    getJson: async <T,>(path: string) => {
      const url = new URL(path, "https://heed.test");
      requests.push(url);
      return { items: fetcher(url), next_before: null } as T;
    },
  };
  render(
    <ApiContext.Provider value={api}>
      <Panel title="Workspace history" close={() => {}}>
        <StreamHistory
          projects={[project, other]}
          timezone="UTC"
          live
          openIds={new Set()}
          pendingIds={new Set()}
          reopen={() => true}
        />
      </Panel>
    </ApiContext.Provider>,
  );
  return requests;
}

it("F1: the history dialog has one title and one close control", async () => {
  renderHistory(() => [done]);
  const dialog = screen.getByRole("dialog", { name: "Workspace history" });
  await within(dialog).findByText(done.title);
  expect(within(dialog).getAllByRole("heading")).toHaveLength(1);
  expect(
    within(dialog).queryByRole("button", { name: "Back to stream" }),
  ).toBeNull();
  expect(
    within(dialog).getAllByRole("button", { name: /close/i }),
  ).toHaveLength(1);
});

it("F2: a history row keeps Reopen on the right, never wrapping", async () => {
  renderHistory(() => [done]);
  const row = (await screen.findByText(done.title)).closest("li")!;
  const heading = row.querySelector(".history-row-heading")!;
  expect(heading.firstElementChild!.className).toBe("history-row-text");
  const reopen = within(row).getByRole("button", { name: "Reopen" });
  expect(heading.lastElementChild).toBe(reopen);
  expect(reopen.classList.contains("history-reopen")).toBe(true);
  expect(rule(".history-row-heading")).toContain(
    "justify-content: space-between",
  );
  expect(rule(".history-reopen")).toContain("flex-shrink: 0");
  expect(rule(".history-reopen")).toContain("white-space: nowrap");
});

it("F3: the search filters as you type, without a Search button", async () => {
  const requests = renderHistory((url) =>
    url.searchParams.get("q") === "drop" ? [cancelled] : [done, cancelled],
  );
  await screen.findByText(done.title);
  expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
  const search = screen.getByRole("searchbox", { name: "Search history" });
  expect(rule(".history-filters input")).toContain("border: 1px solid");
  fireEvent.change(search, { target: { value: "d" } });
  fireEvent.change(search, { target: { value: "drop" } });
  await waitFor(() => expect(screen.queryByText(done.title)).toBeNull(), {
    timeout: HISTORY_SEARCH_DELAY_MS * 4,
  });
  // One request for the settled word, not one per key.
  expect(requests.map((url) => url.searchParams.get("q"))).toEqual([
    null,
    "drop",
  ]);
});

it("F4: project chips show an active state and the project's badge", async () => {
  const requests = renderHistory(() => [done]);
  await screen.findByText(done.title);
  const group = within(
    screen.getByRole("group", { name: "Filter history by project" }),
  );
  const all = group.getByRole("button", { name: "All projects" });
  const goforex = group.getByRole("button", { name: "Goforex" });
  expect(all.getAttribute("aria-pressed")).toBe("true");
  expect(goforex.getAttribute("aria-pressed")).toBe("false");
  expect(all.querySelector(".attention-project-badge")).toBeNull();
  expect(goforex.querySelector(".attention-project-badge")).toBeTruthy();
  fireEvent.click(goforex);
  expect(goforex.getAttribute("aria-pressed")).toBe("true");
  expect(all.getAttribute("aria-pressed")).toBe("false");
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("project")).toBe(other.id),
  );
  expect(css).toContain('.history-project-chip[aria-pressed="true"]');
});

it("F5: a cancelled item looks different from a done one", async () => {
  renderHistory(() => [done, cancelled]);
  const doneRow = (await screen.findByText(done.title)).closest("li")!;
  const cancelledRow = screen.getByText(cancelled.title).closest("li")!;
  expect(doneRow.dataset.status).toBe("done");
  expect(cancelledRow.dataset.status).toBe("cancelled");
  expect(within(cancelledRow).getByText("Cancelled").className).toBe(
    "history-status-badge",
  );
  expect(within(doneRow).getByText("Done").className).toBe("");
  expect(rule('.history-row[data-status="cancelled"] .item-title')).toContain(
    "line-through",
  );
});

const screenProps = {
  user: { id: "u", email: "u@example.test" },
  workspaceId: "w",
  role: "owner",
  api: { getJson, postJson, useResource },
};

const hostScreens: SettingsScreen[] = [
  {
    id: "delete",
    label: "Delete workspace",
    group: "danger",
    component: () => <button>Delete workspace</button>,
  },
  {
    id: "usage",
    label: "Usage",
    group: "usage",
    component: () => (
      <SettingsRow label="Items" used={30} limit={2000}>
        30 of 2,000
      </SettingsRow>
    ),
  },
  {
    id: "name",
    label: "Workspace name",
    group: "workspace",
    component: () => <p>name</p>,
  },
  {
    id: "members",
    label: "Members",
    group: "workspace",
    component: () => <p>members</p>,
  },
  {
    id: "account",
    label: "Account",
    group: "account",
    component: () => <p>me</p>,
  },
  {
    id: "delete-account",
    label: "Delete account",
    group: "danger",
    component: () => <button>Delete account</button>,
  },
];

function renderSettings(
  props: Partial<Parameters<typeof SettingsPanel>[0]> = {},
) {
  render(
    <SettingsPanel
      screenProps={screenProps}
      close={() => {}}
      screens={hostScreens}
      {...props}
    />,
  );
  return screen.getByRole("dialog", { name: "Settings" });
}

function shownGroups(dialog: HTMLElement) {
  return within(dialog)
    .getAllByRole("group")
    .map((group) => group.getAttribute("aria-label"));
}

it("G3: settings list the groups with screens in a tab list, danger last, and show one at a time", () => {
  sessionStorage.clear();
  const dialog = renderSettings({
    screens: [
      ...hostScreens,
      {
        id: "labs",
        label: "Labs",
        component: () => <p>labs</p>,
      },
    ],
  });
  expect(dialog.classList.contains("settings-panel")).toBe(true);
  const nav = within(dialog).getByRole("tablist", { name: "Settings groups" });
  const tabs = within(nav).getAllByRole("tab");
  expect(tabs.map((tab) => tab.textContent)).toEqual([
    "Account",
    "Workspace",
    "Usage & billing",
    "Labs",
    "Danger zone",
  ]);
  // Opening shows Account, and only Account.
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  expect(shownGroups(dialog)).toEqual(["Account"]);
  expect(within(dialog).getByText("me")).toBeTruthy();
  expect(within(dialog).queryByText("name")).toBeNull();

  fireEvent.click(tabs[1]);
  expect(shownGroups(dialog)).toEqual(["Workspace"]);
  expect(within(dialog).getByRole("tabpanel").textContent).toContain("members");
  expect(within(dialog).queryByText("me")).toBeNull();

  fireEvent.click(tabs.at(-1)!);
  const danger = within(dialog).getByRole("group", { name: "Danger zone" });
  expect(danger.dataset.group).toBe("danger");
  expect(
    within(danger)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Delete workspace", "Delete account"]);
  // The red outline goes round the destructive rows, not the title.
  const outlined = danger.querySelector(".settings-danger")!;
  expect(
    outlined.contains(
      within(danger).getByRole("heading", { name: "Danger zone" }),
    ),
  ).toBe(false);
  expect(outlined.querySelectorAll("section")).toHaveLength(2);
});

it("G3: each settings tab draws its group's icon, hidden from its name", () => {
  sessionStorage.clear();
  const labs = <svg data-testid="labs-icon" aria-hidden="true" />;
  const dialog = renderSettings({
    screens: [
      ...hostScreens,
      { id: "labs", label: "Labs", icon: labs, component: () => <p>labs</p> },
    ],
  });
  const tabs = within(dialog).getAllByRole("tab");
  expect(
    tabs.map((tab) => tab.querySelector("svg")?.getAttribute("aria-hidden")),
  ).toEqual(["true", "true", "true", "true", "true"]);
  expect(
    tabs.map((tab) =>
      tab.querySelector(".settings-icon")?.getAttribute("data-icon"),
    ),
  ).toEqual(["account", "workspace", "usage", undefined, "danger"]);
  expect(within(tabs[3]).getByTestId("labs-icon")).toBeTruthy();
  // The accessible names stay the words alone.
  for (const name of [
    "Account",
    "Workspace",
    "Usage & billing",
    "Labs",
    "Danger zone",
  ])
    expect(within(dialog).getByRole("tab", { name })).toBeTruthy();
  for (const svg of dialog.querySelectorAll(".settings-icon")) {
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("stroke-width")).toBe("1.5");
    expect(svg.getAttribute("stroke-linecap")).toBe("round");
  }
  // No icon in the pane title.
  expect(
    within(dialog).getByRole("tabpanel").querySelector("h3 svg"),
  ).toBeNull();
  const nav = rule(".settings-panel .settings-nav button");
  for (const declaration of ["display: flex", "gap: 8px"])
    expect(nav).toContain(declaration);
});

it("G3: the settings nav lists only groups that have screens", () => {
  const dialog = renderSettings({
    screens: hostScreens.filter(({ group }) => group !== "usage"),
  });
  expect(
    within(dialog)
      .getAllByRole("tab")
      .map((tab) => tab.textContent),
  ).toEqual(["Account", "Workspace", "Danger zone"]);
});

it("G3: arrow keys move between settings groups, and the choice lasts the session", () => {
  sessionStorage.clear();
  const dialog = renderSettings();
  const tab = (name: string) => within(dialog).getByRole("tab", { name });
  fireEvent.keyDown(tab("Account"), { key: "ArrowDown" });
  expect(tab("Workspace").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tab("Workspace"));
  expect(tab("Account").tabIndex).toBe(-1);
  expect(shownGroups(dialog)).toEqual(["Workspace"]);
  fireEvent.keyDown(tab("Workspace"), { key: "ArrowUp" });
  expect(shownGroups(dialog)).toEqual(["Account"]);
  fireEvent.keyDown(tab("Account"), { key: "ArrowUp" });
  expect(shownGroups(dialog)).toEqual(["Danger zone"]);
  fireEvent.keyDown(tab("Danger zone"), { key: "Home" });
  expect(shownGroups(dialog)).toEqual(["Account"]);
  fireEvent.keyDown(tab("Account"), { key: "End" });
  expect(shownGroups(dialog)).toEqual(["Danger zone"]);
  fireEvent.keyDown(tab("Danger zone"), { key: "ArrowLeft" });
  expect(shownGroups(dialog)).toEqual(["Usage & billing"]);

  cleanup();
  expect(shownGroups(renderSettings())).toEqual(["Usage & billing"]);
  sessionStorage.clear();
});

it('G3: openSettings("usage") opens on Usage & billing', () => {
  sessionStorage.clear();
  const dialog = renderSettings({ group: "usage" });
  expect(
    within(dialog)
      .getByRole("tab", { name: "Usage & billing" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(shownGroups(dialog)).toEqual(["Usage & billing"]);
  expect(
    within(dialog).getByRole("progressbar", { name: "Items" }),
  ).toBeTruthy();
  cleanup();
  // A group with no screens falls back to the first.
  expect(shownGroups(renderSettings({ group: "billing" }))).toEqual([
    "Account",
  ]);
  sessionStorage.clear();
});

it("G3: on a phone settings list the groups, then open one with a back row", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    const dialog = renderSettings();
    expect(dialog.classList.contains("settings-sheet")).toBe(true);
    expect(within(dialog).queryByRole("tablist")).toBeNull();
    expect(within(dialog).queryAllByRole("group")).toHaveLength(0);
    const list = within(dialog).getByRole("navigation", {
      name: "Settings groups",
    });
    expect(
      within(list)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Account›", "Workspace›", "Usage & billing›", "Danger zone›"]);
    for (const row of within(list).getAllByRole("button")) {
      const icon = row.querySelector(".settings-icon")!;
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      // The icon comes before the label, the chevron last.
      expect(row.firstElementChild!.firstElementChild).toBe(icon);
    }
    expect(rule(".settings-panel .settings-list .settings-icon")).toContain(
      "width: 18px",
    );
    fireEvent.click(within(list).getByRole("button", { name: /Workspace/ }));
    expect(shownGroups(dialog)).toEqual(["Workspace"]);
    expect(within(dialog).queryByRole("navigation")).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Back to Settings" }),
    );
    expect(within(dialog).queryAllByRole("group")).toHaveLength(0);
    expect(within(dialog).getByRole("navigation")).toBeTruthy();
    cleanup();
    // A deep link opens the group straight away.
    expect(shownGroups(renderSettings({ group: "usage" }))).toEqual([
      "Usage & billing",
    ]);
  } finally {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  }
});

it("G3: settings screens share one exported section, row and actions style", () => {
  render(
    <SettingsSection title="Members">
      <SettingsRow label="Ada">Owner</SettingsRow>
      <SettingsRow label="Grace">Editor</SettingsRow>
      <SettingsActions>
        <button>Invite</button>
      </SettingsActions>
    </SettingsSection>,
  );
  expect(screen.getByRole("heading", { name: "Members" })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Invite" }).parentElement!.className,
  ).toBe("settings-actions");
  expect(rule(".settings-panel li,\n.settings-row")).toContain(
    "min-height: 44px",
  );
  expect(
    rule(".settings-panel li + li,\n.settings-row + .settings-row"),
  ).toContain("border-top: 1px solid");
  const actions = rule(".settings-actions");
  for (const declaration of [
    "justify-content: flex-end",
    "gap: 8px",
    "margin-top: 12px",
  ])
    expect(actions).toContain(declaration);
  // No small caps or bold sub-labels.
  expect(css).not.toMatch(/\.settings-[^{]*\{[^}]*text-transform: uppercase/);
  expect(rule(".settings-panel label,\n.settings-field")).toContain(
    "font-weight: 400",
  );
});

it("G3: the package exports the settings building blocks", async () => {
  const web = await import("./index");
  for (const name of [
    "SettingsSection",
    "SettingsRow",
    "SettingsActions",
    "SettingsTextField",
  ] as const)
    expect(typeof web[name]).toBe("function");
});

it("G3: the package exports the settings icons for the account menu", async () => {
  const { SettingsIcon } = await import("./index");
  render(
    <div role="menu">
      {(["account", "workspace", "usage", "sign-out"] as const).map((group) => (
        <button key={group} role="menuitem">
          <SettingsIcon group={group} />
          {group}
        </button>
      ))}
    </div>,
  );
  const rows = screen.getAllByRole("menuitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    "account",
    "workspace",
    "usage",
    "sign-out",
  ]);
  for (const row of rows) {
    const svg = row.querySelector("svg")!;
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.childElementCount).toBeGreaterThan(0);
  }
  render(<SettingsIcon group="danger" size={18} />);
  const danger = document.querySelector('[data-icon="danger"]') as SVGElement;
  expect(danger.getAttribute("width")).toBe("18");
  expect(danger.style.color).toBe("var(--danger)");
});

it("G1: a usage row is a key/value row with a progress bar", () => {
  render(
    <SettingsRow label="Items" used={30} limit={2000}>
      30 of 2,000
    </SettingsRow>,
  );
  const bar = screen.getByRole("progressbar", { name: "Items" });
  expect(bar.getAttribute("aria-valuenow")).toBe("30");
  const row = bar.parentElement!;
  expect(row.querySelector(".settings-row-key")!.textContent).toBe("Items");
  expect(row.querySelector(".settings-row-value")!.textContent).toBe(
    "30 of 2,000",
  );
  expect(rule(".settings-panel li,\n.settings-row")).toContain(
    "justify-content: space-between",
  );
});

it("G2: settings drop default bullets and link styling, and Save waits for a change", async () => {
  expect(rule(".settings-panel ul,\n.settings-panel ol")).toContain(
    "list-style: none",
  );
  expect(rule(".settings-panel a")).toContain("text-decoration: none");
  const save = vi.fn(async () => {});
  render(
    <SettingsTextField label="Workspace name" value="Launch" save={save} />,
  );
  const input = screen.getByRole("textbox", { name: "Workspace name" });
  const button = screen.getByRole("button", { name: "Save" });
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: "Launch 2" } });
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(button.className).toBe("primary");
  fireEvent.change(input, { target: { value: "Launch" } });
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: "Launch 2" } });
  await act(async () => fireEvent.click(button));
  expect(save).toHaveBeenCalledWith("Launch 2");
});

it("H1, H2: guidance shows an example and Save is quiet until edited", () => {
  render(
    <Guidance
      settings={{ ...settings, guidance: "" }}
      live
      save={vi.fn()}
      close={() => {}}
    />,
  );
  const field = screen.getByRole("textbox", {
    name: "Instructions for your agents",
  });
  expect(field.getAttribute("placeholder")).toBe(GUIDANCE_PLACEHOLDER);
  expect(GUIDANCE_PLACEHOLDER).toContain("Keep Today under 6 items.");
  const save = screen.getByRole("button", { name: "Save guidance" });
  expect(save.className).toBe("subtle");
  expect(save.hasAttribute("disabled")).toBe(true);
  fireEvent.change(field, { target: { value: "Billing first." } });
  expect(save.className).toBe("primary");
  expect(save.hasAttribute("disabled")).toBe(false);
});

it("opens Settings, History and Guidance with the same ×, never focused", async () => {
  // Live 0.4.47: Settings drew × as a ringed oval. Every dialog has the one
  // CloseButton, and a dialog with no main field takes focus itself on open,
  // so × is never focused (and ringed) by opening.
  const check = (name: string, focusOnDialog: boolean) => {
    const dialog = screen.getByRole("dialog", { name });
    const close = within(dialog).getByRole("button", { name: "Close" });
    expect(close.className).toBe("close-control");
    expect(close.textContent).toBe("×");
    expect(document.activeElement).not.toBe(close);
    if (focusOnDialog) expect(document.activeElement).toBe(dialog);
  };
  const settingsView = render(
    <SettingsPanel
      close={() => {}}
      screenProps={{} as never}
      screens={[
        {
          id: "account",
          label: "Account",
          group: "account",
          component: () => <button>Sign out</button>,
        },
      ]}
    />,
  );
  check("Settings", true);
  settingsView.unmount();
  renderHistory(() => [done]);
  await screen.findByText(done.title);
  check("Workspace history", false);
  cleanup();
  render(
    <Guidance
      settings={{ ...settings, guidance: "" }}
      live
      save={vi.fn()}
      close={() => {}}
    />,
  );
  check("Guidance", false);
});

it("H3: every dialog has the same × close control, and Escape closes it", () => {
  const close = vi.fn();
  render(
    <Panel title="Agents" close={close}>
      <p>body</p>
    </Panel>,
  );
  const dialog = screen.getByRole("dialog", { name: "Agents" });
  const button = within(dialog).getByRole("button", { name: "Close" });
  expect(button.textContent).toBe("×");
  expect(button.className).toBe("close-control");
  fireEvent.click(button);
  expect(close).toHaveBeenCalledTimes(1);
  // Escape cancels a modal dialog, which closes it.
  fireEvent(dialog, new Event("close"));
  expect(close).toHaveBeenCalledTimes(2);
});
