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
import { SettingsPanel, SettingsRow, SettingsTextField } from "./SettingsPanel";
import { StreamHistory, HISTORY_SEARCH_DELAY_MS } from "./stream-history";
import { Panel } from "./workspace-controls";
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

it("G3: settings group host screens, with destructive actions last in a danger section", () => {
  render(
    <SettingsPanel
      screenProps={screenProps}
      close={() => {}}
      screens={[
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
      ]}
    />,
  );
  const dialog = screen.getByRole("dialog", { name: "Settings" });
  expect(dialog.classList.contains("settings-panel")).toBe(true);
  const groups = within(dialog).getAllByRole("group");
  expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
    "Account",
    "Workspace",
    "Usage & billing",
    "Danger zone",
  ]);
  const danger = groups.at(-1)!;
  expect(danger.dataset.group).toBe("danger");
  expect(
    within(danger)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Delete workspace", "Delete account"]);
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
