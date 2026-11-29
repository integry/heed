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
import { goal, project, settings } from "./workspace-fixtures";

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
  color: "lime",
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

async function openWorkspace(snapshot: SocketMessage = chain) {
  fetchSession.mockImplementation(async (path: string) =>
    path === "/api/me"
      ? Response.json({ workspaceId: "default", email: "person@example.test" })
      : Response.json([]),
  );
  const previous = TestSocket.current;
  render(<App />);
  await waitFor(() => expect(TestSocket.current).not.toBe(previous));
  TestSocket.current.receive(snapshot);
}

const field = () => screen.getByRole("region", { name: "Attention field" });
const stream = () =>
  within(screen.getByRole("complementary", { name: "Day stream" }));
const bubble = (title: string) =>
  within(field()).getByRole("button", { name: title });
const arrows = () =>
  [...field().querySelectorAll<SVGPathElement>(".radar-dependency")].map(
    (path) => ({
      from: path.dataset.from,
      to: path.dataset.to,
      conflict: path.dataset.conflict === "true",
      dashed: path.hasAttribute("stroke-dasharray"),
    }),
  );

it("counts ready and waiting work in the status line, not the headline", async () => {
  await openWorkspace();
  const headline = screen.getByRole("heading", { level: 1 }).textContent;
  expect(headline).not.toMatch(/ready|waiting/);
  const outlook = document.querySelector(".day-outlook")?.textContent;
  expect(outlook).toMatch(/^1 ready · /);
  expect(outlook).toMatch(/ · 3 waiting$/);
});

it("draws waiting bubbles faded with ⧗ and ready ones with a ring and READY", async () => {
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
  expect(ready.querySelector(".radar-ready-ring")).toBeTruthy();
  expect(ready.querySelector(".radar-ready-chip")?.textContent).toBe("READY");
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

it("shows Ready, waiting and prerequisite notes in the Stream, and keeps waiting out of Needs me", async () => {
  await openWorkspace();
  const ready = within(
    stream().getByRole("heading", { name: "Ready" }).closest("section")!,
  );
  const row = ready.getByRole("button", { name: analytics.title });
  expect(row.textContent).toContain("ready: Fix Google login is done");
  expect(row.textContent).toContain("10 min");
  expect(stream().queryByRole("heading", { name: "Needs you" })).toBeNull();

  const today = within(
    stream().getByRole("heading", { name: "Today" }).closest("section")!,
  );
  expect(
    today.getByRole("button", { name: cloudflare.title }).textContent,
  ).toContain("1 item waits on this");
  const waiting = today.getByRole("button", { name: ios.title });
  expect(waiting.textContent).toContain("after: Trading game integration");
  expect(waiting.querySelector(".attention-conflict")?.textContent).toBe(
    "that is This week",
  );
  // Holding up work sorts first where no manual order applies.
  expect(
    today.getAllByRole("button").map((button) => button.textContent),
  ).toEqual([
    expect.stringContaining(cloudflare.title),
    expect.stringContaining(ios.title),
  ]);
});

it("lists both directions in the card, selects a row and removes a link with ×", async () => {
  await openWorkspace();
  fireEvent.click(stream().getByRole("button", { name: trading.title }));
  const card = within(screen.getByRole("region", { name: "Selected item" }));
  expect(card.getByText("· waiting")).toBeTruthy();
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
  expect(node.querySelector(".radar-ready-ring[data-pulse]")).toBeTruthy();
  const ready = within(
    stream().getByRole("heading", { name: "Ready" }).closest("section")!,
  );
  expect(
    ready.getByRole("button", { name: trading.title }).textContent,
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
