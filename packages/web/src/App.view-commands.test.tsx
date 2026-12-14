import { zoomTransform } from "d3-zoom";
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
import {
  child,
  goal,
  liveProjects,
  liveSnapshot,
  snapshot,
  tomorrow,
} from "./workspace-fixtures";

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
const commands: string[] = [];

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("WebSocket", TestSocket);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2024-04-03T12:00:00Z"));
  commands.length = 0;
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/me")
      return Response.json({
        workspaceId: "default",
        email: "person@example.test",
        capabilities: { command: true, transcription: false },
      });
    if (path === "/api/command") {
      commands.push(JSON.parse(String(init?.body)).text);
      return Response.json({
        summary: "Model reply.",
        changes: [],
        needsClarification: false,
      });
    }
    if (path.startsWith("/api/history"))
      return Response.json({ items: [], next_before: null });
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

async function open(items: CanvasItem[] = [goal, child, tomorrow]) {
  render(<App />);
  await waitFor(() => expect(TestSocket.current).toBeDefined());
  TestSocket.current!.receive({ ...snapshot, items });
  await screen.findByRole("textbox", { name: "Workspace command" });
}

const line = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Workspace command" });

async function type(text: string) {
  await act(async () => {
    fireEvent.change(line(), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
}

/** No exchange, no model call: the line is clear and the chat is empty. */
function ranInBrowser() {
  expect(commands).toEqual([]);
  expect(line().value).toBe("");
  expect(document.querySelector(".command-conversation")).toBeNull();
}

it("zooms into Today for real, with a quiet Undo note and no model call", async () => {
  await open();
  const svg = document.querySelector<SVGSVGElement>("svg.radar-svg")!;
  expect(zoomTransform(svg).k).toBe(1);

  const today = screen.getByRole("button", { name: "Zoom into Today" });
  expect(today.getAttribute("aria-pressed")).toBe("false");
  await type("zoom into today");
  ranInBrowser();
  // The view changed: Today fills the radar.
  expect(zoomTransform(svg).k).toBeGreaterThan(1);
  // The Today button reads pressed, and the backlog band fades out.
  expect(today.getAttribute("aria-pressed")).toBe("true");
  expect(
    document.querySelector(".radar-chart")!.hasAttribute("data-today-zoomed"),
  ).toBe(true);
  // One quiet line above the shortcuts, not a reply or a stacked toast.
  const note = within(screen.getByRole("region", { name: "View" }));
  expect(note.getByRole("status").textContent).toBe("Zoomed into TodayUndo");
  expect(screen.queryByRole("group", { name: "Quick prompts" })).toBeTruthy();
  expect(
    document.querySelector(".command-overlay .toast-region")?.children.length,
  ).toBe(0);

  fireEvent.click(note.getByRole("button", { name: "Undo" }));
  expect(zoomTransform(svg).k).toBe(1);
  expect(today.getAttribute("aria-pressed")).toBe("false");
  expect(
    document.querySelector(".radar-chart")!.hasAttribute("data-today-zoomed"),
  ).toBe(false);
  expect(screen.queryByRole("region", { name: "View" })).toBeNull();

  await type("zoom into today");
  expect(zoomTransform(svg).k).toBeGreaterThan(1);
  await type("reset view");
  ranInBrowser();
  expect(zoomTransform(svg).k).toBe(1);
  await type("zoom into today");
  await type("zoom out");
  expect(zoomTransform(svg).k).toBe(1);
});

it("opens an item by a loose name and closes it, all in the browser", async () => {
  await open();
  await type("open failover");
  ranInBrowser();
  const card = () => screen.queryByRole("region", { name: "Selected item" });
  expect(
    within(card()!).getByRole("heading", { name: tomorrow.title }),
  ).toBeTruthy();
  await type("close");
  ranInBrowser();
  expect(card()).toBeNull();
  // A phone's auto-capitalised (or a spoken) "Open …" is the same command.
  await type("Open failover");
  ranInBrowser();
  expect(
    within(card()!).getByRole("heading", { name: tomorrow.title }),
  ).toBeTruthy();
});

it("opens history, hidden items and guidance by name, and close shuts them", async () => {
  await open();
  for (const [text, name] of [
    ["show history", "Workspace history"],
    ["show hidden", "Hidden items"],
    ["guidance", "Guidance"],
  ]) {
    await type(text);
    ranInBrowser();
    expect(screen.getByRole("dialog", { name })).toBeTruthy();
    await type("close");
    expect(screen.queryByRole("dialog", { name })).toBeNull();
  }
});

it("offers only actions on work as prompts, and runs them in the browser", async () => {
  const rolled: CanvasItem = {
    ...goal,
    progress: { done: 0, total: 0 },
    id: "rolled",
    title: "Publish release notes",
    scheduled_on: "2024-03-27",
  };
  const asking: CanvasItem = {
    ...tomorrow,
    id: "asking",
    parent_id: null,
    depth: 1,
    title: "Pick a launch date",
    scheduled_on: "2024-04-03",
    handoff: 1,
    handoff_note: "Which date?",
    agent_name: "ChatGPT",
  };
  await open([rolled, asking]);
  const prompts = within(screen.getByRole("group", { name: "Quick prompts" }));
  // Up next shows its own Review button, so no chip repeats it.
  expect(
    screen.getByRole("button", { name: "Review 1 rolled over" }),
  ).toBeTruthy();
  expect(
    prompts
      .getAllByRole("button")
      .filter((button) => !button.hasAttribute("aria-label"))
      .map((b) => b.textContent),
  ).toEqual(["reply to ChatGPT", "plan tomorrow", "edit guidance"]);
  // With a card over the list, the button is gone and the chip offers it.
  await type("open publish release notes");
  expect(
    screen.queryByRole("button", { name: "Review 1 rolled over" }),
  ).toBeNull();
  expect(
    within(screen.getByRole("group", { name: "Quick prompts" }))
      .getAllByRole("button")
      .filter((button) => !button.hasAttribute("aria-label"))
      .map((b) => b.textContent),
  ).toEqual([
    "review rolled over",
    "reply to ChatGPT",
    "plan tomorrow",
    "edit guidance",
  ]);
  await type("close");

  fireEvent.click(prompts.getByRole("button", { name: "reply to ChatGPT" }));
  await waitFor(() =>
    expect(line().getAttribute("placeholder")).toMatch(/ChatGPT/),
  );
  expect(commands).toEqual([]);
  fireEvent.change(line(), { target: { value: "Unsent reply" } });
  fireEvent.keyDown(prompts.getByRole("button", { name: "plan tomorrow" }), {
    key: "ArrowRight",
    altKey: true,
  });
  const socket = TestSocket.current!;
  await waitFor(() => {
    const requests = socket.send.mock.calls.map(([payload]) =>
      JSON.parse(payload),
    );
    expect(requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "SET_SHORTCUTS" }),
      ]),
    );
  });
  expect(line().value).toBe("Unsent reply");
  expect(screen.getByText(/Replying to ChatGPT/)).toBeTruthy();
  const request = socket.send.mock.calls
    .map(([payload]) => JSON.parse(payload))
    .find(({ type }) => type === "SET_SHORTCUTS");
  socket.receive({ type: "ACK", seq: 2, requestId: request.requestId });
  fireEvent.keyDown(line(), { key: "Escape" });

  await type("review rolled over");
  expect(commands).toEqual([]);
  expect(screen.getByText("Reviewing rolled over")).toBeTruthy();
  await type("close");
  expect(screen.queryByText("Reviewing rolled over")).toBeNull();
});

it("leaves everything else to the interpreter and the model", async () => {
  await open();
  await type("what should I do first?");
  await waitFor(() => expect(commands).toEqual(["what should I do first?"]));
  await screen.findByText("Model reply.");
});

it("pins rim tags inside the view and hides the backlog band, zoomed into Today", async () => {
  render(<App />);
  await waitFor(() => expect(TestSocket.current).toBeDefined());
  TestSocket.current!.receive(liveSnapshot);
  await screen.findByRole("textbox", { name: "Workspace command" });
  const rims = () => [
    ...document.querySelectorAll<SVGGElement>(".radar-project-rim"),
  ];
  expect(rims().length).toBeGreaterThan(1);
  expect(rims().some((rim) => rim.hasAttribute("data-pinned"))).toBe(false);
  // Backlog dots and labels carry their band, for the fade below.
  expect(
    document.querySelector('.radar-node[data-band="backlog"]'),
  ).not.toBeNull();
  const countOf = (id: string) =>
    document.querySelector(`[data-project-label="${id}"] .radar-project-count`)!
      .textContent;
  // At rest, a tag counts the project's items on the radar.
  expect(countOf("propr")).toBe("· 3");
  expect(countOf("heed")).toBe("· 1");
  // A plain magnification (+) is not zoomed to a ring: the tags keep the
  // projects' totals, and none is dimmed beside its visible backlog dots.
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(
    document.querySelector(".radar-chart")!.hasAttribute("data-today-zoomed"),
  ).toBe(false);
  expect(countOf("propr")).toBe("· 3");
  expect(countOf("heed")).toBe("· 1");
  expect(document.querySelector("[data-ring-empty]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
  await type("zoom into today");
  // Every slice keeps its tag, pinned inside the view.
  expect(rims().length).toBeGreaterThan(1);
  for (const rim of rims()) {
    expect(rim.hasAttribute("data-pinned")).toBe(true);
    // Drawn over the globe's magnified edge fade, so never faded.
    expect(rim.closest("svg")!.classList.contains("radar-rim-overlay")).toBe(
      true,
    );
    expect(rim.querySelector(".radar-project-label")).not.toBeNull();
    // Live 0.4.47: the TODAY ring line ran through "Trading Game · 3"; an
    // opaque backdrop sits under every pinned tag.
    const backdrop = rim.querySelector(".radar-project-backdrop")!;
    expect(backdrop).not.toBeNull();
    expect(backdrop.nextElementSibling).not.toBeNull();
    // Live 0.4.48: the pinned tags' leaders read as stray floating dashes;
    // a pinned tag has none.
    expect(rim.querySelector(".radar-project-leader")).toBeNull();
  }
  // Live 0.4.47: zoomed into Today, the tags counted every ring. They count
  // Today's items.
  expect(countOf("propr")).toBe("· 2");
  expect(countOf("digvin")).toBe("· 1");
  // Live 0.4.48: "Heed · 0" and "mcptest · 0" crowded the view, dimmed. A
  // project with nothing in Today has no tag there.
  const tagged = (id: string) =>
    document.querySelector(`[data-project-label="${id}"]`) !== null;
  expect(tagged("heed")).toBe(false);
  expect(tagged("mcptest")).toBe(false);
  expect(tagged("propr")).toBe(true);
  expect(document.querySelector("[data-ring-empty]")).toBeNull();
  expect(
    document.querySelector(".radar-chart")!.hasAttribute("data-today-zoomed"),
  ).toBe(true);
  // Zoomed out, they return, with their leaders.
  fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
  await waitFor(() => expect(tagged("heed")).toBe(true));
  expect(tagged("mcptest")).toBe(true);
  expect(countOf("heed")).toBe("· 1");
  for (const rim of rims())
    expect(rim.querySelector(".radar-project-leader")).not.toBeNull();
});

it("gives a project the same colour on the radar and in History, with hidden and empty projects", async () => {
  const projects: Project[] = [
    ...liveProjects,
    // An archived (hidden) project and one with no items, both naming
    // colours already taken, ahead of the others in sort order.
    { id: "archived", name: "Archived", color: "rose", sort: -2, hidden: 1 },
    { id: "empty", name: "Empty", color: "violet", sort: -1, hidden: 0 },
  ];
  const historyItems = ["goforex", "solv", "inbox"].map((project_id) => ({
    ...goal,
    id: `done-${project_id}`,
    title: `Finished in ${project_id}`,
    project_id,
    status: "done",
    history_at: "2024-04-02T10:00:00Z",
  }));
  const defaultFetch = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (path: string, init?: RequestInit) =>
    path.startsWith("/api/history")
      ? Response.json({ items: historyItems, next_before: null })
      : defaultFetch(path, init),
  );
  render(<App />);
  await waitFor(() => expect(TestSocket.current).toBeDefined());
  TestSocket.current!.receive({ ...liveSnapshot, projects });
  await screen.findByRole("textbox", { name: "Workspace command" });
  const radarColour = (id: string) =>
    document
      .querySelector(`[data-project-label="${id}"]`)!
      .closest(".radar-project-rim")!
      .getAttribute("data-project");

  await type("show history");
  const dialog = within(
    screen.getByRole("dialog", { name: "Workspace history" }),
  );
  // Focus starts in the search field, not on ×.
  expect(document.activeElement).toBe(
    dialog.getByRole("searchbox", { name: "Search history" }),
  );
  const chips = within(
    dialog.getByRole("group", { name: "Filter history by project" }),
  );
  const chipColour = (name: string) =>
    chips
      .getByRole("button", { name })
      .querySelector(".attention-project-badge")!
      .getAttribute("data-project");
  for (const { id, name } of liveProjects.filter(({ id }) => id !== "inbox"))
    expect(chipColour(name)).toBe(radarColour(id));
  // Inbox is the neutral badge, never another project's colour.
  expect(chipColour("Inbox")).toBeNull();
  // Each row shows its project's badge, in the radar's colour.
  const row = (await dialog.findByText("Finished in goforex")).closest("li")!;
  expect(
    row.querySelector(".attention-project-badge")!.getAttribute("data-project"),
  ).toBe(radarColour("goforex"));
  const inboxRow = dialog.getByText("Finished in inbox").closest("li")!;
  expect(inboxRow.querySelector(".attention-project-badge")!.textContent).toBe(
    "IN",
  );
});

function wideWindow(reduce = false) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches:
      query === "(min-width: 1600px)" ||
      query === "(min-width: 761px)" ||
      (reduce && query === "(prefers-reduced-motion: reduce)"),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
}

it.each(["large", "pinned"])(
  "keeps the day stream beside a remembered %s radar, even with an item open",
  async (saved) => {
    wideWindow();
    localStorage.setItem("heed.radarView", saved);
    await open(
      Array.from({ length: 8 }, (_, i) => ({
        ...goal,
        id: "ask-" + i,
        title: "Long question ".repeat(10) + i,
        handoff: 1 as const,
        handoff_note: "Ready?",
        agent_name: "Codex",
      })),
    );
    const stream = screen.getByRole("complementary", { name: "Day stream" });
    expect(stream.querySelectorAll(".attention-row")).toHaveLength(8);
    expect(screen.queryByRole("button", { name: /pin rail/i })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Larger view" });
    expect(toggle.title).toBe("Exit Larger view (F or Esc)");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.textContent).toBe("Larger view");
    fireEvent.click(stream.querySelector(".attention-row")!);
    expect(
      within(stream).getByRole("region", { name: "Selected item" }),
    ).toBeTruthy();
    expect(
      within(stream).getByRole("button", { name: /Show .* more in Needs you/ }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Heed workspace menu" }),
    );
    const menu = screen.getByRole("menu");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(
      within(stream).getByRole("region", { name: "Selected item" }),
    ).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Selected item" })).toBeNull();
    expect(
      document.querySelector(".attention-app[data-view=large]"),
    ).toBeTruthy();
    expect(screen.getByRole("complementary", { name: "Day stream" })).toBe(
      stream,
    );
  },
);

it.each(["command", "radar"])(
  "exits reply mode before Larger view with focus on the %s",
  async (focus) => {
    wideWindow();
    localStorage.setItem("heed.radarView", "large");
    await open([
      { ...goal, handoff: 1, handoff_note: "Ready?", agent_name: "Codex" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: /^Reply/ }));
    expect(document.querySelector(".command-reply-context")).toBeTruthy();
    if (focus === "radar") line().blur();
    else expect(document.activeElement).toBe(line());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).not.toBe(line());
    expect(document.querySelector(".command-reply-context")).toBeNull();
    expect(localStorage.getItem("heed.radarView")).toBe("large");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(localStorage.getItem("heed.radarView")).toBe("normal");
  },
);

it.each(["command", "item"])(
  "dismisses a model reply before leaving Larger after focusing the %s",
  async (focus) => {
    wideWindow();
    localStorage.setItem("heed.radarView", "large");
    await open();
    await type("what should I do first?");
    const conversation = screen.getByRole("region", {
      name: "Command conversation",
    });
    if (focus === "item") {
      const row = document.querySelector<HTMLElement>(
        ".attention-stream .attention-row",
      )!;
      row.focus();
      fireEvent.click(row);
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(
        screen.queryByRole("region", { name: "Selected item" }),
      ).toBeNull();
      expect(conversation.isConnected).toBe(true);
    }
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(conversation.isConnected).toBe(false);
    if (focus === "command") expect(document.activeElement).toBe(line());
    expect(localStorage.getItem("heed.radarView")).toBe("large");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(localStorage.getItem("heed.radarView")).toBe("normal");
  },
);

it("changes size locally and preserves an open item, draft and radar on F and Escape", async () => {
  wideWindow();
  await open();
  const radar = document.querySelector(".radar-frame");
  await type("larger view");
  ranInBrowser();
  expect(localStorage.getItem("heed.radarView")).toBe("large");
  await type("normal view");
  ranInBrowser();
  await type("open failover");
  const card = screen.getByRole("region", { name: "Selected item" });
  fireEvent.change(line(), { target: { value: "still editing" } });
  fireEvent.keyDown(line(), { key: "f" });
  fireEvent.keyDown(window, { key: "f", ctrlKey: true });
  fireEvent.keyDown(window, { key: "f", repeat: true });
  expect(localStorage.getItem("heed.radarView")).toBe("normal");
  fireEvent.keyDown(window, { key: "f" });
  expect(localStorage.getItem("heed.radarView")).toBe("large");
  expect(screen.getByRole("region", { name: "Selected item" })).toBe(card);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(localStorage.getItem("heed.radarView")).toBe("large");
  expect(screen.queryByRole("region", { name: "Selected item" })).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(localStorage.getItem("heed.radarView")).toBe("normal");
  expect(document.querySelector(".radar-frame")).toBe(radar);
  expect(line().value).toBe("still editing");
});

it("never enters fullscreen implicitly or animates with reduced motion", async () => {
  wideWindow(true);
  const request = vi.fn().mockResolvedValue(undefined);
  const animate = vi.fn();
  const enabled = Object.getOwnPropertyDescriptor(
    document,
    "fullscreenEnabled",
  );
  Object.defineProperty(document, "fullscreenEnabled", {
    value: true,
    configurable: true,
  });
  Object.defineProperty(document.documentElement, "requestFullscreen", {
    value: request,
    configurable: true,
  });
  try {
    await open([
      { ...goal, scheduled_on: "2024-03-27", progress: { done: 0, total: 0 } },
    ]);
    const radar = document.querySelector<HTMLElement>(".radar-frame")!;
    radar.animate = animate;
    vi.spyOn(radar, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 20, 1200, 820),
    );
    const toggle = screen.getByRole("button", { name: "Larger view" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.title).toBe("Larger view (F)");
    fireEvent.click(toggle);
    expect(
      screen.getByRole("button", { name: "Larger view", pressed: true }),
    ).toBe(toggle);
    expect(animate).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Review 1 rolled over" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Heed workspace menu" }),
    );
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.getByRole("button", { name: "Done reviewing" })).toBeTruthy();
    const menu = screen.getByRole("button", { name: "View options" });
    fireEvent.click(menu);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Full screen" })).toBeNull();
    expect(localStorage.getItem("heed.radarView")).toBe("large");
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Done reviewing" })).toBeTruthy();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Done reviewing" })).toBeNull();
    expect(localStorage.getItem("heed.radarView")).toBe("large");
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    expect(request).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(document.documentElement, "requestFullscreen");
    if (enabled) Object.defineProperty(document, "fullscreenEnabled", enabled);
    else Reflect.deleteProperty(document, "fullscreenEnabled");
  }
});

it("leaves smaller windows alone without forgetting the wide view", async () => {
  localStorage.setItem("heed.radarView", "large");
  await open();
  fireEvent.keyDown(window, { key: "f" });
  await type("larger view");
  ranInBrowser();
  expect(document.querySelector(".attention-app[data-view]")).toBeNull();
  expect(screen.queryByRole("button", { name: "Larger view" })).toBeNull();
  expect(localStorage.getItem("heed.radarView")).toBe("large");
});

it.each(["notification", "empty"])(
  "keeps the remembered wide shell stable for a %s start",
  async (scenario) => {
    wideWindow();
    localStorage.setItem("heed.radarView", "large");
    const empty = scenario === "empty";
    if (!empty) window.history.replaceState(null, "", "/?item=goal");
    render(<App />);
    const large = () =>
      document.querySelector(
        ".attention-app[data-view=large] .attention-stream",
      );
    expect(large()).toBeTruthy();
    await waitFor(() => expect(TestSocket.current).toBeDefined());
    expect(large()).toBeTruthy();
    TestSocket.current!.receive(
      empty
        ? {
            ...snapshot,
            items: [],
            settings: { ...snapshot.settings, agents_connected: 0 },
          }
        : snapshot,
    );
    expect(large()).toBeTruthy();
    expect(
      screen.getByRole("region", {
        name: empty ? "Get started" : "Selected item",
      }),
    ).toBeTruthy();
  },
);
