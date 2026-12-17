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
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(chip);
  const panel = screen.getByRole("dialog", { name: "Suggestions · 2" });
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
  expect(screen.queryByRole("dialog")).toBeNull();
});

/** A box at these viewport coordinates, as `getBoundingClientRect` gives. */
function rect(left: number, top: number, width: number, height: number) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function setViewport(width: number, height: number) {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
}

function renderChip(suggestions = [suggestion({})]) {
  const save = vi.fn(ack);
  return render(
    <div>
      <button type="button">Elsewhere</button>
      <SuggestionsChip
        suggestions={suggestions}
        projects={projects}
        now={now}
        live
        save={save}
      />
    </div>,
  );
}

/**
 * Whether the panel's inline placement keeps it inside the viewport (the
 * real layout, with the CSS, is checked in `suggestions-layout.test.ts`).
 */
function onScreen(panel: HTMLElement, width: number, height: number) {
  const px = (value: string) => Number.parseFloat(value);
  const { left, width: w, top, bottom, maxHeight } = panel.style;
  const upper = top ? px(top) : height - px(bottom) - px(maxHeight);
  const lower = top ? px(top) + px(maxHeight) : height - px(bottom);
  return (
    px(left) >= 0 &&
    px(left) + px(w) <= width &&
    upper >= 0 &&
    lower <= height &&
    px(maxHeight) > 0
  );
}

it("opens the panel upward over the column when the chip sits at the bottom of the screen", () => {
  setViewport(1920, 1080);
  try {
    renderChip(
      Array.from({ length: 30 }, (_, index) =>
        suggestion({ id: `s${index}`, title: `Suggestion ${index}` }),
      ),
    );
    const section = screen.getByRole("region", { name: "Suggestions" });
    const chip = screen.getByRole("button", { name: "Suggestions · 30" });
    // The right column's last band, at the very bottom of the screen, as
    // with a normal Up next list.
    section.getBoundingClientRect = () => rect(1500, 1030, 400, 50);
    chip.getBoundingClientRect = () => rect(1516, 1040, 120, 26);
    fireEvent.click(chip);
    const panel = screen.getByRole("dialog", { name: "Suggestions · 30" });
    // Anchored to the chip: its bottom edge sits just above the chip's top,
    // as wide as the column's inset lists, and no taller than the room above.
    expect(panel.style.bottom).toBe(`${1080 - 1040 + 8}px`);
    expect(panel.style.top).toBe("");
    expect(panel.style.left).toBe("1516px");
    expect(panel.style.width).toBe("368px");
    expect(panel.style.maxHeight).toBe(`${1040 - 16}px`);
    expect(onScreen(panel, 1920, 1080)).toBe(true);
    // Focus moves into it.
    expect(document.activeElement).toBe(panel);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("opens downward only when the chip is near the top with more room below", () => {
  setViewport(1280, 800);
  try {
    renderChip();
    const section = screen.getByRole("region", { name: "Suggestions" });
    const chip = screen.getByRole("button", { name: "Suggestions · 1" });
    section.getBoundingClientRect = () => rect(900, 80, 360, 46);
    chip.getBoundingClientRect = () => rect(916, 90, 120, 26);
    fireEvent.click(chip);
    const panel = screen.getByRole("dialog");
    expect(panel.style.top).toBe(`${116 + 8}px`);
    expect(panel.style.bottom).toBe("");
    expect(onScreen(panel, 1280, 800)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("closes on Escape with focus back on the chip", () => {
  renderChip();
  const chip = screen.getByRole("button", { name: "Suggestions · 1" });
  fireEvent.click(chip);
  const panel = screen.getByRole("dialog");
  expect(document.activeElement).toBe(panel);
  fireEvent.keyDown(
    within(panel).getByRole("button", { name: "Add Upgrade the SDK" }),
    { key: "Escape" },
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(chip.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(chip);
});

it("closes on a press outside with focus back on the chip, and stays open for presses inside", () => {
  renderChip();
  const chip = screen.getByRole("button", { name: "Suggestions · 1" });
  fireEvent.click(chip);
  const panel = screen.getByRole("dialog");
  fireEvent.pointerDown(
    within(panel).getByRole("button", { name: "Dismiss all" }),
  );
  expect(screen.getByRole("dialog")).toBe(panel);
  const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
  const onElsewhere = vi.fn();
  elsewhere.addEventListener("click", onElsewhere);
  fireEvent.pointerDown(elsewhere);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(chip);
  // The press only dismisses: its click never reaches what is underneath.
  fireEvent.click(elsewhere);
  expect(onElsewhere).not.toHaveBeenCalled();
  // The chip toggles it too.
  fireEvent.click(chip);
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.click(chip);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens as a bottom sheet on a phone", () => {
  setViewport(390, 844);
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  );
  try {
    renderChip();
    const chip = screen.getByRole("button", { name: "Suggestions · 1" });
    chip.getBoundingClientRect = () => rect(20, 820, 120, 36);
    fireEvent.click(chip);
    const panel = screen.getByRole("dialog", { name: "Suggestions · 1" });
    // Placed by the sheet's CSS (pinned to the screen's bottom), not by the
    // chip, however far down the list the chip is.
    expect(panel.dataset.sheet).toBe("true");
    expect(panel.getAttribute("style")).toBeNull();
    expect(document.activeElement).toBe(panel);
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(chip);
  } finally {
    vi.unstubAllGlobals();
  }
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
