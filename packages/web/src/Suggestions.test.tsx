import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  SUGGESTION_TTL_MS,
  type ConnectedApp,
  type Project,
  type Suggestion,
  type TokenMetadata,
} from "@heedwork/core";
import { AgentsPanel } from "./AgentsPanel";
import { ApiContext, createApi } from "./api";
import { pendingSuggestions, SuggestionsChip } from "./Suggestions";

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterEach(cleanup);

const now = Date.parse("2026-12-17T10:00:00Z");
const platform: Project = {
  id: "p1",
  name: "Platform",
  color: "blue",
  code: "PL",
  logo: null,
  sort: 0,
  hidden: 0,
  area: null,
};
const projects = new Map([[platform.id, platform]]);

function suggestion(overrides: Partial<Suggestion>): Suggestion {
  return {
    id: "s1",
    token_id: "t1",
    agent: "Codex",
    title: "Upgrade the SDK",
    short_title: null,
    note: null,
    project_id: platform.id,
    project: null,
    parent_id: null,
    scheduled_on: null,
    priority: null,
    reason: "The build warns on every run.",
    created_at: new Date(now - 60_000).toISOString(),
    ...overrides,
  };
}

function ack() {
  return Promise.resolve({ type: "ACK" as const, requestId: "r", seq: 1 });
}

it("hides the chip with no pending suggestions, counting expired ones out", () => {
  const save = vi.fn(ack);
  const expired = suggestion({
    created_at: new Date(now - SUGGESTION_TTL_MS - 1).toISOString(),
  });
  expect(pendingSuggestions([expired], now)).toEqual([]);
  const { container } = render(
    <SuggestionsChip
      suggestions={[expired]}
      projects={projects}
      now={now}
      live
      save={save}
    />,
  );
  expect(container.textContent).toBe("");
});

it("opens a panel from the chip and adds or dismisses each suggestion", async () => {
  const save = vi.fn(ack);
  render(
    <SuggestionsChip
      suggestions={[
        suggestion({}),
        suggestion({
          id: "s2",
          title: "Write release notes",
          project_id: null,
          project: "Docs",
          reason: null,
        }),
      ]}
      projects={projects}
      now={now}
      live
      save={save}
    />,
  );
  const chip = screen.getByRole("button", { name: "Suggestions · 2" });
  expect(chip.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("group")).toBeNull();
  fireEvent.click(chip);
  const panel = screen.getByRole("group", { name: "Suggestions · 2" });
  const rows = within(panel).getAllByRole("listitem");
  expect(rows[0].textContent).toContain("PL");
  expect(rows[0].textContent).toContain("Upgrade the SDK");
  expect(rows[0].textContent).toContain(
    "Codex · The build warns on every run.",
  );
  // A project that does not exist yet still shows a chip, by its name.
  expect(within(rows[1]).getByTitle("Docs")).toBeTruthy();
  expect(rows[1].querySelector(".suggestion-meta")?.textContent).toBe("Codex");
  // One agent: no "Dismiss all from …".
  expect(within(panel).queryByText(/Dismiss all from/)).toBeNull();

  fireEvent.click(
    within(rows[0]).getByRole("button", { name: "Add Upgrade the SDK" }),
  );
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      { type: "ACCEPT_SUGGESTION", input: { suggestion_id: "s1" } },
      { callerReportsError: true },
    ),
  );
  fireEvent.click(
    within(rows[1]).getByRole("button", {
      name: "Dismiss Write release notes",
    }),
  );
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      { type: "DISMISS_SUGGESTIONS", input: { suggestion_ids: ["s2"] } },
      { callerReportsError: true },
    ),
  );
  fireEvent.click(within(panel).getByRole("button", { name: "Dismiss all" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      {
        type: "DISMISS_SUGGESTIONS",
        input: { suggestion_ids: ["s1", "s2"] },
      },
      { callerReportsError: true },
    ),
  );

  fireEvent.keyDown(panel, { key: "Escape" });
  expect(screen.queryByRole("group")).toBeNull();
});

it("offers Dismiss all from each agent when more than one suggested", async () => {
  const save = vi.fn(ack);
  render(
    <SuggestionsChip
      suggestions={[
        suggestion({}),
        suggestion({ id: "s2", agent: "Claude", title: "Add tests" }),
        suggestion({ id: "s3", title: "Bump deps" }),
      ]}
      projects={projects}
      now={now}
      live
      save={save}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Suggestions · 3" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss all from Codex" }),
  );
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      {
        type: "DISMISS_SUGGESTIONS",
        input: { suggestion_ids: ["s1", "s3"] },
      },
      { callerReportsError: true },
    ),
  );
  expect(
    screen.getByRole("button", { name: "Dismiss all from Claude" }),
  ).toBeTruthy();
});

it("sets the workspace default and each connection's mode in the Agents dialog", async () => {
  const save = vi.fn(ack);
  const tokens: TokenMetadata[] = [
    {
      id: "t1",
      label: "Codex",
      scope: "report",
      default_project_id: null,
      last_used_at: "2026-12-17T09:00:00Z",
      created_at: "2026-12-01T00:00:00Z",
      add_policy: "free",
    },
  ];
  const apps: ConnectedApp[] = [
    {
      id: "g1",
      label: "ChatGPT",
      client_name: "ChatGPT",
      scope: "report",
      last_used_at: "2026-12-17T09:00:00Z",
      add_policy: null,
    },
  ];
  const getJson = vi.fn(async (path: string) =>
    path === "/api/tokens"
      ? tokens
      : path === "/api/connected-apps"
        ? apps
        : [],
  );
  render(
    <ApiContext.Provider
      value={{
        ...createApi(),
        getJson: async <T,>(path: string) => (await getJson(path)) as T,
      }}
    >
      <AgentsPanel
        close={() => {}}
        ask={() => {}}
        showConnections
        items={new Map()}
        now={now}
        live
        addPolicy="suggest"
        save={save}
      />
    </ApiContext.Provider>,
  );

  const workspaceDefault = screen.getByRole("radiogroup", {
    name: "New items from agents",
  });
  expect(
    within(workspaceDefault)
      .getAllByRole("radio")
      .map((radio) => [radio.textContent, radio.getAttribute("aria-checked")]),
  ).toEqual([
    ["Add freely", "false"],
    ["Suggest", "true"],
    ["Ignore new items", "false"],
  ]);
  fireEvent.click(
    within(workspaceDefault).getByRole("radio", { name: "Ignore new items" }),
  );
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      { type: "SET_ADD_POLICY", input: { policy: "ignore" } },
      { callerReportsError: true },
    ),
  );

  const codex = await screen.findByRole("radiogroup", {
    name: "New items from Codex",
  });
  expect(
    within(codex)
      .getAllByRole("radio")
      .map((radio) => [radio.textContent, radio.getAttribute("aria-checked")]),
  ).toEqual([
    ["Default (Suggest)", "false"],
    ["Add freely", "true"],
    ["Suggest", "false"],
    ["Ignore new items", "false"],
  ]);
  const chatgpt = screen.getByRole("radiogroup", {
    name: "New items from ChatGPT",
  });
  expect(
    within(chatgpt)
      .getByRole("radio", { name: "Default (Suggest)" })
      .getAttribute("aria-checked"),
  ).toBe("true");

  getJson.mockClear();
  fireEvent.click(
    within(codex).getByRole("radio", { name: "Default (Suggest)" }),
  );
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      { type: "SET_ADD_POLICY", input: { token_id: "t1", policy: null } },
      { callerReportsError: true },
    ),
  );
  // The list is read again to show the new mode.
  await waitFor(() => expect(getJson).toHaveBeenCalledWith("/api/tokens"));
  fireEvent.click(within(chatgpt).getByRole("radio", { name: "Suggest" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      { type: "SET_ADD_POLICY", input: { token_id: "g1", policy: "suggest" } },
      { callerReportsError: true },
    ),
  );
});
