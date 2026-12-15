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
import type { CanvasItem, Project, SocketMessage } from "@heedwork/core";
import { App } from "./App";
import { child, goal, project, settings, tomorrow } from "./workspace-fixtures";

class TestSocket extends EventTarget {
  static OPEN = 1;
  static current: TestSocket;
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

  close() {}
}

const fetchSession = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSession);
  vi.stubGlobal("WebSocket", TestSocket);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2024-04-03T12:00:00Z"));
  localStorage.setItem("heed.showGhosts", "true");
});

afterEach(() => {
  cleanup();
  // A view's hash (#graph-…) would otherwise open in the next test.
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchSession.mockReset();
});

// A chain like the mock-up's, across three projects: Cloudflare setup
// (Inbox, Today) → Trading game (Zupaflow, This week) → Test iOS app (Inbox,
// Today: scheduled before what it waits on) and Russian (Goforex, Later).
const zupaflow: Project = {
  id: "zupaflow",
  name: "Zupaflow",
  color: "green",
  sort: 1,
  hidden: 0,
};
const goforex: Project = { ...zupaflow, id: "goforex", name: "Goforex" };
const digvin: Project = { ...zupaflow, id: "digvin", name: "dig.vin" };
const base: CanvasItem = { ...goal, progress: { done: 0, total: 0 } };
const cloudflare = { ...base, id: "cloudflare", title: "Cloudflare setup" };
const trading = {
  ...base,
  id: "trading",
  project_id: zupaflow.id,
  title: "Trading game integration",
  scheduled_on: "2024-04-05",
};
const ios = { ...base, id: "ios", title: "Test iOS app" };
const russian = {
  ...base,
  id: "russian",
  project_id: goforex.id,
  title: "Russian for Goforex",
  scheduled_on: "2024-05-20",
};
const login = {
  ...base,
  id: "login",
  project_id: digvin.id,
  title: "Fix Google login",
  status: "done" as const,
  completed_at: "2024-04-03T11:50:00Z",
};
const analytics = {
  ...base,
  id: "analytics",
  project_id: digvin.id,
  title: "Add Google Analytics",
};
const edges = [
  { item_id: trading.id, blocked_by_id: cloudflare.id },
  { item_id: ios.id, blocked_by_id: trading.id },
  { item_id: russian.id, blocked_by_id: trading.id },
  { item_id: analytics.id, blocked_by_id: login.id },
];
const chain = {
  type: "SNAPSHOT",
  seq: 1,
  settings,
  timezoneConfigured: true,
  projects: [project, zupaflow, goforex, digvin],
  items: [cloudflare, trading, ios, russian, login, analytics],
  dependencies: edges,
} satisfies SocketMessage;

async function openWorkspace(snapshot: SocketMessage = chain, role = "owner") {
  fetchSession.mockImplementation(async (path: string) =>
    path === "/api/me"
      ? Response.json({
          workspaceId: "default",
          user: { id: "user-1", email: "person@example.test", name: null },
          role,
        })
      : Response.json([]),
  );
  const previous = TestSocket.current;
  render(<App />);
  await waitFor(() => expect(TestSocket.current).not.toBe(previous));
  TestSocket.current.receive(snapshot);
}

const toastRegion = () => screen.getByRole("region", { name: "Confirmations" });
const field = () => screen.getByRole("region", { name: "Attention field" });
const stream = () =>
  within(screen.getByRole("complementary", { name: "Day stream" }));
const bubble = (title: string) =>
  within(field().querySelector(".radar-svg") as HTMLElement).getByRole(
    "button",
    { name: title },
  );
const card = () =>
  within(screen.getByRole("region", { name: "Selected item" }));
const picker = () => within(screen.getByLabelText("Pick a dependency"));
const latestRequest = () =>
  JSON.parse(TestSocket.current.send.mock.lastCall![0]);
const startPicking = (label = "＋ Needs first") =>
  fireEvent.click(card().getByRole("button", { name: label }));
const arrows = () =>
  [...field().querySelectorAll<SVGPathElement>(".radar-dependency")].map(
    (path) => ({
      from: path.dataset.from,
      to: path.dataset.to,
      conflict: path.dataset.conflict === "true",
      dashed: path.hasAttribute("stroke-dasharray"),
    }),
  );

it("keeps ready and waiting work out of the headline and the Today count", async () => {
  await openWorkspace();
  const headline = screen.getByRole("heading", { level: 1 }).textContent;
  expect(headline).not.toMatch(/ready|waiting/);
  const counts = document.querySelector(".day-counts")?.textContent;
  expect(counts).toMatch(/^\d+ left today( · \d+ done)?$/);
});

it("draws waiting bubbles faded with ⧗ and ready ones with a ready sub-line and no ring", async () => {
  await openWorkspace();
  for (const title of [trading.title, ios.title]) {
    const node = bubble(title);
    expect(node.dataset.waiting).toBe("true");
    expect(node.getAttribute("aria-description")).toContain("Waiting");
    expect(
      node.querySelector<SVGElement>(".radar-waiting-mark")?.dataset.glyph,
    ).toBe("⧗");
  }
  expect(bubble(cloudflare.title).dataset.waiting).toBeUndefined();
  const ready = bubble(analytics.title);
  expect(ready.dataset.ready).toBe("true");
  // In the overview, "ready" leads the Today label's sub-line instead of a
  // ring, which would stack beside the selection ring.
  expect(ready.querySelector(".radar-ready-ring")).toBeNull();
  expect(
    field().querySelector(`[data-label-for="${analytics.id}"] .radar-item-sub`)
      ?.textContent,
  ).toBe("ready");
  // Selected, it carries the selection's gap and dark ring and nothing else.
  fireEvent.click(ready);
  const node = ready.closest(".radar-node")!;
  expect(node.querySelectorAll(".radar-selection")).toHaveLength(1);
  expect(node.querySelectorAll(".radar-selection-gap")).toHaveLength(1);
  expect(node.querySelector(".radar-ready-ring")).toBeNull();
  expect(
    [...node.querySelectorAll(".radar-bubble > :not(title)")].map((child) =>
      child.getAttribute("class"),
    ),
  ).toEqual(["radar-selection-gap", "radar-selection", "radar-disc"]);
  // A selected waiting bubble drops its ⧗ too, so no dark mark sits on the
  // selection ring.
  const waiting = bubble(trading.title);
  fireEvent.click(waiting);
  expect(
    waiting.closest(".radar-node")!.querySelector(".radar-waiting-mark"),
  ).toBeNull();
});

it("draws arrows only for the selected item, across projects, with conflicts dashed", async () => {
  await openWorkspace();
  expect(arrows()).toEqual([]);

  fireEvent.click(bubble(trading.title));
  expect(arrows()).toEqual(
    expect.arrayContaining([
      { from: cloudflare.id, to: trading.id, conflict: false, dashed: false },
      // Test iOS app is in Today, before the This week item it waits on.
      { from: trading.id, to: ios.id, conflict: true, dashed: true },
      { from: trading.id, to: russian.id, conflict: false, dashed: false },
    ]),
  );
  expect(arrows()).toHaveLength(3);
  const conflict = field().querySelector(".radar-dependency[data-conflict]")!;
  expect(conflict.getAttribute("marker-end")).toMatch(/-conflict\)$/);

  // A click on empty space deselects, and the arrows go.
  fireEvent.click(field().querySelector(".radar-svg")!);
  expect(arrows()).toEqual([]);
});

// Two prerequisites folded into one shown parent: one in Today, fine; one in
// Later, an order conflict. Their shared arrow is a conflict in either order.
it.each([
  ["Today prerequisite first", ["prep-today", "prep-later"]],
  ["Later prerequisite first", ["prep-later", "prep-today"]],
])(
  "keeps an order conflict on an arrow shared through a folded parent (%s)",
  async (_, order) => {
    const parent = { ...base, id: "parent", title: "Launch prep" };
    const prepToday = {
      ...base,
      id: "prep-today",
      parent_id: parent.id,
      title: "Write copy",
    };
    const prepLater = {
      ...base,
      id: "prep-later",
      parent_id: parent.id,
      title: "Record video",
      scheduled_on: "2024-05-20",
    };
    const launch = { ...base, id: "launch", title: "Launch" };
    await openWorkspace({
      ...chain,
      items: [parent, prepToday, prepLater, launch],
      dependencies: order.map((id) => ({
        item_id: launch.id,
        blocked_by_id: id,
      })),
    });
    fireEvent.click(bubble(launch.title));
    expect(arrows()).toEqual([
      { from: parent.id, to: launch.id, conflict: true, dashed: true },
    ]);
  },
);

const describedBy = (row: HTMLElement) =>
  (row.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean);

it.each([
  ["no facts", base, null],
  ["a progress fact", { ...base, progress: { done: 1, total: 2 } }, "1/2 done"],
])("shows no owner on a user's item with %s", async (_, item, fact) => {
  await openWorkspace({ ...chain, items: [item], dependencies: [] });
  const row = stream().getByRole("button", { name: item.title });
  // An Inbox row leads with the neutral "IN" badge.
  expect(row.textContent).toBe(`IN${item.title}${fact ?? ""}`);
  expect(row.querySelector(".attention-agent")?.textContent ?? null).toBe(fact);
  expect(
    describedBy(row).map((id) => document.getElementById(id)?.textContent),
  ).toEqual(fact ? [fact] : []);
  expect(row.hasAttribute("aria-describedby")).toBe(fact !== null);

  fireEvent.click(row);
  const summary = screen.getByRole("region", { name: "Selected item" });
  expect(summary.querySelector(".selected-owner")).toBeNull();
  expect(within(summary).queryByText(/\byou\b/i)).toBeNull();
});

it("shows the agent on rows and the card, then the dependency note", async () => {
  const named = { ...cloudflare, agent_name: "Codex" };
  const unnamed = { ...ios, created_by: "agent" as const };
  await openWorkspace({
    ...chain,
    items: [named, trading, unnamed, russian, login, analytics],
  });
  const line = (title: string) => {
    const row = stream().getByRole("button", { name: title });
    const agent = row.querySelector(".attention-agent")!;
    expect(describedBy(row)).toContain(agent.id);
    return agent.textContent;
  };
  expect(line(named.title)).toBe("Codex · 1 item waits on this");
  expect(line(unnamed.title)).toBe(
    "Agent · after: Trading game integration · that is This week",
  );

  const owner = () =>
    screen
      .getByRole("region", { name: "Selected item" })
      .querySelector(".selected-owner")?.textContent;
  const open = (title: string) => {
    // The card replaces the lists; close it to open another row.
    const close = stream().queryByRole("button", { name: "Clear selection" });
    if (close) fireEvent.click(close);
    fireEvent.click(stream().getByRole("button", { name: title }));
  };
  open(named.title);
  expect(owner()).toBe("Codex");
  open(unnamed.title);
  expect(owner()).toBe("Agent · waiting");
  open(analytics.title);
  expect(owner()).toBe("ready");
});

it("shows a fixed time detail without an owner", async () => {
  const fixed = {
    ...cloudflare,
    time_type: "fixed" as const,
    time_at: "2024-04-03T15:00:00Z",
  };
  await openWorkspace({ ...chain, items: [fixed, trading] });
  expect(
    stream()
      .getByRole("button", { name: fixed.title })
      .querySelector(".attention-agent")?.textContent,
  ).toBe("at 15:00 · 1 item waits on this");
});

it("shows ready, waiting and prerequisite notes in Up next, and keeps waiting out of Needs me", async () => {
  await openWorkspace();
  const today = within(stream().getByRole("region", { name: "Up next today" }));
  const row = today.getByRole("button", { name: analytics.title });
  expect(row.querySelector(".attention-agent")?.textContent).toBe(
    "ready: Fix Google login is done · 10 min",
  );
  expect(stream().queryByRole("region", { name: "Needs you" })).toBeNull();

  expect(
    today
      .getByRole("button", { name: cloudflare.title })
      .querySelector(".attention-agent")?.textContent,
  ).toBe("1 item waits on this");
  const waiting = today.getByRole("button", { name: ios.title });
  expect(waiting.querySelector(".attention-agent")?.textContent).toBe(
    "after: Trading game integration · that is This week",
  );
  expect(waiting.querySelector(".attention-conflict")?.textContent).toBe(
    "that is This week",
  );
  // Holding up work sorts first where no manual order applies.
  expect(
    today
      .getAllByRole("button", { pressed: false })
      .map((button) => button.textContent),
  ).toEqual([
    expect.stringContaining(cloudflare.title),
    expect.stringContaining(ios.title),
    expect.stringContaining(analytics.title),
  ]);
});

it("lists both directions in the card, selects a row and removes a link with ×", async () => {
  await openWorkspace();
  fireEvent.click(stream().getByRole("button", { name: trading.title }));
  const card = within(screen.getByRole("region", { name: "Selected item" }));
  expect(card.getByText("waiting")).toBeTruthy();
  const needs = card.getByRole("heading", { name: "Needs first" });
  const unblocks = card.getByRole("heading", { name: "Then unblocks" });
  const list = (heading: HTMLElement) =>
    within(heading.nextElementSibling as HTMLElement);
  expect(list(needs).getByRole("listitem").textContent).toContain(
    "Cloudflare setup Inbox · Today",
  );
  const downstream = list(unblocks).getAllByRole("listitem");
  expect(downstream.map(({ textContent }) => textContent)).toEqual([
    expect.stringMatching(/Test iOS app Inbox · Today · scheduled before this/),
    expect.stringMatching(/Russian for Goforex Goforex · Later/),
  ]);

  fireEvent.click(
    card.getByRole("button", { name: "Remove the link to Cloudflare setup" }),
  );
  expect(JSON.parse(TestSocket.current.send.mock.lastCall![0])).toMatchObject({
    type: "SET_DEPENDENCY",
    input: {
      item_id: trading.id,
      blocked_by_id: cloudflare.id,
      action: "remove",
    },
  });

  fireEvent.click(list(unblocks).getByRole("button", { name: ios.title }));
  // The selected iOS card notes that what it waits on is scheduled later.
  expect(
    screen.getByRole("region", { name: "Selected item" }).textContent,
  ).toContain(
    "Trading game integration Zupaflow · This week · scheduled after this",
  );
  expect(
    within(screen.getByRole("region", { name: "Selected item" })).getByRole(
      "heading",
      { level: 2 },
    ).textContent,
  ).toBe(ios.title);
});

it("rings an item that becomes ready with one pulse and a Stream row", async () => {
  await openWorkspace();
  expect(bubble(analytics.title).querySelector("[data-pulse]")).toBeNull();
  TestSocket.current.receive({
    type: "ITEM_UPSERT",
    seq: 2,
    item: {
      ...cloudflare,
      status: "done",
      completed_at: "2024-04-03T11:59:00Z",
    },
  });
  const node = bubble(trading.title);
  expect(node.dataset.ready).toBe("true");
  expect(node.dataset.waiting).toBeUndefined();
  // The overview draws no ready ring, so the bubble's outline pulses instead.
  expect(node.querySelector(".radar-ready-ring")).toBeNull();
  expect(node.dataset.pulse).toBe("true");
  expect(
    stream().getByRole("button", { name: trading.title }).textContent,
  ).toContain("ready: Cloudflare setup is done");
});

it("opens the Dependencies lens on the selected item's chain outside a goal", async () => {
  await openWorkspace();
  fireEvent.click(stream().getByRole("button", { name: trading.title }));
  fireEvent.click(
    within(screen.getByRole("region", { name: "Selected item" })).getByRole(
      "button",
      { name: "Open dependency graph" },
    ),
  );
  const graph = within(
    screen.getByRole("region", {
      name: `Dependency chain for ${trading.title}`,
    }),
  );
  const titles = graph
    .getAllByRole("button", { pressed: false })
    .concat(graph.getAllByRole("button", { pressed: true }))
    .map(({ textContent }) => textContent ?? "")
    .filter((text) => !text.startsWith("→"));
  for (const title of [
    cloudflare.title,
    trading.title,
    ios.title,
    russian.title,
  ])
    expect(titles.some((text) => text.startsWith(title))).toBe(true);
  expect(titles.some((text) => text.startsWith(analytics.title))).toBe(false);
});

it("switches to the radar to pick a prerequisite across projects, then undoes it", async () => {
  await openWorkspace({ ...chain, dependencies: edges.slice(0, 3) });
  fireEvent.keyDown(window, { key: "2" });
  expect(screen.getByRole("region", { name: "Board" })).toBeTruthy();
  fireEvent.click(stream().getByRole("button", { name: analytics.title }));
  expect(card().queryByRole("heading", { name: "Needs first" })).toBeNull();
  startPicking();

  expect(
    picker().getByText(/needs first · Esc to cancel/).textContent,
  ).toContain(analytics.title);
  expect(bubble(analytics.title).getAttribute("aria-pressed")).toBe("true");
  expect(field().querySelector("[data-radar-resize]")).toBeNull();
  expect(screen.queryByRole("button", { name: /^Mark .* done$/ })).toBeNull();
  fireEvent.click(bubble(cloudflare.title));
  const edge = { item_id: analytics.id, blocked_by_id: cloudflare.id };
  const add = latestRequest();
  expect(add).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { ...edge, action: "add" },
  });
  expect(arrows()).toContainEqual(
    expect.objectContaining({
      from: cloudflare.id,
      to: analytics.id,
    }),
  );
  expect(card().getByRole("button", { name: cloudflare.title })).toBeTruthy();
  expect(bubble(cloudflare.title).getAttribute("aria-disabled")).toBe("true");
  expect(bubble(analytics.title).getAttribute("aria-pressed")).toBe("true");

  TestSocket.current.receive({
    type: "DEPENDENCY_ADD",
    seq: 2,
    dependency: edge,
  });
  TestSocket.current.receive({ type: "ACK", seq: 3, requestId: add.requestId });
  fireEvent.click(within(toastRegion()).getByRole("button", { name: "Undo" }));
  expect(latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { ...edge, action: "remove" },
  });
  expect(arrows()).not.toContainEqual(
    expect.objectContaining({ from: cloudflare.id }),
  );
  expect(card().queryByRole("button", { name: cloudflare.title })).toBeNull();
  expect(picker().getByRole("button", { name: "Done" })).toBeTruthy();
});

it("shows a tappable Linked toast above the text line on a phone", async () => {
  vi.stubGlobal("innerWidth", 390);
  await openWorkspace({ ...chain, dependencies: edges.slice(0, 3) });
  fireEvent.click(bubble(analytics.title));
  startPicking();

  fireEvent.pointerEnter(bubble(cloudflare.title), { pointerType: "touch" });
  fireEvent.click(bubble(cloudflare.title));
  const add = latestRequest();
  const edge = { item_id: analytics.id, blocked_by_id: cloudflare.id };
  expect(add).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { ...edge, action: "add" },
  });
  const toast = within(toastRegion())
    .getByText("Linked ·")
    .closest("[role=status]")!;
  expect(toast.classList.contains("toast")).toBe(true);
  expect(field().contains(toast)).toBe(false);

  TestSocket.current.receive({
    type: "DEPENDENCY_ADD",
    seq: 2,
    dependency: edge,
  });
  TestSocket.current.receive({ type: "ACK", seq: 3, requestId: add.requestId });
  fireEvent.click(
    within(toast as HTMLElement).getByRole("button", { name: "Undo" }),
  );
  expect(latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { ...edge, action: "remove" },
  });
});

it("picks in the Unblocks direction and dims duplicate, finished, source and cycle targets", async () => {
  await openWorkspace();
  fireEvent.click(bubble(cloudflare.title));
  startPicking("＋ Unblocks");
  expect(picker().getByText(/Pick what waits on/).textContent).toContain(
    cloudflare.title,
  );
  for (const item of [cloudflare, trading, login]) {
    expect(bubble(item.title).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(bubble(item.title));
  }
  expect(TestSocket.current.send).not.toHaveBeenCalled();
  fireEvent.click(bubble(analytics.title));
  expect(latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: {
      item_id: analytics.id,
      blocked_by_id: cloudflare.id,
      action: "add",
    },
  });

  fireEvent.click(picker().getByRole("button", { name: "Done" }));
  startPicking();
  for (const item of [trading, ios, russian, analytics]) {
    expect(bubble(item.title).getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(bubble(item.title));
  }
  expect(TestSocket.current.send).toHaveBeenCalledTimes(1);
});

it.each(["Escape", "Done", "empty space"])(
  "exits picking with %s without starting an item",
  async (exit) => {
    await openWorkspace();
    fireEvent.click(bubble(cloudflare.title));
    startPicking();
    if (exit === "Escape") fireEvent.keyDown(window, { key: "Escape" });
    else if (exit === "Done")
      fireEvent.click(picker().getByRole("button", { name: "Done" }));
    else fireEvent.click(field().querySelector(".radar-svg")!);

    expect(screen.queryByLabelText("Pick a dependency")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Workspace command" }),
    ).toHaveProperty("value", "");
    expect(bubble(cloudflare.title).getAttribute("aria-pressed")).toBe("true");
  },
);

it("types to find items in a hidden project, clears search with Escape, and links a nested result", async () => {
  const nested = {
    ...analytics,
    id: "nested",
    title: "Publish rollout notes",
    parent_id: analytics.id,
    depth: 2,
  };
  await openWorkspace({
    ...chain,
    projects: chain.projects.map((p) =>
      p.id === digvin.id ? { ...p, hidden: 1 } : p,
    ),
    items: [...chain.items, nested],
  });
  fireEvent.click(bubble(cloudflare.title));
  startPicking();
  expect(
    within(field()).queryByRole("button", { name: nested.title }),
  ).toBeNull();
  fireEvent.keyDown(document.body, { key: "P" });
  const search = picker().getByRole("searchbox");
  expect(document.activeElement).toBe(search);
  expect(search).toHaveProperty("value", "P");
  fireEvent.keyDown(search, { key: "Escape" });
  expect(search).toHaveProperty("value", "");
  fireEvent.change(search, { target: { value: "ROLLOUT" } });
  const chip = picker().getByRole("button", {
    name: "Publish rollout notes · dig.vin · Today",
  });
  expect(
    chip.querySelector("[data-project]")?.getAttribute("data-project"),
    // Stored as "green", like the shown Goforex and Zupaflow: hidden, it
    // takes its colour after them.
  ).toBe("violet");
  fireEvent.click(chip);
  expect(latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { item_id: cloudflare.id, blocked_by_id: nested.id, action: "add" },
  });
});

it("shows socket rejections as a toast, removes the provisional link and keeps picking", async () => {
  await openWorkspace();
  fireEvent.click(bubble(cloudflare.title));
  startPicking();
  fireEvent.click(bubble(analytics.title));
  TestSocket.current.receive({
    type: "ERROR",
    seq: 2,
    requestId: latestRequest().requestId,
    error: { code: "forbidden", message: "You cannot link those items." },
  });
  expect(
    await within(toastRegion()).findByText("You cannot link those items."),
  ).toBeTruthy();
  expect(screen.queryByText("Linked ·")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(bubble(analytics.title).hasAttribute("aria-disabled")).toBe(false);
  expect(picker().getByRole("button", { name: "Done" })).toBeTruthy();
});

it.each([
  ["owner", login.title],
  ["viewer", cloudflare.title],
])(
  "hides dependency actions for %s when inspecting %s",
  async (role, title) => {
    await openWorkspace(chain, role);
    fireEvent.click(bubble(title));
    expect(card().queryByRole("button", { name: "＋ Needs first" })).toBeNull();
    expect(card().queryByRole("button", { name: "＋ Unblocks" })).toBeNull();
  },
);

it.each([false, true])(
  "inspects omitted prerequisites without editing links (multiple: %s)",
  async (multiple) => {
    await openWorkspace({
      ...chain,
      items: [...chain.items, tomorrow],
      dependencies: [
        ...edges,
        { item_id: ios.id, blocked_by_id: analytics.id },
        ...(multiple ? [{ item_id: ios.id, blocked_by_id: tomorrow.id }] : []),
      ],
    });
    fireEvent.click(stream().getByRole("button", { name: trading.title }));
    fireEvent.click(
      card().getByRole("button", { name: "Open dependency graph" }),
    );
    const graph = within(
      screen.getByRole("region", {
        name: `Dependency chain for ${trading.title}`,
      }),
    );
    if (multiple)
      fireEvent.change(graph.getByRole("combobox"), {
        target: { value: tomorrow.id },
      });
    else
      fireEvent.click(
        graph.getByRole("button", { name: "+1 more prerequisite" }),
      );
    expect(
      screen.getByRole("region", {
        name: `Dependency chain for ${multiple ? tomorrow.title : analytics.title}`,
      }),
    ).toBeTruthy();
  },
);

it("opens a phone chain from List without the sheet and retains it after inspecting a node", async () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  await openWorkspace({
    ...chain,
    items: [...chain.items, goal, child, tomorrow],
    dependencies: [...edges, { item_id: ios.id, blocked_by_id: analytics.id }],
  });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: /This week/,
    }),
  );
  fireEvent.click(stream().getByRole("button", { name: trading.title }));
  fireEvent.click(
    card().getByRole("button", { name: "Open dependency graph" }),
  );
  expect(localStorage.getItem("heed.phoneTab")).toBe("radar");
  const graph = screen.getByRole("region", {
    name: `Dependency chain for ${trading.title}`,
  });
  expect(screen.queryByRole("region", { name: "Selected item" })).toBeNull();
  expect(graph.dataset.narrow).toBe("true");
  const more = within(graph).getByRole("button", {
    name: "+1 more prerequisite",
  });
  expect(more.title).toBe("Also waits on: " + analytics.title);
  expect(screen.getByText(/^Goals are top-level items/)).toBeTruthy();
  expect(within(graph).getByText("Origin")).toBeTruthy();
  expect(within(graph).getByTitle("Zupaflow")).toBeTruthy();
  expect(within(graph).getAllByText("Today").length).toBeGreaterThan(0);
  fireEvent.click(within(graph).getByTitle(ios.title));
  fireEvent.click(card().getByRole("button", { name: "Clear selection" }));
  expect(graph.isConnected).toBe(true);
  fireEvent.click(
    within(graph).getByRole("button", {
      name: `${trading.title} blocks ${ios.title}`,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove dependency" }));
  expect(latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { item_id: ios.id, blocked_by_id: trading.id, action: "remove" },
  });

  fireEvent.click(screen.getByRole("button", { name: "Show goals" }));
  const picker = within(screen.getByRole("region", { name: "Dependencies" }));
  fireEvent.click(picker.getByRole("button", { name: goal.title }));
  const goalGraph = screen.getByRole("region", {
    name: `Dependency graph for ${goal.title}`,
  });
  expect(screen.queryByRole("region", { name: "Selected item" })).toBeNull();
  fireEvent.click(within(goalGraph).getByTitle(child.title));
  expect(card().getByRole("button", { name: "Clear selection" })).toBeTruthy();
});
