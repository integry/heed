/// <reference types="node" />

import { readFileSync } from "node:fs";
import { zoomTransform } from "d3-zoom";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  COMMAND_HELP,
  COMMAND_TEXT_LIMIT,
  RESET_WORKSPACE_CONFIRMATION,
  WORKSPACE_RESET_CLOSE_CODE,
} from "@heedwork/core";
import type {
  CanvasItem,
  Event,
  SocketMessage,
  SocketRequest,
} from "@heedwork/core";
import { ANSWER_DELAY_MS, App } from "./App";
import { mountApp, type MountedApp, type MountAppOptions } from "./index";
import { lensRegistry, type Lens } from "./lenses";
import {
  CENTER,
  GOAL_CHIP_Y,
  bandBounds,
  labelWidth,
  cellPoint as pointInCell,
  radarBoundaries,
  radarVisibility,
  polar,
  snapStart,
  targetCell,
  RADAR_BANDS,
  RADAR_LABELS,
  RADAR_RADIUS,
  RING_PILL_MIN_BAND,
  sliceEdges,
  sliceMiddle,
  sliceWeight,
  EMPTY_SLICE_WEIGHT,
  type Cell,
  type Position,
} from "./radar-geometry";
import { RIM_LABEL } from "./radar-labels";
import { rotationGrid } from "./radar-rotation";
import { ITEM_DOUBLE_TAP_MS } from "./SelectedItem";
import {
  child,
  goal,
  liveProjects,
  handOffNote,
  liveSnapshot,
  live041Items,
  live041Snapshot,
  live043Snapshot,
  live044Snapshot,
  project,
  snapshot,
  tomorrow,
} from "./workspace-fixtures";

/**
 * The band edges the radar on screen uses: empty bands are thin strips and
 * nearly empty ones narrower. The key holds each band's item count, the
 * floor the least share a band with items keeps, and the Today floor the
 * least share a Today disc with items keeps at any focus.
 */
function radarEdges(focus = 0) {
  const chart = document.querySelector<HTMLElement>(".radar-chart");
  const key = chart?.dataset.bands;
  const floor = chart?.dataset.bandFloor;
  const todayFloor = chart?.dataset.todayFloor;
  return radarBoundaries(
    focus,
    key ? [...key].map(Number) : undefined,
    floor ? Number(floor) : undefined,
    todayFloor ? Number(todayFloor) : undefined,
  );
}

function cellPoint(cell: Cell, position: Position, focus = 0) {
  return pointInCell(
    { ...cell, radial: bandBounds(cell.band, radarEdges(focus)) },
    position,
  );
}

class TestSocket extends EventTarget {
  static OPEN = 1;
  static current: TestSocket = undefined!;
  readyState = TestSocket.OPEN;
  send = vi.fn();

  constructor() {
    super();
    TestSocket.current = this;
  }

  latestRequest() {
    return JSON.parse(this.send.mock.lastCall![0]) as Exclude<
      SocketRequest,
      { type: "GET_SNAPSHOT" }
    >;
  }

  receive(message: SocketMessage) {
    act(() =>
      this.dispatchEvent(
        new MessageEvent("message", { data: JSON.stringify(message) }),
      ),
    );
  }

  close(code = 1000) {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code }));
  }
}

const fetchSession = vi.fn();
let mounted: MountedApp | undefined;

Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
  configurable: true,
  value(this: HTMLDialogElement) {
    this.open = true;
  },
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSession);
  vi.stubGlobal("WebSocket", TestSocket);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2024-04-03T12:00:00Z"));
  // Many fixtures check completed ghosts, which are hidden by default.
  localStorage.setItem("heed.showGhosts", "true");
});

afterEach(async () => {
  act(() => mounted?.unmount());
  mounted = undefined;
  cleanup();
  TestSocket.current = undefined!;
  // Leaving a view goes back in history asynchronously; let that land first.
  vi.useRealTimers();
  if (window.location.hash)
    await new Promise((resolve) => setTimeout(resolve, 20));
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  fetchSession.mockReset();
});

it.each([true, false])(
  "uses the signed-out configuration to show development sign-in (%s)",
  async (devLoginEnabled) => {
    fetchSession.mockResolvedValue(
      Response.json({ devLoginEnabled }, { status: 401 }),
    );
    mountHost();
    // The session check paints the workspace's shell, not a separate card.
    expect(
      document.querySelector('.attention-app[data-cold-start="loading"]'),
    ).toBeTruthy();
    expect(screen.queryByText("Sign in to your workspace.")).toBeNull();
    expect(
      (
        await screen.findByRole("link", { name: "Sign in with Google" })
      ).getAttribute("href"),
    ).toBe("/auth/login");
    const devLink = screen.queryByRole("link", { name: "Development sign-in" });
    expect(devLink?.getAttribute("href")).toBe(
      devLoginEnabled ? "/auth/dev-login" : undefined,
    );
    expect(screen.queryByRole("heading", { name: "Day stream" })).toBeNull();
  },
);

function mountHost(options?: MountAppOptions) {
  const root = document.createElement("div");
  document.body.append(root);
  act(() => {
    const app = mountApp(root, options);
    mounted = {
      ...app,
      unmount() {
        app.unmount();
        root.remove();
      },
    };
  });
  return mounted!;
}

it("mounts a host sign-in with the full return path on a session 401", async () => {
  fetchSession.mockImplementation(
    async () => new Response(null, { status: 401 }),
  );
  window.history.replaceState(null, "", "/workspace?item=goal#stream");
  mountHost({ signIn: ({ returnTo }) => <p>Continue to {returnTo}</p> });
  expect(
    await screen.findByText("Continue to /workspace?item=goal#stream"),
  ).toBeTruthy();
  expect(
    screen.queryByRole("link", { name: "Sign in with Google" }),
  ).toBeNull();
});

it("mounts host settings and drops workspace state on switch", async () => {
  const previousSocket = TestSocket.current;
  let activeWorkspaceId = "launch";
  let role = "editor";
  fetchSession.mockImplementation(async (path: string) =>
    path === "/api/me"
      ? Response.json({
          workspaceId: activeWorkspaceId,
          role,
          user: {
            id: "user-1",
            name: "Workspace user",
            email: "user@example.test",
          },
          managed: true,
        })
      : Response.json({ plan: "Team" }),
  );
  const signOut = vi.fn(async () => {});
  const app = mountHost({
    signIn: () => <h1>Host sign-in</h1>,
    onSignOut: signOut,
    hideScreens: ["projects", "tokens", "notifications"],
    extraSettingsScreens: [
      {
        id: "usage",
        label: "Usage",
        group: "usage",
        component: () => <p>Usage meters</p>,
      },
      {
        id: "plan",
        label: "Workspace plan",
        component: ({ user, workspaceId, role, api }) => {
          const { data } = api.useResource<{ plan: string }>("/api/plan");
          return (
            <p>
              {user.id} / {workspaceId} / {role} / {data?.plan}
            </p>
          );
        },
      },
    ],
  });
  await findMenuAction("Settings");
  await waitFor(() => expect(TestSocket.current).not.toBe(previousSocket));
  const first = TestSocket.current;
  first.receive(snapshot);
  const stream = screen.getByRole("complementary", { name: "Day stream" });
  expect(within(stream).getByRole("button", { name: goal.title })).toBeTruthy();

  sessionStorage.clear();
  fireEvent.click(menuAction("Settings"));
  const settings = screen.getByRole("dialog", { name: "Settings" });
  // Usage & billing comes first, so the menu opens on it; the plan has a tab.
  fireEvent.click(
    within(settings).getByRole("tab", { name: "Workspace plan" }),
  );
  expect(
    within(settings).getByRole("region", { name: "Workspace plan" }),
  ).toBeTruthy();
  expect(
    await within(settings).findByText("user-1 / launch / editor / Team"),
  ).toBeTruthy();
  for (const name of [
    "Projects",
    "API tokens",
    "Notifications",
    "Model keys",
    "Data",
  ])
    expect(within(settings).queryByRole("region", { name })).toBeNull();
  expect(screen.queryByText(/Configure Workers AI/)).toBeNull();

  fireEvent.click(within(settings).getByRole("button", { name: "Close" }));
  await sendCommand("what is blocked?");
  expect(
    screen.getByRole("region", { name: "Command conversation" }),
  ).toBeTruthy();
  act(() => {
    activeWorkspaceId = "research";
    role = "viewer";
    app.onWorkspaceChange();
  });
  await waitFor(() => expect(TestSocket.current).not.toBe(first));
  expect(
    screen.queryByRole("region", { name: "Command conversation" }),
  ).toBeNull();
  expect(first.readyState).toBe(3);
  TestSocket.current.receive({ ...snapshot, items: [] });
  expect(
    screen.queryAllByRole("button", { name: goal.title })[0] ?? null,
  ).toBeNull();

  const second = TestSocket.current;
  act(() => app.onWorkspaceChange());
  await waitFor(() => expect(TestSocket.current).not.toBe(second));
  expect(second.readyState).toBe(3);

  fireEvent.click(menuAction("Settings"));
  expect(
    await screen.findByText("user-1 / research / viewer / Team"),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await sendCommand("sign out");
  expect(
    await screen.findByRole("heading", { name: "Host sign-in" }),
  ).toBeTruthy();
  expect(signOut).toHaveBeenCalledOnce();
});

it.each([true, false])(
  "recovers the built-in sign-in methods after a token request returns 401 (development: %s)",
  async (devLoginEnabled) => {
    fetchSession.mockImplementation(async (path: string) => {
      if (path === "/api/connected-apps") return Response.json([]);
      if (path === "/api/tokens") return new Response(null, { status: 401 });
      return Response.json({ devLoginEnabled }, { status: 401 });
    });
    fetchSession.mockResolvedValueOnce(
      Response.json({
        user: { id: "user-1", email: "user@example.test", name: null },
        workspaceId: "default",
      }),
    );
    mountHost();
    await sendHostCommand("list tokens");
    const socket = TestSocket.current;
    expect(
      (
        await screen.findByRole("link", { name: "Sign in with Google" })
      ).getAttribute("href"),
    ).toBe("/auth/login");
    expect(
      screen
        .queryByRole("link", { name: "Development sign-in" })
        ?.getAttribute("href"),
    ).toBe(devLoginEnabled ? "/auth/dev-login" : undefined);
    expect(fetchSession.mock.calls.map(([path]) => path)).toEqual([
      "/api/me",
      "/api/tokens",
      "/api/me",
    ]);
    expect(socket.readyState).toBe(3);
  },
);

it.each(["owner", "editor"])(
  "adds the hosted Usage & billing deep link only for the workspace %s",
  async (role) => {
    fetchSession.mockImplementation(async (path: string) => {
      if (path === "/api/me")
        return Response.json({
          workspaceId: "default",
          role,
          user: {
            id: "user-1",
            name: "Fixture",
            email: "fixture@example.test",
          },
        });
      if (path === "/api/mcp-usage")
        return Response.json({
          days: 7,
          totals: {
            calls: 0,
            estimated_input_tokens: 0,
            estimated_output_tokens: 0,
          },
          tools: [],
          connections: [],
        });
      return Response.json([]);
    });
    const scrolled = vi.fn();
    const previous = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollIntoView",
    );
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrolled,
    });
    try {
      mountHost({
        extraSettingsScreens: [
          {
            id: "plan",
            label: "Hosted plan",
            group: "usage",
            component: () => <p>Hosted meter</p>,
          },
        ],
      });
      fireEvent.click(await findMenuAction("Settings"));
      const settings = screen.getByRole("dialog", { name: "Settings" });
      expect(within(settings).getByText("Hosted meter")).toBeTruthy();
      if (role !== "owner") {
        expect(
          within(settings).queryByRole("button", { name: "View agent usage" }),
        ).toBeNull();
        expect(
          fetchSession.mock.calls.some(([path]) => path === "/api/mcp-usage"),
        ).toBe(false);
        return;
      }
      fireEvent.click(
        within(settings).getByRole("button", { name: "View agent usage" }),
      );
      expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
      const agents = screen.getByRole("dialog", { name: "Agents" });
      const heading = within(agents).getByRole("heading", {
        name: "Usage · last 7 days",
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(heading);
        expect(scrolled).toHaveBeenCalledWith({ block: "start" });
      });
      expect(
        await within(agents).findByText(
          "No MCP tool calls recorded in this period.",
        ),
      ).toBeTruthy();
      expect(
        fetchSession.mock.calls.filter(([path]) => path === "/api/mcp-usage"),
      ).toHaveLength(1);
    } finally {
      if (previous)
        Object.defineProperty(
          HTMLElement.prototype,
          "scrollIntoView",
          previous,
        );
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  },
);

it("shows the host sign-in on a 401 from a host screen API call", async () => {
  fetchSession.mockImplementation(
    async () => new Response(null, { status: 401 }),
  );
  fetchSession.mockResolvedValueOnce(
    Response.json({
      user: { id: "user-1", email: "user@example.test", name: null },
      workspaceId: "default",
    }),
  );
  mountHost({
    signIn: () => <h1>Host sign-in</h1>,
    hideScreens: ["tokens"],
    extraSettingsScreens: [
      {
        id: "members",
        label: "Members",
        component: ({ api }) => (
          <button
            onClick={() =>
              void api.postJson("/api/members", {}).catch(() => {})
            }
          >
            Add member
          </button>
        ),
      },
    ],
  });
  fireEvent.click(await findMenuAction("Settings"));
  fireEvent.click(screen.getByRole("button", { name: "Add member" }));
  expect(
    await screen.findByRole("heading", { name: "Host sign-in" }),
  ).toBeTruthy();
  expect(fetchSession.mock.calls.map(([path]) => path)).toEqual([
    "/api/me",
    "/api/members",
    "/api/me",
  ]);
  expect(TestSocket.current.readyState).toBe(3);
});

it("ignores an expiry lookup that finishes after a workspace switch", async () => {
  let finishConfig!: () => void;
  const config = new Promise((resolve) => {
    finishConfig = () => resolve({ devLoginEnabled: true });
  });
  const expired = new Response(null, { status: 401 });
  const readConfig = vi.spyOn(expired, "json").mockReturnValue(config);
  fetchSession
    .mockResolvedValueOnce(
      Response.json({
        user: { id: "user-1", email: "user@example.test", name: null },
        workspaceId: "launch",
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(expired)
    .mockResolvedValueOnce(
      Response.json({
        user: { id: "user-1", email: "user@example.test", name: null },
        workspaceId: "research",
      }),
    );

  const app = mountHost();
  await sendHostCommand("list tokens");
  await waitFor(() => expect(readConfig).toHaveBeenCalledOnce());
  const lookupSignal = fetchSession.mock.calls[2][1].signal as AbortSignal;
  const previousSocket = TestSocket.current;

  act(() => app.onWorkspaceChange());
  await waitFor(() => expect(fetchSession).toHaveBeenCalledTimes(4));
  expect(lookupSignal.aborted).toBe(true);
  await waitFor(() => expect(TestSocket.current).not.toBe(previousSocket));
  const socket = TestSocket.current;
  await act(async () => finishConfig());
  expect(await findMenuAction("History")).toBeTruthy();
  expect(
    screen.queryByRole("link", { name: "Development sign-in" }),
  ).toBeNull();
  expect(socket.readyState).toBe(TestSocket.OPEN);
});

/** A compact list row's title, without its project badge. */
function rowTitle(row: HTMLElement) {
  return row.querySelector(".attention-title")?.textContent ?? row.textContent;
}

function openMenu() {
  const mobile = screen.queryByRole("button", { name: "Open menu" });
  if (mobile) {
    if (mobile.getAttribute("aria-expanded") !== "true")
      fireEvent.click(mobile);
    return screen.getByRole("dialog", { name: "heed" });
  }
  const trigger = screen.getByRole("button", { name: "Heed workspace menu" });
  if (trigger.getAttribute("aria-expanded") !== "true")
    fireEvent.click(trigger);
  return screen.getByRole("menu", { name: "Workspace" });
}

/** A row in the workspace menu, or a host control in one of its slots. */
function menuAction(name: string) {
  const menu = within(openMenu());
  return (
    menu.queryByRole("menuitem", { name }) ??
    menu.queryByRole("menuitemcheckbox", { name }) ??
    menu.getByRole("button", { name })
  );
}

async function findMenuAction(name: string) {
  // Wait for the workspace's own menu: while a workspace loads, the session
  // shell's header is a banner too, but has no menu yet.
  await screen.findByLabelText("Heed workspace menu");
  return menuAction(name);
}

function commandInput() {
  return screen.getByRole<HTMLInputElement>("textbox", {
    name: "Workspace command",
  });
}

async function sendCommand(text: string) {
  await act(async () => {
    fireEvent.change(commandInput(), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  });
}

/** The header can render before the effect that opens the socket has run. */
async function openedSocket() {
  await waitFor(() => expect(TestSocket.current).toBeDefined());
  return TestSocket.current;
}

async function sendHostCommand(text: string) {
  (await openedSocket()).receive(snapshot);
  await sendCommand(text);
}

function switchLens(name: string) {
  const key = { Radar: "1", Board: "2", Detail: "2", Treemap: "3", List: "4" }[
    name
  ];
  fireEvent.keyDown(document.body, { key });
}

it("hands free text to the configured widget and exposes four view-only page actions", async () => {
  const send = vi.fn().mockResolvedValue({ text: "Start with the release." });
  const open = vi.fn();
  const setToolCredential = vi.fn();
  type RunAction = (input: Record<string, unknown>) => { ok: boolean };
  const actions = new Map<string, RunAction>();
  vi.stubGlobal("solv", {
    actions: {
      register: ({ name, run }: { name: string; run: RunAction }) =>
        actions.set(name, run),
      unregister: (name: string) => actions.delete(name),
    },
  });
  customElements.define(
    "solv-chat",
    class extends HTMLElement {
      setToolCredential = setToolCredential;
      send = send;
      open = open;
    },
  );
  const solv = {
    widgetUrl: "https://assistant.example.test/widget.js",
    assistantKey: "release",
  };
  let workspaceId = "launch";
  fetchSession.mockImplementation(async (path: string) => {
    if (path === "/api/me")
      return Response.json({
        workspaceId,
        user: {
          id: "person@example.test",
          email: "person@example.test",
          name: null,
        },
        solv,
      });
    if (path === "/api/assistant-token")
      return Response.json({
        access_token: workspaceId,
        expires_in: 900,
        workspace_id: workspaceId,
        user_id: "person@example.test",
      });
    return Response.json([]);
  });
  const app = mountHost();
  const initialSocket = await openedSocket();
  initialSocket.receive(snapshot);
  const script = await waitFor(() => {
    const widgetScript = document.querySelector(
      `script[src="${solv.widgetUrl}"]`,
    );
    expect(widgetScript).not.toBeNull();
    return widgetScript!;
  });
  await act(async () => script.dispatchEvent(new Event("load")));
  expect(setToolCredential).toHaveBeenCalledWith(
    new URL("/mcp", location.href).href,
    "launch",
  );
  expect([...actions.keys()]).toEqual([
    "select_item",
    "zoom_band",
    "switch_lens",
    "open_guidance_editor",
  ]);
  const apply = (name: string, input: Record<string, unknown> = {}) => {
    act(() => expect(actions.get(name)?.(input)).toEqual({ ok: true }));
  };
  const socketMessages = initialSocket.send.mock.calls.length;
  apply("select_item", { item_id: goal.id });
  expect(
    within(screen.getByRole("region", { name: "Selected item" })).getByRole(
      "heading",
      { name: goal.title },
    ),
  ).toBeTruthy();
  apply("switch_lens", { lens: "board" });
  expect(
    screen.getByRole("table", { name: "Projects by time band" }),
  ).toBeTruthy();
  apply("zoom_band", { band: "today" });
  expect(
    screen.getByRole("button", { name: "Today", pressed: true }),
  ).toBeTruthy();
  apply("open_guidance_editor");
  expect(screen.getByRole("dialog", { name: "Guidance" })).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Guidance" })).getByRole(
      "button",
      { name: "Close" },
    ),
  );
  expect(initialSocket.send).toHaveBeenCalledTimes(socketMessages);

  await sendCommand("What should I focus on?");
  expect(screen.getByRole("status").textContent).toBe(
    "Start with the release.",
  );
  expect(send).toHaveBeenCalledExactlyOnceWith("What should I focus on?");
  expect(open).not.toHaveBeenCalled();
  await sendCommand("open chat");
  expect(open).toHaveBeenCalledExactlyOnceWith({ mode: "side", focus: true });

  const previousWidget = document.querySelector("solv-chat");
  workspaceId = "research";
  act(() => app.onWorkspaceChange());
  await waitFor(() =>
    expect(setToolCredential).toHaveBeenLastCalledWith(
      new URL("/mcp", location.href).href,
      "research",
    ),
  );
  expect(previousWidget?.isConnected).toBe(false);
  expect(
    document.querySelectorAll('script[src*="assistant.example.test"]'),
  ).toHaveLength(1);
  act(() => app.unmount());
  expect(actions.size).toBe(0);
  script.remove();
});

it("keeps the existing free-text response and never loads a widget when unconfigured", async () => {
  await openWorkspace();
  await sendCommand("open chat");
  expect(screen.getByText(COMMAND_HELP)).toBeTruthy();
  expect(document.querySelector("solv-chat")).toBeNull();
  expect(document.querySelector("script[src]")).toBeNull();
  expect(fetchSession.mock.calls.map(([path]) => path)).not.toContain(
    "/api/assistant-token",
  );
});

function openGraph() {
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  fireEvent.click(radar.getByRole("button", { name: "Dependencies" }));
}

async function openWorkspace(
  registry?: readonly [Lens, ...Lens[]],
  initialSnapshot: Extract<SocketMessage, { type: "SNAPSHOT" }> = snapshot,
  readWorkspaceApi: (path: string) => Response | Promise<Response> = () =>
    Response.json([]),
) {
  fetchSession.mockImplementation(async (path: string) =>
    path === "/api/me"
      ? Response.json({
          workspaceId: "default",
          user: { id: "user-1", email: "person@example.test", name: null },
        })
      : readWorkspaceApi(path),
  );
  const previousSocket = TestSocket.current;
  const view = render(<App registry={registry} />);
  await waitFor(() => expect(TestSocket.current).not.toBe(previousSocket));
  TestSocket.current.receive(initialSnapshot);
  return view;
}

function toastRegion() {
  return within(screen.getByRole("region", { name: "Confirmations" }));
}

async function openCommandBar(...results: (Response | Promise<Response>)[]) {
  const submit = vi.fn<(_text: string) => Response | Promise<Response>>();
  const bodies: Record<string, unknown>[] = [];
  for (const result of results) submit.mockReturnValueOnce(result);
  fetchSession.mockImplementation(
    async (path: string, options?: RequestInit) => {
      if (path === "/api/me") {
        return Response.json({
          workspaceId: "default",
          user: { id: "user-1", email: "person@example.test", name: null },
          capabilities: { command: true, transcription: false },
        });
      }
      if (path === "/api/command") {
        const body = JSON.parse(String(options?.body));
        bodies.push(body);
        return submit(body.text);
      }
      return Response.json([]);
    },
  );
  const previousSocket = TestSocket.current;
  render(<App />);
  await waitFor(() => expect(TestSocket.current).not.toBe(previousSocket));
  TestSocket.current.receive(snapshot);
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Workspace command",
  });
  const send = (text?: string) => {
    if (text !== undefined)
      fireEvent.change(draft, { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  };
  return { draft, send, submit, bodies };
}

it("waits for confirmation of an Area proposal and undoes it locally", async () => {
  const member = { ...project, id: "course", name: "Training" };
  const rows = [{ id: member.id, before: null, after: "Study" }];
  const { send, submit } = await openCommandBar(
    commandResult("Study: " + member.name, {
      suggestions: [
        { label: "Confirm", text: "Confirm Area assignments", areas: { rows } },
      ],
    }),
  );
  const socket = TestSocket.current;
  socket.receive({ type: "PROJECT_UPSERT", seq: 2, project: member });
  socket.send.mockClear();
  send("group my projects into Work and Study");
  const confirm = await screen.findByRole("button", { name: "Confirm" });
  expect(socket.send).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() =>
    expect(socket.latestRequest()).toMatchObject({
      type: "SET_AREAS",
      input: { rows },
    }),
  );
  socket.receive({
    type: "ACK",
    seq: 3,
    requestId: socket.latestRequest().requestId,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(socket.latestRequest()).toMatchObject({
    type: "SET_AREAS",
    input: { rows: [{ id: member.id, before: "Study", after: null }] },
  });
  socket.receive({
    type: "ACK",
    seq: 4,
    requestId: socket.latestRequest().requestId,
  });
  await screen.findByText("Command undone.");
  expect(submit).toHaveBeenCalledTimes(1);
});

function deferredCommandResult() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function commandResult(summary: string, extra: Record<string, unknown> = {}) {
  return Response.json({
    summary,
    needsClarification: false,
    changes: [],
    ...extra,
  });
}

it("clears the line, shows working in the line, and drains queued commands in order", async () => {
  const first = deferredCommandResult();
  const second = deferredCommandResult();
  const { draft, send, submit, bodies } = await openCommandBar(
    first.promise,
    second.promise,
  );
  send("Prepare the next release");
  expect(draft.value).toBe("");
  expect(draft.readOnly).toBe(false);
  // No empty card says "thinking": the line itself shows the work, and Send
  // turns into Stop.
  expect(
    screen.queryByRole("region", { name: "Command conversation" }),
  ).toBeNull();
  expect(screen.getByRole("status", { name: "Working" }).textContent).toBe(
    "Working…",
  );
  expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
  expect(draft.placeholder).toBe("");

  send("Also check its changelog");
  expect(draft.value).toBe("");
  expect(screen.getByRole("status", { name: "Working" }).textContent).toContain(
    "1 queued",
  );
  await waitFor(() =>
    expect(submit.mock.calls).toEqual([["Prepare the next release"]]),
  );
  fireEvent.change(draft, { target: { value: "Work in progress" } });
  // Typed text takes the line back, with Send to queue it.
  expect(screen.queryByRole("status", { name: "Working" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();

  first.resolve(commandResult("Prepared the release."));
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("queued")).toBeNull();
  expect(bodies[1].previous).toEqual([
    {
      text: "Prepare the next release",
      summary: "Prepared the release.",
      changes: [],
    },
  ]);
  const thread = document.querySelector<HTMLDivElement>(".chat-thread")!;
  expect(thread.dataset.open).toBe("false");
  vi.spyOn(thread, "scrollHeight", "get").mockReturnValue(640);
  second.resolve(commandResult("Checked the changelog."));
  await screen.findByText("Checked the changelog.");
  // A single capped reply starts at the beginning, not its last action.
  expect(thread.scrollTop).toBe(0);
  expect(draft.value).toBe("Work in progress");
  expect(screen.queryByText("Prepared the release.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /1 earlier/ }));
  expect(screen.getByText("Prepared the release.")).toBeTruthy();

  fireEvent.keyDown(draft, { key: "Escape" });
  expect(thread.dataset.open).toBe("false");
  expect(screen.queryByText("Prepared the release.")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /1 earlier/ }));
  expect(thread.dataset.open).toBe("true");
  const field = screen.getByRole("region", { name: "Attention field" });
  fireEvent.click(within(field).getByRole("button", { name: goal.title }));
  // Selecting work on the radar dismisses the floating reply and its thread.
  expect(thread.isConnected).toBe(false);
  expect(screen.queryByText("Prepared the release.")).toBeNull();
  expect(draft.value).toBe("Work in progress");
});

const heavySnapshot = {
  ...snapshot,
  seq: 2,
  items: Array.from({ length: 18 }, (_, i) => ({
    ...goal,
    id: `task-${i}`,
    title: `Publish release notes ${i}`,
    progress: { done: 0, total: 0 },
    ...(i < 5 && { handoff: 1 as const, handoff_note: "Approve?" }),
  })),
};

it("keeps a dismissed heavy-day reply hidden until a new reply, with history on demand", async () => {
  const second = deferredCommandResult();
  const { draft, send } = await openCommandBar(
    commandResult("Release notes ready."),
    second.promise,
  );
  act(() => TestSocket.current.receive(heavySnapshot));
  send("Prepare release notes");
  await screen.findByText("Release notes ready.");
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  act(() => draft.focus());
  fireEvent.click(draft);
  expect(screen.queryByText("Release notes ready.")).toBeNull();
  send("Schedule the review");
  await screen.findByRole("status", { name: "Working" });
  expect(screen.queryByText("Release notes ready.")).toBeNull();
  second.resolve(commandResult("Review scheduled."));
  await screen.findByText("Review scheduled.");
  expect(screen.queryByText("Release notes ready.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /1 earlier/ }));
  expect(screen.getByText("Release notes ready.")).toBeTruthy();
});

it.each(["clarification", "failure"])(
  "restores a dismissed heavy-day %s before the next submission",
  async (mode) => {
    const { draft, send } = await openCommandBar(
      mode === "clarification"
        ? commandResult("Which project?", {
            needsClarification: true,
            options: ["Inbox"],
          })
        : Response.json(
            { error: { message: "Unavailable." } },
            { status: 503 },
          ),
    );
    act(() => TestSocket.current.receive(heavySnapshot));
    send("Move the release notes");
    const name = mode === "clarification" ? "Cancel" : "Retry";
    await screen.findByRole("button", { name });
    const close = document.querySelector<HTMLButtonElement>(
      ".chat-head .close-control",
    )!;
    act(() => close.focus());
    fireEvent.click(close);
    expect(screen.queryByRole("button", { name })).toBeNull();
    act(() => draft.focus());
    expect(screen.getByRole("button", { name })).toBeTruthy();
    fireEvent.keyDown(draft, { key: "Escape" });
    expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(draft);
    expect(screen.getByRole("button", { name })).toBeTruthy();
    fireEvent.keyDown(draft, { key: "Escape" });
    fireEvent.change(draft, { target: { value: "A new draft" } });
    expect(screen.getByRole("button", { name })).toBeTruthy();
  },
);

it("keeps a dense selection's full title and reveals omitted titles on hover", async () => {
  mockRadarSize(1050, 800);
  const title = "Choose a payment provider for Goforex";
  const items = heavySnapshot.items.map((item, i) =>
    i === 11 ? { ...item, title, short_title: "Choose…" } : item,
  );
  await openWorkspace(undefined, {
    ...heavySnapshot,
    items: [...items, { ...goal, id: "later", scheduled_on: "2024-04-04" }],
  });
  const label = (id: string) =>
    document.querySelector(`[data-label-for="${id}"]`);
  const bubble = (id: string) =>
    document.querySelector(`[data-radar-bubble="${id}"]`)!;
  const hidden = items.find((item) => !label(item.id));
  expect(hidden).toBeDefined();
  fireEvent.pointerEnter(bubble(hidden!.id), { pointerType: "mouse" });
  expect(label(hidden!.id)).toBeTruthy();
  fireEvent.pointerLeave(bubble(hidden!.id), { pointerType: "mouse" });
  fireEvent.click(bubble("task-11"));
  const lines = label("task-11")!.querySelectorAll(".radar-item-title tspan");
  expect(lines.length).toBeLessThanOrEqual(2);
  expect([...lines].map((line) => line.textContent).join(" ")).toBe(title);
});

it("reveals omitted outer titles on hover and selection even with an empty Today", async () => {
  mockRadarSize(850, 600);
  const items = Array.from({ length: 36 }, (_, i) => ({
    ...goal,
    id: "outer-" + i,
    progress: { done: 0, total: 0 },
    title: "Write the Heed docs for the next release " + i,
    scheduled_on: ["2024-04-04", "2024-04-25", null][i % 3] ?? null,
  }));
  const { container } = await openWorkspace(undefined, { ...snapshot, items });
  const label = (id: string) =>
    container.querySelector(`[data-label-for="${id}"]`);
  expect(container.querySelectorAll("[data-radar-bubble]")).toHaveLength(
    items.length,
  );
  expect(items.some(({ id }) => label(id))).toBe(true);
  const hidden = items.find(({ id }) => !label(id))!;
  const bubble = container.querySelector(`[data-radar-bubble="${hidden.id}"]`)!;
  fireEvent.pointerEnter(bubble, { pointerType: "mouse" });
  expect(label(hidden.id)).toBeTruthy();
  fireEvent.pointerLeave(bubble, { pointerType: "mouse" });
  expect(label(hidden.id)).toBeNull();
  fireEvent.click(bubble);
  expect(label(hidden.id)?.getAttribute("data-selected")).toBe("true");
});

it("opens all questions from the first two, then inspects one in a sheet", async () => {
  mockViewport(false, true);
  await openWorkspace(undefined, heavySnapshot);
  const questions = () =>
    within(screen.getByRole("region", { name: "Needs you" }));
  expect(questions().getAllByRole("button")).toHaveLength(3);
  fireEvent.click(
    questions().getByRole("button", { name: /3 more questions/ }),
  );
  expect(questions().getAllByRole("button")).toHaveLength(5);
  fireEvent.click(questions().getAllByRole("button")[0]);
  expect(document.querySelector(".attention-stream[data-card]")).toBeTruthy();
});

it("rings only an acknowledged add briefly and confirms the stored title", async () => {
  await openWorkspace();
  const socket = TestSocket.current;
  const title = "Call the accountant about Q4 VAT";
  const ring = () =>
    document.querySelector(
      '.radar-node[data-highlighted] [data-radar-bubble="vat"]',
    );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await sendCommand("add " + title + " tomorrow");
    expect(socket.latestRequest()).toMatchObject({
      type: "ADD_ITEM",
      input: { title, scheduled_on: "2024-04-04" },
    });
    act(() =>
      socket.receive({
        type: "ITEM_UPSERT",
        seq: 2,
        item: { ...goal, id: "vat", title, scheduled_on: "2024-04-04" },
      }),
    );
    expect(ring()).toBeNull();
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: 3,
        item_id: "vat",
        requestId: socket.latestRequest().requestId,
      }),
    );
    expect(
      screen.getByText(
        "Added “Call the accountant about Q4 VAT” to Inbox for tomorrow (Thu).",
      ),
    ).toBeTruthy();
    expect(ring()).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(ring()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps dense phone questions legible without the desktop zoom controls", async () => {
  mockViewport(false, true);
  mockRadarSize(390, 590);
  await openWorkspace(undefined, heavySnapshot);
  fireEvent.click(screen.getByRole("button", { name: "Radar" }));
  expect(document.querySelectorAll("[data-radar-bubble]")).toHaveLength(18);
  expect(document.querySelectorAll(".radar-bubble-label")).toHaveLength(5);
  expect(screen.queryByRole("button", { name: "Zoom into Today" })).toBeNull();
});

it("rings all phone reply targets without overlapping the packed question labels", async () => {
  mockViewport(false, true);
  mockRadarSize(390, 590);
  localStorage.setItem("heed.phoneTab", "radar");
  const mentions = ["task-0", "task-3", "task-15", "task-17"];
  const { send } = await openCommandBar(
    commandResult("Plan ready.", { mentions }),
  );
  act(() => TestSocket.current.receive(heavySnapshot));
  const labels = () =>
    [...document.querySelectorAll(".radar-bubble-label")]
      .map((node) => node.getAttribute("data-label-for"))
      .sort();
  const packed = labels();
  expect(packed).toHaveLength(5);
  send("plan tomorrow");
  await waitFor(() =>
    expect(
      [
        ...document.querySelectorAll(
          ".radar-node[data-highlighted] [data-radar-bubble]",
        ),
      ]
        .map((node) => node.getAttribute("data-radar-bubble"))
        .sort(),
    ).toEqual([...mentions].sort()),
  );
  expect(labels()).toEqual(packed);
});

it("keeps three consecutive commands compact until earlier replies are requested", async () => {
  const { send } = await openCommandBar(
    commandResult("Draft added."),
    commandResult("Call added."),
    commandResult("I didn't catch that."),
  );
  send("Draft the Q1 plan");
  await screen.findByText("Draft added.");
  send("Call the bank tomorrow");
  await screen.findByText("Call added.");
  send("Finish it then call the agent");
  await screen.findByText("I didn't catch that.");
  expect(screen.queryByText("Draft added.")).toBeNull();
  expect(screen.queryByText("Call added.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /2 earlier/ }));
  expect(screen.getByText("Draft added.")).toBeTruthy();
  expect(screen.getByText("Call added.")).toBeTruthy();
});

it("keeps follow-ups compact until explicit history navigation and folds on empty blur", async () => {
  const { draft, send } = await openCommandBar(
    commandResult("Release notes ready."),
    commandResult("Review scheduled."),
  );
  act(() => draft.focus());
  expect(
    screen.queryByRole("region", { name: "Command conversation" }),
  ).toBeNull();
  send("Prepare release notes");
  await screen.findByText("Release notes ready.");
  send("Schedule the review");
  await screen.findByText("Review scheduled.");

  const thread = document.querySelector<HTMLDivElement>(".chat-thread")!;
  expect(thread.dataset.open).toBe("false");
  expect(screen.queryByText("Release notes ready.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /1 earlier/ }));
  act(() => thread.focus());
  expect(thread.dataset.open).toBe("true");

  act(() => draft.focus());
  act(() => draft.blur());
  expect(thread.dataset.open).toBe("false");
  expect(screen.queryByText("Release notes ready.")).toBeNull();

  vi.spyOn(thread, "scrollHeight", "get").mockReturnValue(640);
  act(() => draft.focus());
  fireEvent.click(draft);
  fireEvent.change(draft, { target: { value: "Checking" } });
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  expect(thread.dataset.open).toBe("false");
  expect(screen.queryByText("Release notes ready.")).toBeNull();
  fireEvent.change(draft, { target: { value: "" } });
  fireEvent.keyDown(draft, { key: "ArrowUp", isComposing: true });
  expect(thread.dataset.open).toBe("false");
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  expect(thread.dataset.open).toBe("true");
  expect(thread.scrollTop).toBe(640);
  expect(
    Array.from(
      thread.querySelectorAll(".chat-user"),
      (message) => message.textContent,
    ),
  ).toEqual(["Prepare release notes", "Schedule the review"]);

  fireEvent.change(draft, { target: { value: "Keep this draft" } });
  act(() => draft.blur());
  expect(thread.dataset.open).toBe("true");
  expect(draft.value).toBe("Keep this draft");
});

it("shows a long reply in full as plain text and scrolls a new command into view", async () => {
  // Live 0.4.49: the plan was cut off with "…" after two lines, as a button.
  const summary =
    "Proposed for tomorrow (Dec 12): Client repo & builds (Goforex), Client repo & builds (Trading Game), Hosted propr for Katja, and Russian proofreading.";
  const next = deferredCommandResult();
  const { send } = await openCommandBar(commandResult(summary), next.promise);
  send("plan tomorrow");
  const reply = await screen.findByText(summary);
  expect(reply.closest("button")).toBeNull();
  expect(reply.classList).toContain("chat-reply-text");
  expect(reply.dataset.full).toBe("true");
  expect(screen.queryByRole("button", { name: summary })).toBeNull();

  const thread = document.querySelector<HTMLDivElement>(".chat-thread")!;
  vi.spyOn(thread, "scrollHeight", "get").mockReturnValue(800);
  send("Summarize the rollout risks");
  expect(screen.queryByText(summary)).toBeNull();
  expect(screen.getByRole("button", { name: /1 earlier/ })).toBeTruthy();
  expect(screen.getByRole("status", { name: "Working" })).toBeTruthy();
  expect(thread.dataset.open).toBe("false");
  expect(thread.scrollTop).toBe(800);
  expect(thread.hasAttribute("data-pending")).toBe(true);
  expect(thread.querySelector(".chat-user")).toBeNull();
  expect(document.querySelector(".chat-echo")?.textContent).toBe(
    "Summarize the rollout risks",
  );
  next.resolve(commandResult("No issues."));
  await screen.findByText("No issues.");
  expect(thread.hasAttribute("data-pending")).toBe(false);
});

it("emphasises the items a visible reply names on the radar until it is dismissed", async () => {
  const solo = {
    ...tomorrow,
    id: "solo",
    title: "Invoice Acme",
    parent_id: null,
  };
  const { draft, send } = await openCommandBar(
    commandResult(`Proposed for tomorrow: ${solo.title}.`, {
      mentions: [solo.id],
    }),
  );
  act(() =>
    TestSocket.current.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: solo,
    } as SocketMessage),
  );
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const emphasis = (title: string) =>
    radar
      .getByRole("button", { name: title })
      .closest<SVGElement>(".radar-node")!;
  expect(emphasis(goal.title).hasAttribute("data-dimmed")).toBe(false);
  send("plan tomorrow");
  await screen.findByText(`Proposed for tomorrow: ${solo.title}.`);
  await waitFor(() =>
    expect(emphasis(goal.title).hasAttribute("data-dimmed")).toBe(true),
  );
  expect(emphasis(solo.title).hasAttribute("data-dimmed")).toBe(false);
  expect(emphasis(solo.title).hasAttribute("data-highlighted")).toBe(true);
  expect(document.querySelector(".chat-chip")?.textContent).toContain(
    solo.title,
  );
  // The explicitly opened thread has its own close control too.
  expect(document.activeElement).toBe(draft);
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  const card = screen.getByRole("region", { name: "Command conversation" });
  expect(card.dataset.open).toBe("true");
  const close = within(card).getByRole("button", { name: "Dismiss" });
  expect(close.className).toBe("close-control");
  expect(close.textContent).toBe("×");
  expect(close.closest(".chat-head")).toBeTruthy();
  fireEvent.click(close);
  expect(
    screen.queryByRole("region", { name: "Command conversation" }),
  ).toBeNull();
  expect(emphasis(goal.title).hasAttribute("data-dimmed")).toBe(false);
});

it("rings both clarification candidates until Cancel, retaining history without an empty strip", async () => {
  const { draft, send } = await openCommandBar(
    commandResult("Earlier."),
    commandResult("Which one?", {
      needsClarification: true,
      options: ["Billing", "Trading", "Both"],
      mentions: ["fx", "game"],
    }),
  );
  for (const [index, id] of ["fx", "game"].entries())
    act(() =>
      TestSocket.current.receive({
        type: "ITEM_UPSERT",
        seq: index + 2,
        item: {
          ...goal,
          id,
          title: "Client repo & builds",
          scheduled_on: index ? "2024-04-04" : null,
        },
      } as SocketMessage),
    );
  send("prepare release notes");
  await screen.findByText("Earlier.");
  send("snooze client repo until Wednesday");
  await screen.findByText("Which one?");
  await waitFor(() =>
    expect(
      document.querySelectorAll(".radar-node[data-highlighted]"),
    ).toHaveLength(2),
  );
  expect(document.querySelectorAll(".chat-actions .chat-chip")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.querySelector(".command-conversation")).toBeNull();
  expect(document.querySelector(".radar-node[data-highlighted]")).toBeNull();
  fireEvent.keyDown(draft, { key: "ArrowUp" });
  expect(screen.getByText("Earlier.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
});

describe("the plan tomorrow reply card", () => {
  const plan = () =>
    commandResult("Proposed for tomorrow: Ship.", {
      suggestions: [
        {
          label: "Schedule these for tomorrow",
          text: "schedule Ship for tomorrow",
        },
        { label: "Smaller set", text: "schedule only Ship for tomorrow" },
      ],
    });
  const card = () =>
    screen.queryByRole("region", { name: "Command conversation" });

  it.each(["the empty line", "the card"])(
    "dismisses with Escape from %s",
    async (where) => {
      const { draft, send } = await openCommandBar(plan());
      send("plan tomorrow");
      await screen.findByText("Proposed for tomorrow: Ship.");
      expect(card()!.dataset.open).toBe("false");
      const target =
        where === "the card"
          ? screen.getByRole("button", { name: "Schedule these for tomorrow" })
          : draft;
      act(() => target.focus());
      expect(fireEvent.keyDown(target, { key: "Escape" })).toBe(false);
      expect(card()).toBeNull();
      expect(
        screen.queryByRole("group", { name: "Suggested replies" }),
      ).toBeNull();
      if (where === "the empty line")
        expect(document.activeElement).toBe(draft);
    },
  );

  it("keeps the card when Escape leaves a line with a draft", async () => {
    const { draft, send } = await openCommandBar(plan());
    send("plan tomorrow");
    await screen.findByText("Proposed for tomorrow: Ship.");
    fireEvent.change(draft, { target: { value: "and" } });
    fireEvent.keyDown(draft, { key: "Escape" });
    expect(card()).not.toBeNull();
  });

  it("makes the first suggestion primary and the others secondary", async () => {
    const { send, submit } = await openCommandBar(
      plan(),
      commandResult("Scheduled Ship."),
    );
    send("plan tomorrow");
    const [first, second] = within(
      await screen.findByRole("group", { name: "Suggested replies" }),
    ).getAllByRole("button");
    expect(first.textContent).toBe("Schedule these for tomorrow");
    expect(first.className).toBe("chat-suggestion");
    expect(first.hasAttribute("data-primary")).toBe(true);
    expect(second.className).toBe("chat-suggestion");
    expect(second.hasAttribute("data-primary")).toBe(false);
    fireEvent.click(second);
    await screen.findByText("Scheduled Ship.");
    expect(submit).toHaveBeenLastCalledWith("schedule only Ship for tomorrow");
  });

  it("keeps the plan tomorrow shortcut while its reply shows", async () => {
    const { send } = await openCommandBar(plan());
    const prompts = () =>
      within(screen.getByRole("group", { name: "Quick prompts" }))
        .getAllByRole("button")
        .filter((button) => button.className === "prompt-pill")
        .map(({ textContent }) => textContent);
    expect(prompts()).toEqual(["plan tomorrow", "edit guidance"]);
    fireEvent.click(screen.getByRole("button", { name: "plan tomorrow" }));
    await screen.findByText("Proposed for tomorrow: Ship.");
    expect(prompts()).toEqual(["plan tomorrow", "edit guidance"]);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(prompts()).toEqual(["plan tomorrow", "edit guidance"]);
    send("Summarize the rollout risks");
    expect(prompts()).toEqual(["plan tomorrow", "edit guidance"]);
  });

  it("echoes the message beside the × instead of on its own line", async () => {
    const { send } = await openCommandBar(plan());
    send("plan tomorrow");
    await screen.findByText("Proposed for tomorrow: Ship.");
    const head = card()!.querySelector<HTMLElement>(".chat-head")!;
    const echo = head.querySelector<HTMLElement>(".chat-echo")!;
    expect(echo.textContent).toBe("plan tomorrow");
    expect(echo.nextElementSibling).toBe(
      within(head).getByRole("button", { name: "Dismiss" }),
    );
    expect(card()!.querySelector(".chat-user")).toBeNull();
  });
});

it("stops a command at work, and the reply card opens only then", async () => {
  const pending = deferredCommandResult();
  const { draft, send, submit } = await openCommandBar(
    pending.promise,
    commandResult("Planned."),
  );
  send("plan tomorrow");
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(
    screen.queryByRole("region", { name: "Command conversation" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(
    await screen.findByText(
      /^Stopped\. Anything the command had already changed stays/,
    ),
  ).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Working" })).toBeNull();
  expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  expect(draft.placeholder).toBe("Tell Heed what to change…");
  // A late response for the stopped request changes nothing.
  await act(async () => pending.resolve(commandResult("Too late.")));
  expect(screen.queryByText("Too late.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Planned.")).toBeTruthy();
});

it("links changed items and projects to the radar and undoes the latest changes", async () => {
  const { send } = await openCommandBar(
    commandResult("Updated the release plan.", {
      changes: [
        { type: "item", id: goal.id },
        { type: "project", id: project.id },
      ],
      undoId: "undo-1",
    }),
  );
  send("Revise the release plan");
  const chat = await screen.findByRole("region", {
    name: "Command conversation",
  });
  await waitFor(() =>
    expect(
      document.querySelector(
        '.radar-node[data-highlighted] [data-radar-bubble="goal"]',
      ),
    ).toBeTruthy(),
  );
  const itemChip = await within(chat).findByRole("button", {
    name: goal.title,
  });
  fireEvent.click(itemChip);
  expect(
    screen.getByRole("region", { name: "Selected item" }).textContent,
  ).toContain(goal.title);
  fireEvent.click(within(chat).getByRole("button", { name: project.name }));
  expect(document.querySelector(".chat-project-sector")).toBeTruthy();

  fireEvent.click(within(chat).getByRole("button", { name: "Undo" }));
  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "UNDO_COMMAND",
    input: { id: "undo-1" },
  });
  socket.receive({
    type: "ACK",
    seq: 2,
    requestId: socket.latestRequest().requestId,
  });
  await screen.findByText("Command undone.");
  expect(within(chat).queryByRole("button", { name: "Undo" })).toBeNull();
});

/** A failed exchange's own Dismiss, beside Retry (not the card's ×). */
const exchangeAction = (name: string) =>
  within(
    document.querySelector<HTMLElement>(
      ".chat-reply:has(> [role=alert]) .chat-actions",
    )!,
  ).getByRole("button", { name });

const suggestedReplies = [
  {
    label: "Create a Heed project for it",
    text: "Create project Heed and move “Create logo” there",
  },
  { label: "Move it to Inbox", text: "Move “Create logo” to Inbox" },
];

it.each(["compact", "expanded"])(
  "sends a tapped suggestion and clears the chips in the %s view",
  async (view) => {
    const { draft, send, submit, bodies } = await openCommandBar(
      commandResult("Added Create logo.", { suggestions: suggestedReplies }),
      commandResult("Created Heed."),
    );
    const field = screen.getByRole("region", { name: "Attention field" });
    fireEvent.click(within(field).getByRole("button", { name: goal.title }));
    send("Heed: Create logo");
    const chips = await screen.findByRole("group", {
      name: "Suggested replies",
    });
    const thread = document.querySelector<HTMLElement>(".chat-thread")!;
    expect(
      within(chips)
        .getAllByRole("button")
        .map(({ textContent }) => textContent),
    ).toEqual(suggestedReplies.map(({ label }) => label));
    act(() => draft.focus());
    if (view === "expanded") fireEvent.keyDown(draft, { key: "ArrowUp" });
    expect(thread.dataset.open).toBe(String(view === "expanded"));
    fireEvent.change(draft, { target: { value: "Keep this draft" } });

    const chip = within(thread).getByRole("button", {
      name: suggestedReplies[0].label,
    });
    fireEvent.click(chip, { detail: 1 });
    fireEvent.click(chip, { detail: 1 });
    expect(
      screen.queryByRole("group", { name: "Suggested replies" }),
    ).toBeNull();
    expect([...thread.querySelectorAll(".chat-user")].at(-1)?.textContent).toBe(
      suggestedReplies[0].text,
    );
    expect(draft.value).toBe("Keep this draft");
    expect(document.activeElement).toBe(thread);
    await screen.findByText("Created Heed.");
    expect(submit.mock.calls.slice(1)).toEqual([[suggestedReplies[0].text]]);
    expect(bodies[1]).toMatchObject({ selected_item_id: goal.id });
  },
);

it("sends suggestions to the model even when the quick interpreter knows the text", async () => {
  const { send, submit } = await openCommandBar(
    commandResult("Added Create logo.", {
      suggestions: [{ label: "Done", text: "zoom into today" }],
    }),
    commandResult("Here it is."),
  );
  send("Heed: Create logo");
  fireEvent.click(await screen.findByRole("button", { name: "Done" }));
  await screen.findByText("Here it is.");
  expect(submit).toHaveBeenLastCalledWith("zoom into today");
});

it("clears suggestions for good when another message is sent", async () => {
  const { send } = await openCommandBar(
    commandResult("Added Create logo.", { suggestions: suggestedReplies }),
    new Response(null, { status: 502 }),
  );
  send("Heed: Create logo");
  await screen.findByRole("group", { name: "Suggested replies" });
  send("Plan the launch");
  expect(screen.queryByRole("group", { name: "Suggested replies" })).toBeNull();
  await screen.findByRole("alert");
  fireEvent.click(exchangeAction("Dismiss"));
  expect(screen.getByText("Added Create logo.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Suggested replies" })).toBeNull();
});

it.each([
  ["no suggestions", undefined, []],
  [
    "the tapped one again",
    [
      { ...suggestedReplies[0], text: "Put “Create logo” in project Heed" },
      { label: "Make a project", text: suggestedReplies[0].text },
    ],
    [],
  ],
  [
    "its own suggestions",
    [suggestedReplies[0], { label: "Do it today", text: "Move it to today" }],
    ["Do it today"],
  ],
])(
  "shows only the new reply's chips after a tap when it has %s",
  async (_, suggestions, expected) => {
    const { send } = await openCommandBar(
      commandResult("Added Create logo.", { suggestions: suggestedReplies }),
      commandResult("Moved it to Heed.", { suggestions }),
    );
    send("Heed: Create logo");
    fireEvent.click(
      await screen.findByRole("button", { name: suggestedReplies[0].label }),
    );
    await screen.findByText("Moved it to Heed.");
    const labels = () =>
      [...document.querySelectorAll(".chat-suggestion")].map(
        ({ textContent }) => textContent,
      );
    expect(labels()).toEqual(expected);
    // The same in the thread, where the earlier reply is visible too.
    fireEvent.click(screen.getByRole("button", { name: /1 earlier/ }));
    expect(screen.getByText("Added Create logo.")).toBeTruthy();
    expect(labels()).toEqual(expected);
  },
);

it("tabs from the line through the suggestions and back", async () => {
  const { draft, send } = await openCommandBar(
    commandResult("Added Create logo.", { suggestions: suggestedReplies }),
  );
  send("Heed: Create logo");
  const [first, last] = within(
    await screen.findByRole("group", { name: "Suggested replies" }),
  ).getAllByRole("button");
  act(() => draft.focus());
  expect(fireEvent.keyDown(draft, { key: "Tab" })).toBe(false);
  expect(document.activeElement).toBe(first);
  expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
  expect(document.activeElement).toBe(draft);
  // The browser continues past the line from the last chip.
  act(() => last.focus());
  expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(true);
  expect(document.activeElement).toBe(draft);
});

/** The item card footer's ✓ Done. */
const cardDone = () =>
  within(screen.getByRole("region", selectedRegion)).getByRole("button", {
    name: "✓ Done",
  });

it("stacks toasts newest first above the compact chat card", async () => {
  const { draft, send } = await openCommandBar(
    commandResult("Release notes ready."),
    commandResult("Review scheduled."),
  );
  act(() => draft.focus());
  send("Prepare release notes");
  await screen.findByText("Release notes ready.");
  send("Schedule the review");
  await screen.findByText("Review scheduled.");
  act(() => draft.blur());

  const field = screen.getByRole("region", { name: "Attention field" });
  for (const { title } of [goal, tomorrow]) {
    fireEvent.click(within(field).getByRole("button", { name: title }));
    fireEvent.click(cardDone());
  }
  const card = screen.getByRole("region", { name: "Command conversation" });
  const region = screen.getByRole("region", { name: "Confirmations" });
  // Siblings in the overlay's column, toasts first: they cannot overlap.
  expect(
    region.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(card.parentElement).toBe(region.parentElement);
  expect(region.parentElement!.className).toBe("command-overlay");
  expect(
    Array.from(
      region.querySelectorAll(".toast > span"),
      (toast) => toast.textContent!.split(" done.")[0],
    ),
  ).toEqual([`Marked ${tomorrow.title}`, `Marked ${goal.title}`]);
  expect(field.querySelector(".toast")).toBeNull();

  expect(card.dataset.open).toBe("false");
  // The lone exchange's message sits in the head, beside the ×.
  expect(card.querySelector(".chat-head .chat-echo")!.textContent).toBe(
    "Schedule the review",
  );
  const [reply] = card.querySelector(".chat-exchange")!.children;
  expect(reply.className).toBe("chat-reply");

  fireEvent.click(within(region).getAllByRole("button", { name: "Undo" })[1]);
  expect(TestSocket.current.latestRequest()).toMatchObject({
    type: "UNDO_FINISH",
    input: { item_id: goal.id },
  });
  expect(region.children).toHaveLength(1);
  // Using a toast leaves the chat compact.
  expect(card.dataset.open).toBe("false");
});

async function openCompactCard(...later: (Response | Promise<Response>)[]) {
  const bar = await openCommandBar(
    commandResult("Added Create logo.", { suggestions: suggestedReplies }),
    ...later,
  );
  bar.send("Heed: Create logo");
  await screen.findByText("Added Create logo.");
  act(() => bar.draft.blur());
  return bar;
}

const chatCard = () =>
  screen.queryByRole("region", { name: "Command conversation" });

const closeChat = () =>
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

it("closes the compact card with its suggestions and toasts until a new toast", async () => {
  await openCompactCard();
  const field = screen.getByRole("region", { name: "Attention field" });
  const finish = ({ title }: { title: string }) => {
    fireEvent.click(within(field).getByRole("button", { name: title }));
    fireEvent.click(cardDone());
  };
  finish(goal);
  expect(toastRegion().getByText(/^Marked/)).toBeTruthy();
  closeChat();
  expect(chatCard()).toBeNull();
  expect(screen.queryByRole("group", { name: "Suggested replies" })).toBeNull();
  expect(toastRegion().queryByText(/^Marked/)).toBeNull();

  // Idle time does not bring it back as a chip.
  vi.mocked(Date.now).mockReturnValue(Date.now() + 120_000);
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.queryByRole("button", { name: "1 message" })).toBeNull();

  finish(tomorrow);
  expect(toastRegion().getByText(/^Marked/)).toBeTruthy();
  expect(screen.getByRole("group", { name: "Suggested replies" })).toBeTruthy();
});

it("shows a closed card again for a sent message and for its reply", async () => {
  const next = deferredCommandResult();
  const { draft, send } = await openCompactCard(next.promise);
  closeChat();
  send("Schedule the review");
  // Sending focuses the line.
  act(() => draft.blur());
  expect(chatCard()!.dataset.open).toBe("false");
  closeChat();
  expect(chatCard()).toBeNull();
  await act(async () => next.resolve(commandResult("Review scheduled.")));
  expect(await screen.findByText("Review scheduled.")).toBeTruthy();
  expect(chatCard()).not.toBeNull();
});

it("restores only the latest exchange on focus after dismissal", async () => {
  const { draft, send } = await openCompactCard(
    commandResult("Review scheduled."),
  );
  send("Schedule the review");
  await screen.findByText("Review scheduled.");
  act(() => draft.blur());
  closeChat();
  expect(chatCard()).toBeNull();
  act(() => draft.focus());
  expect(chatCard()!.dataset.open).toBe("false");
  expect(screen.queryByText("Added Create logo.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /1 earlier/ }));
  expect(chatCard()!.dataset.open).toBe("true");
  expect(screen.getByText("Added Create logo.")).toBeTruthy();
  expect(screen.getByText("Review scheduled.")).toBeTruthy();
  // The open thread has its × too.
  expect(screen.getByRole("button", { name: "Dismiss" }).className).toBe(
    "close-control",
  );
});

it("closes the compact card with Escape, leaving the view behind it open", async () => {
  const { draft } = await openCompactCard();
  openGraph();
  expect(inGraph()).toBe(true);
  // Selecting the radar item dismissed the reply. Restore it over the graph.
  expect(chatCard()).toBeNull();
  act(() => draft.focus());
  const close = screen.getByRole("button", { name: "Dismiss" });
  act(() => close.focus());
  fireEvent.keyDown(close, { key: "Escape", isComposing: true });
  expect(chatCard()).not.toBeNull();
  expect(fireEvent.keyDown(close, { key: "Escape" })).toBe(false);
  expect(chatCard()).toBeNull();
  expect(inGraph()).toBe(true);
  // Focus keeps its place beside the line without opening the thread.
  expect(document.activeElement?.className).toBe("command-overlay");
});

it("collapses an unfocused exchange after two minutes and reopens on focus", async () => {
  const { send, draft } = await openCommandBar(
    commandResult("Release notes are ready. Review them today."),
  );
  send("Prepare release notes");
  await screen.findByText("Release notes are ready. Review them today.");
  act(() => draft.blur());
  vi.mocked(Date.now).mockReturnValue(Date.now() + 120_000);
  fireEvent(document, new Event("visibilitychange"));
  expect(
    screen.getByRole("button", { name: "✓ Release notes are ready." }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "1 message" })).toBeTruthy();
  act(() => draft.focus());
  expect(
    screen.getByText("Release notes are ready. Review them today."),
  ).toBeTruthy();
});

it("shows answer chips for a clarification and submits the selected answer", async () => {
  const question = "Which project should I use?";
  const original = "Move the release notes";
  const { send, submit } = await openCommandBar(
    commandResult(question, {
      needsClarification: true,
      options: ["Billing", "Invoices"],
    }),
    commandResult("Moved them to Billing."),
  );
  send(original);
  await screen.findByText(question);
  fireEvent.click(screen.getByRole("button", { name: "Billing" }));
  await screen.findByText("Moved them to Billing.");
  expect(submit.mock.lastCall).toEqual([
    `Original request: ${original}\nClarifying question: ${question}\nUser's answer: Billing`,
  ]);
});

it.each(["answer", "Cancel"])(
  "keeps independent commands queued until the user chooses %s",
  async (action) => {
    const first = deferredCommandResult();
    const answer = deferredCommandResult();
    const next = deferredCommandResult();
    const original = "Move the review";
    const question = "Which project?";
    const { send, submit, bodies, draft } = await openCommandBar(
      first.promise,
      ...(action === "answer"
        ? [answer.promise, commandResult("Moved the review.")]
        : []),
      next.promise,
    );
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    fireEvent.click(radar.getByRole("button", { name: goal.title }));
    send(original);
    fireEvent.click(radar.getByRole("button", { name: tomorrow.title }));
    send("Prepare the release notes");
    send("add release checklist");
    fireEvent.click(radar.getByRole("button", { name: child.title }));
    first.resolve(
      commandResult(question, {
        needsClarification: true,
        options: ["Billing"],
      }),
    );
    await screen.findByText(question);
    expect(screen.getAllByText("queued")).toHaveLength(2);
    expect(submit.mock.calls.flat()).toEqual([original]);
    expect(draft.placeholder).toBe("Answer the question…");

    if (action === "answer") {
      fireEvent.click(screen.getByRole("button", { name: "Billing" }));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
      expect(bodies[1]).toMatchObject({
        text: `Original request: ${original}\nClarifying question: ${question}\nUser's answer: Billing`,
        selected_item_id: goal.id,
      });
      expect(screen.getAllByText("queued")).toHaveLength(2);
      answer.resolve(
        Response.json(
          { error: { message: "Try the answer again." } },
          { status: 502 },
        ),
      );
      await screen.findByText("Try the answer again.");
      expect(submit).toHaveBeenCalledTimes(2);
      expect(screen.getAllByText("queued")).toHaveLength(2);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    }

    await waitFor(() =>
      expect(submit).toHaveBeenCalledTimes(action === "answer" ? 4 : 2),
    );
    if (action === "answer") expect(bodies[2]).toEqual(bodies[1]);
    expect(bodies.at(-1)).toMatchObject({
      text: "Prepare the release notes",
      selected_item_id: tomorrow.id,
    });
    const socket = TestSocket.current;
    expect(socket.send).not.toHaveBeenCalled();
    next.resolve(commandResult("Prepared the release notes."));
    await waitFor(() =>
      expect(socket.latestRequest()).toMatchObject({
        type: "ADD_ITEM",
        input: { title: "release checklist" },
      }),
    );
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    });
    await screen.findByText(/Added.*release checklist/);
  },
);

function holdTranscript() {
  let finish: (text: string) => void;
  vi.stubGlobal(
    "SpeechRecognition",
    class extends EventTarget {
      start() {
        finish = (text) => {
          this.dispatchEvent(
            Object.assign(new Event("result"), {
              results: [[{ transcript: text }]],
            }),
          );
          this.dispatchEvent(new Event("end"));
        };
      }
      stop() {}
      abort() {}
    },
  );
  return async (text: string) => {
    await act(async () => finish(text));
  };
}

it("starts the text line with the microphone button, then the input and Send", async () => {
  holdTranscript();
  await openCommandBar();
  const form = document.querySelector(".command-controls")!;
  const parts = [...form.children]
    .filter((child) => !child.classList.contains("command-prefill-highlight"))
    .map((child) => child.className);
  expect(parts).toEqual([
    "subtle command-mic",
    "command-field",
    "command-send",
  ]);
  // The microphone replaces the "›" prompt, so nothing reads as a caret.
  expect(form.querySelector(".command-prompt")).toBeNull();
});

it("marks which one button a phone shows: the microphone, Send or Stop", async () => {
  holdTranscript();
  const pending = deferredCommandResult();
  const { draft, send } = await openCommandBar(pending.promise);
  const form = document.querySelector<HTMLElement>(".command-controls")!;
  expect(form.dataset.action).toBe("mic");
  fireEvent.change(draft, { target: { value: "plan tomorrow" } });
  expect(form.dataset.action).toBe("send");
  send();
  expect(form.dataset.action).toBe("stop");
  await act(async () => pending.resolve(commandResult("Planned.")));
  expect(form.dataset.action).toBe("mic");
});

it("starts the text line with a prompt when there is no microphone", async () => {
  await openCommandBar();
  const form = document.querySelector(".command-controls")!;
  expect(form.firstElementChild?.className).toBe("command-prompt");
  expect(screen.queryByRole("button", { name: "Hold to speak" })).toBeNull();
});

it("keeps speech started before a clarification independent and accepts a spoken answer", async () => {
  const finishSpeech = holdTranscript();
  const first = deferredCommandResult();
  const original = "Move the review";
  const question = "Which project?";
  const { send, submit } = await openCommandBar(
    first.promise,
    commandResult("Moved the review."),
    commandResult("Prepared the release notes."),
  );
  send(original);
  const microphone = screen.getByRole("button", { name: "Hold to speak" });
  fireEvent.click(microphone);
  first.resolve(commandResult(question, { needsClarification: true }));
  await screen.findByText(question);
  await finishSpeech("Prepare the release notes");
  expect(screen.getByText("queued")).toBeTruthy();
  expect(submit.mock.calls.flat()).toEqual([original]);

  fireEvent.click(microphone);
  await finishSpeech("Billing");
  await screen.findByText("Prepared the release notes.");
  expect(submit.mock.calls.flat()).toEqual([
    original,
    `Original request: ${original}\nClarifying question: ${question}\nUser's answer: Billing`,
    "Prepare the release notes",
  ]);
});

it("retains a spoken answer when its question is replaced during recognition", async () => {
  const finishSpeech = holdTranscript();
  const firstQuestion = "Which project?";
  const secondQuestion = "Which goal?";
  const { draft, send, submit } = await openCommandBar(
    commandResult(firstQuestion, { needsClarification: true }),
    commandResult(secondQuestion, { needsClarification: true }),
  );
  send("Move the review");
  await screen.findByText(firstQuestion);
  fireEvent.click(screen.getByRole("button", { name: "Hold to speak" }));
  send("Billing");
  await screen.findByText(secondQuestion);
  await finishSpeech("Invoices");
  expect(draft.value).toBe("Invoices");
  expect(screen.getByRole("alert").textContent).toContain("question changed");
  expect(submit).toHaveBeenCalledTimes(2);
});

it.each(["", "Keep this draft"])(
  "preserves a transcript if the queue fills during recording (draft: %j)",
  async (existingDraft) => {
    const finishSpeech = holdTranscript();
    const first = deferredCommandResult();
    const answer = deferredCommandResult();
    const next = deferredCommandResult();
    const { draft, send, submit } = await openCommandBar(
      first.promise,
      answer.promise,
      next.promise,
    );
    send("Move the review");
    const microphone = screen.getByRole<HTMLButtonElement>("button", {
      name: "Hold to speak",
    });
    fireEvent.click(microphone);
    for (let index = 1; index < 30; index++) send(`Queued command ${index}`);
    fireEvent.change(draft, { target: { value: existingDraft } });

    expect(microphone.disabled).toBe(false);
    await finishSpeech("Prepare the release notes");
    expect(microphone.disabled).toBe(true);
    // No reply yet, so no chat card opens for the queue.
    expect(
      screen.queryByRole("region", { name: "Command conversation" }),
    ).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("queue is full");
    expect(draft.value).toBe(existingDraft || "Prepare the release notes");
    if (existingDraft) {
      const recovery = within(
        screen.getByRole("group", { name: "Unsent transcript" }),
      );
      expect(recovery.getByText("Prepare the release notes")).toBeTruthy();
      const useTranscript = recovery.getByRole<HTMLButtonElement>("button", {
        name: "Use transcript",
      });
      expect(useTranscript.disabled).toBe(true);
      fireEvent.change(draft, { target: { value: "" } });
      fireEvent.click(useTranscript);
      expect(draft.value).toBe("Prepare the release notes");
    }

    first.resolve(
      commandResult("Which project?", {
        needsClarification: true,
        options: ["Billing"],
      }),
    );
    const option = await screen.findByRole("button", { name: "Billing" });
    fireEvent.click(option);
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(submit.mock.lastCall?.[0]).toContain("User's answer: Billing");
    expect(screen.getAllByText("queued")).toHaveLength(29);
    expect(draft.value).toBe("Prepare the release notes");
    answer.resolve(commandResult("Moved the review."));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(3));
    expect(submit.mock.lastCall?.[0]).toBe("Queued command 1");
    send();
    expect(draft.value).toBe("");
    // The oldest reply made room, so only work remains: the line counts it.
    expect(
      screen.getByRole("status", { name: "Working" }).textContent,
    ).toContain("29 queued");
  },
);

it.each(["Retry", "Dismiss"])(
  "holds queued sends after failure until %s",
  async (action) => {
    const first = deferredCommandResult();
    const { send, submit } = await openCommandBar(
      first.promise,
      ...(action === "Retry" ? [commandResult("Accepted the release.")] : []),
      commandResult("Checked the changelog."),
    );
    send("Prepare the next release");
    send("Also check its changelog");
    first.resolve(
      Response.json(
        { error: { message: "Try again shortly." } },
        { status: 502 },
      ),
    );
    await screen.findByText("Try again shortly.");
    expect(screen.getByText("queued")).toBeTruthy();
    expect(submit).toHaveBeenCalledTimes(1);
    fireEvent.click(exchangeAction(action));
    await screen.findByText("Checked the changelog.");
    expect(submit.mock.calls.flat()).toEqual([
      "Prepare the next release",
      ...(action === "Retry" ? ["Prepare the next release"] : []),
      "Also check its changelog",
    ]);
  },
);

it("keeps each clarification reply once, including when retrying a failed submission", async () => {
  const firstQuestion =
    "Which review do you mean: Billing or Invoices? Reply with the project name.";
  const secondQuestion = "Which goal is it under?";
  const firstReply = `\nClarifying question: ${firstQuestion}\nUser's answer: Billing`;
  const secondReply = `\nClarifying question: ${secondQuestion}\nUser's answer: Invoices`;
  const original = "Move the review to Today and attach this note: ".padEnd(
    COMMAND_TEXT_LIMIT -
      "Original request: ".length -
      firstReply.length -
      secondReply.length,
    "x",
  );
  const firstContinuation = `Original request: ${original}${firstReply}`;
  const secondContinuation = firstContinuation + secondReply;
  const { draft, send, submit } = await openCommandBar(
    Response.json({
      summary: firstQuestion,
      needsClarification: true,
      changes: [],
    }),
    Response.json({
      summary: secondQuestion,
      needsClarification: true,
      changes: [],
    }),
    Response.json(
      { error: { message: "Try again shortly." } },
      { status: 502 },
    ),
    Response.json({
      summary: "Moved the review to Today.",
      needsClarification: false,
      changes: [{ type: "item" }],
    }),
  );

  send(original);
  await screen.findByText(firstQuestion);
  expect(draft.placeholder).toBe("Answer the question…");
  expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  send("Billing");
  await screen.findByText(secondQuestion);
  send("Invoices");
  await screen.findByText("Try again shortly.");
  expect(draft.value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("Moved the review to Today.");
  expect(submit.mock.calls).toEqual([
    [original],
    [firstContinuation],
    [secondContinuation],
    [secondContinuation],
  ]);
});

it.each([true, false])(
  "continues a model clarification with a built-in date (item selected: %s)",
  async (selected) => {
    const original = "Could you arrange the billing review?";
    const question = "Which date should I use?";
    const { send, submit } = await openCommandBar(
      Response.json({
        summary: question,
        needsClarification: true,
        changes: [],
      }),
      Response.json({
        summary: "The review is scheduled.",
        needsClarification: false,
        changes: [],
      }),
    );
    if (selected) {
      const field = within(
        screen.getByRole("region", { name: "Attention field" }),
      );
      fireEvent.click(field.getByRole("button", { name: goal.title }));
    }
    send(original);
    await screen.findByText(question);
    send("Friday");
    await screen.findByText("The review is scheduled.");
    expect(submit.mock.calls).toEqual([
      [original],
      [
        `Original request: ${original}\nClarifying question: ${question}\nUser's answer: Friday`,
      ],
    ]);
    expect(TestSocket.current.send).not.toHaveBeenCalled();
  },
);

it("keeps the model question when a handoff answer is acknowledged", async () => {
  const original = "Could you arrange the billing review?";
  const question = "Which date should I use?";
  const { send, submit } = await openCommandBar(
    Response.json({ summary: question, needsClarification: true, changes: [] }),
    Response.json({
      summary: "Scheduled.",
      needsClarification: false,
      changes: [],
    }),
  );
  const item = { ...goal, handoff: 1, handoff_options: '["Staging"]' } as const;
  const socket = TestSocket.current;
  socket.receive({ type: "ITEM_UPSERT", seq: 2, item });
  send(original);
  await screen.findByText(question);
  const bubble = within(
    screen.getByRole("group", { name: `Answer ${item.title}` }),
  );
  expect(
    bubble.getByRole<HTMLButtonElement>("button", { name: "Reply…" }).disabled,
  ).toBe(true);
  await answerAfterDelay(() =>
    fireEvent.click(bubble.getByRole("button", { name: "Staging" })),
  );
  expect(socket.latestRequest()).toMatchObject({
    type: "ANSWER_HANDOFF",
    input: { item_id: item.id, text: "Staging" },
  });
  socket.receive({
    type: "ITEM_UPSERT",
    seq: 3,
    item: { ...item, handoff: 0 },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 4,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(screen.getByText(question)).toBeTruthy();
  send("Friday");
  await screen.findByText("Scheduled.");
  expect(submit.mock.lastCall).toEqual([
    `Original request: ${original}\nClarifying question: ${question}\nUser's answer: Friday`,
  ]);
});

it("runs a standalone built-in after Cancel cancels a clarification", async () => {
  const question = "Which date should I use?";
  const { send, submit } = await openCommandBar(
    Response.json({ summary: question, needsClarification: true, changes: [] }),
  );
  send("Could you arrange the billing review?");
  await screen.findByText(question);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.querySelector(".command-conversation")).toBeNull();
  send("zoom into today");
  await screen.findByText("Today in focus.");
  expect(submit).toHaveBeenCalledTimes(1);
});

it("starts item creation after a pending model command offers clarification", async () => {
  const question = "Which date should I use?";
  const { send, submit } = await openCommandBar(
    Response.json({ summary: question, needsClarification: true, changes: [] }),
  );
  send("Could you arrange the billing review?");
  const add = menuAction("Add item…") as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  await screen.findByText(question);

  expect(add.disabled).toBe(false);
  fireEvent.click(add);
  expect(screen.queryByText(question)).toBeNull();
  expect(commandInput().value).toBe("add ");
  expect(document.activeElement).toBe(commandInput());
  await sendCommand("add Check billing logs");

  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "ADD_ITEM",
    input: { title: "Check billing logs" },
  });
  expect(submit).toHaveBeenCalledTimes(1);
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
});

it("starts a fresh command after an ordinary result ending in a question mark", async () => {
  const summary = 'No item has the title "Ready?" — could it be archived?';
  const { draft, send, submit } = await openCommandBar(
    Response.json({ summary, needsClarification: false, changes: [] }),
    Response.json({
      summary: "Moved the review to Today.",
      needsClarification: false,
      changes: [{ type: "item" }],
    }),
  );

  send("Where is my Ready? item?");
  await screen.findByText(summary);
  expect(draft.placeholder).toBe("Tell Heed what to change…");
  send("Could you move the billing review to Today?");
  await screen.findByText("Moved the review to Today.");
  expect(submit.mock.lastCall).toEqual([
    "Could you move the billing review to Today?",
  ]);
});

it("keeps an oversized spoken clarification local and lets the user restate the request", async () => {
  mockViewport(false);
  vi.stubGlobal(
    "SpeechRecognition",
    class extends EventTarget {
      start() {
        this.dispatchEvent(
          Object.assign(new Event("result"), {
            results: [[{ transcript: "Billing" }]],
          }),
        );
        queueMicrotask(() => this.dispatchEvent(new Event("end")));
      }
    },
  );
  const question = "Which project contains the review?";
  const original = "Move the review to Today and attach this note: ".padEnd(
    COMMAND_TEXT_LIMIT,
    "x",
  );
  const restated = "Move the review in Billing to Today.";
  const { draft, send, submit } = await openCommandBar(
    Response.json({ summary: question, needsClarification: true, changes: [] }),
    Response.json({
      summary: "Moved the review to Today.",
      needsClarification: false,
      changes: [{ type: "item" }],
    }),
  );

  send(original);
  await screen.findByText(question);
  fireEvent.click(screen.getByRole("button", { name: "Hold to speak" }));
  await screen.findByText("Billing");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "restate the complete request",
  );
  expect(submit.mock.calls).toEqual([[original]]);
  expect(draft.value).toBe("");
  expect(screen.getByText(question)).toBeTruthy();

  fireEvent.click(
    within(screen.getByRole("alert").parentElement!).getByRole("button", {
      name: "Dismiss",
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alert")).toBeNull();
  send(restated);
  await screen.findByText("Moved the review to Today.");
  expect(submit.mock.calls).toEqual([[original], [restated]]);
});

const notificationItem = {
  ...goal,
  id: "older-item",
  title: "Review payment alerts",
  status: "done",
  completed_at: "2024-03-01T12:00:00Z",
} as const;
const selectedRegion = { name: "Selected item" };

/** Clicks an answer, then lets its five-second undo window run out. */
async function answerAfterDelay(click: () => void) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    click();
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
  } finally {
    vi.useRealTimers();
  }
}

function missingItem() {
  return Response.json(
    { error: { code: "not_found", message: "Item not found" } },
    { status: 404 },
  );
}

async function openNotificationItem(lookup: () => Response) {
  window.history.replaceState(null, "", `/?item=${notificationItem.id}`);
  await openWorkspace(undefined, snapshot, (path) =>
    path === `/api/items/${notificationItem.id}` ? lookup() : Response.json([]),
  );
  return TestSocket.current;
}

it.each(["blocked", "done", "cancelled"])(
  "shows only open handoffs for off-canvas notification items (status: %s)",
  async (status) => {
    const item = {
      ...notificationItem,
      status,
      handoff: 1,
      handoff_note: "Which alerts should we keep?",
      handoff_options: '["Payment failures"]',
    };
    await openNotificationItem(() => Response.json(item));
    await screen.findByRole("heading", { name: item.title });
    const bubble = screen.queryByRole("group", {
      name: `Question about ${item.title}`,
    });
    if (status === "blocked") {
      expect(within(bubble!).getByText(item.handoff_note)).toBeTruthy();
      expect(
        within(bubble!).getByRole("button", { name: "Payment failures" }),
      ).toBeTruthy();
    } else {
      expect(bubble).toBeNull();
      const socket = TestSocket.current;
      await sendCommand("Please summarize last quarter");
      expect(screen.getByText(COMMAND_HELP)).toBeTruthy();
      expect(socket.send).not.toHaveBeenCalled();
    }
  },
);

it("discards the notification fallback when a reopened item enters the canvas", async () => {
  const lookup = vi
    .fn(missingItem)
    .mockReturnValueOnce(Response.json(notificationItem));
  const socket = await openNotificationItem(lookup);
  await screen.findByRole("heading", { name: notificationItem.title });

  const reopened = {
    ...notificationItem,
    title: "Review new payment alerts",
    status: "queued",
    completed_at: null,
  } as const;
  socket.receive({ type: "ITEM_UPSERT", seq: 2, item: reopened });
  expect(screen.getByRole("heading", { name: reopened.title })).toBeTruthy();
  expect(lookup).toHaveBeenCalledTimes(1);

  socket.receive({ type: "ITEM_REMOVE", seq: 3, item_id: reopened.id });
  expect(screen.queryByRole("region", selectedRegion)).toBeNull();
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("region", selectedRegion)).toBeNull();
});

it("closes the notification summary when an off-canvas item is removed", async () => {
  const lookup = vi
    .fn(missingItem)
    .mockReturnValueOnce(Response.json(notificationItem));
  const socket = await openNotificationItem(lookup);
  await screen.findByRole("heading", { name: notificationItem.title });

  socket.receive({ type: "ITEM_REMOVE", seq: 2, item_id: notificationItem.id });
  expect(screen.queryByRole("region", selectedRegion)).toBeNull();
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("region", selectedRegion)).toBeNull();
});

it("ignores a notification lookup still parsing its response when the item is removed", async () => {
  const response = new Response();
  let finishBody!: () => void;
  const json = vi.spyOn(response, "json").mockImplementation(
    () =>
      new Promise((resolve) => {
        finishBody = () => resolve(notificationItem);
      }),
  );
  const lookup = vi.fn(missingItem).mockReturnValueOnce(response);
  const socket = await openNotificationItem(lookup);
  await waitFor(() => expect(json).toHaveBeenCalledOnce());

  socket.receive({ type: "ITEM_REMOVE", seq: 2, item_id: notificationItem.id });
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
  await act(async () => finishBody());
  expect(screen.queryByRole("region", selectedRegion)).toBeNull();
});

it.each([false, true])(
  "revalidates an off-canvas notification item after resync (exists: %s)",
  async (exists) => {
    const lookup = vi
      .fn(() =>
        exists
          ? Response.json({ ...notificationItem, title: "Updated alerts" })
          : missingItem(),
      )
      .mockReturnValueOnce(Response.json(notificationItem));
    const socket = await openNotificationItem(lookup);
    await screen.findByRole("heading", { name: notificationItem.title });

    socket.receive({ type: "ITEM_UPSERT", seq: 3, item: goal });
    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "GET_SNAPSHOT" }),
    );
    socket.receive({ ...snapshot, seq: 4 });
    expect(screen.queryByRole("region", selectedRegion)).toBeNull();
    await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
    if (exists)
      expect(
        await screen.findByRole("heading", { name: "Updated alerts" }),
      ).toBeTruthy();
    else expect(screen.queryByRole("region", selectedRegion)).toBeNull();
  },
);

it("keeps fall-back completions in Done until workspace midnight", async () => {
  const completed_at = "2026-11-01T04:05:00Z";
  vi.mocked(Date.now).mockReturnValue(Date.parse(completed_at));
  await openWorkspace();
  switchLens("List");
  TestSocket.current.receive({
    ...snapshot,
    seq: 2,
    settings: { ...snapshot.settings, timezone: "America/New_York" },
    items: [goal, child],
  });
  TestSocket.current.receive({
    type: "ITEM_UPSERT",
    seq: 3,
    item: { ...goal, status: "done", completed_at },
  });
  TestSocket.current.receive({
    type: "ITEM_UPSERT",
    seq: 4,
    item: { ...child, status: "done", completed_at },
  });

  const list = within(screen.getByRole("region", { name: "List" }));
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  const doneToday = () =>
    within(stream.getByRole("region", { name: "Done today" }));
  const advanceTo = (time: string) => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(time));
    fireEvent(document, new Event("visibilitychange"));
  };

  const listGoal = { name: new RegExp(goal.title) };
  expect(list.getByRole("button", listGoal)).toBeTruthy();
  expect(doneToday().getByRole("button", { name: goal.title })).toBeTruthy();

  advanceTo("2026-11-02T04:30:00Z");
  expect(list.queryByRole("button", listGoal)).toBeNull();
  const row = doneToday().getByRole("button", { name: goal.title });
  fireEvent.click(row);
  // The item card replaces the lists until it is closed.
  expect(
    within(screen.getByRole("region", selectedRegion)).getByRole("heading", {
      name: goal.title,
    }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));

  expect(doneToday().getByRole("button", { name: child.title })).toBeTruthy();

  advanceTo("2026-11-02T05:00:00Z");
  expect(stream.queryByRole("region", { name: "Done today" })).toBeNull();
});

it("shows a nested List item as waiting on a hidden item until it completes", async () => {
  await openWorkspace();
  switchLens("List");
  const socket = TestSocket.current;
  const blocker = { ...goal, id: "blocker", hidden: 1 as const };
  const dependency = { item_id: tomorrow.id, blocked_by_id: blocker.id };
  const list = within(screen.getByRole("region", { name: "List" }));

  socket.receive({
    ...snapshot,
    seq: 2,
    items: [...snapshot.items, blocker],
    dependencies: [dependency],
  });
  const row = within(
    list.getByRole("button", { name: new RegExp(tomorrow.title) }),
  );
  expect(row.getByText("Waiting")).toBeTruthy();
  expect(row.queryByText("Blocked")).toBeNull();

  socket.receive({
    type: "ITEM_UPSERT",
    seq: 3,
    item: { ...blocker, status: "done", completed_at: "2024-04-03T12:00:00Z" },
  });
  expect(row.getByText("Queued")).toBeTruthy();
});

it("updates List status when a dependency is added or removed live", async () => {
  await openWorkspace();
  switchLens("List");
  const socket = TestSocket.current;
  const dependency = { item_id: goal.id, blocked_by_id: tomorrow.id };
  const list = within(screen.getByRole("region", { name: "List" }));
  const row = within(
    list.getByRole("button", { name: new RegExp(goal.title) }),
  );
  expect(row.getByText("Queued")).toBeTruthy();

  socket.receive({ type: "DEPENDENCY_ADD", seq: 2, dependency });
  expect(row.getByText("Waiting")).toBeTruthy();

  socket.receive({ type: "DEPENDENCY_REMOVE", seq: 3, dependency });
  expect(row.getByText("Queued")).toBeTruthy();
});

it("switches registered lenses, retains the selection and returns to radar on reload", async () => {
  const detail: Lens = {
    id: "detail",
    label: "Detail",
    component: ({ selectedId }) => <p>Selected item {selectedId}</p>,
  };
  const registry = [lensRegistry[0], detail] as const;
  const view = await openWorkspace(registry);
  fireEvent.click(
    within(screen.getByRole("complementary", { name: "Day stream" })).getByRole(
      "button",
      { name: child.title },
    ),
  );
  switchLens("Detail");
  expect(screen.getByText("Selected item child")).toBeTruthy();
  view.unmount();

  await openWorkspace(registry);
  expect(screen.getByRole("region", { name: "Attention field" })).toBeTruthy();
});

it("requests one replacement snapshot on a sequence gap", async () => {
  await openWorkspace();
  const socket = TestSocket.current;
  socket.receive({ type: "ITEM_REMOVE", seq: 3, item_id: goal.id });
  socket.receive({ type: "ITEM_REMOVE", seq: 4, item_id: child.id });
  expect(socket.send.mock.calls).toEqual([
    [JSON.stringify({ type: "GET_SNAPSHOT" })],
  ]);
  expect(screen.getByRole("status").textContent).toContain(
    "Synchronizing workspace",
  );
  socket.receive({ ...snapshot, seq: 5, items: [] });
  expect(screen.queryByRole("status")).toBeNull();
  expect(
    screen.getByRole("heading", {
      name: "Nothing needs you.",
    }),
  ).toBeTruthy();
});

it("sends the browser timezone only when the workspace has none", async () => {
  const view = await openWorkspace();
  expect(TestSocket.current.send).not.toHaveBeenCalled();
  view.unmount();
  await openWorkspace(undefined, { ...snapshot, timezoneConfigured: false });
  expect(JSON.parse(TestSocket.current.send.mock.lastCall![0])).toMatchObject({
    type: "INITIALIZE_TIMEZONE",
    input: { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  });
});

it("uses fresh timestamps when a heartbeat arrives between minute ticks", async () => {
  await openWorkspace();
  vi.mocked(Date.now).mockReturnValue(Date.parse("2024-04-03T12:00:20Z"));
  TestSocket.current.receive({
    type: "ITEM_UPSERT",
    seq: 2,
    item: {
      ...goal,
      status: "active",
      agent_name: "Build agent",
      last_heartbeat_at: "2024-04-03T12:00:19Z",
    },
  });
  expect(
    screen.getByRole("button", {
      name: `Build agent working on ${goal.title}, 1 agent`,
    }),
  ).toBeTruthy();
});

it("reconnects with backoff and accepts a fresh connection sequence", async () => {
  await openWorkspace();
  vi.useFakeTimers();
  try {
    const first = TestSocket.current;
    act(() => first.close());
    expect(screen.getByRole("status").textContent).toContain("Reconnecting");
    await act(() => vi.advanceTimersByTimeAsync(1000));
    const second = TestSocket.current;
    expect(second).not.toBe(first);

    act(() => second.close());
    await act(() => vi.advanceTimersByTimeAsync(1999));
    expect(TestSocket.current).toBe(second);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(TestSocket.current).not.toBe(second);
    TestSocket.current.receive({ ...snapshot, items: [] });
    expect(
      screen.getByRole("heading", {
        name: "Nothing needs you.",
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("defaults to Radar, opens a goal, and cross-highlights and resizes its children", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  const socket = TestSocket.current;
  socket.receive({
    type: "DEPENDENCY_ADD",
    seq: 2,
    dependency: {
      item_id: tomorrow.id,
      blocked_by_id: child.id,
    },
  });
  expect(radar.queryByRole("button", { name: child.title })).toBeNull();

  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  expect(
    radar.getByRole("navigation", { name: "Goal breadcrumb" }),
  ).toBeTruthy();
  // The item card follows the radar selection.
  expect(
    within(stream.getByRole("region", selectedRegion)).getByRole("heading", {
      name: goal.title,
    }),
  ).toBeTruthy();
  // Arrows wait for a selection inside the goal.
  expect(
    screen
      .getByLabelText(`Items in ${goal.title}`)
      .querySelector(".radar-dependency"),
  ).toBeNull();

  fireEvent.click(radar.getByRole("button", { name: child.title }));
  expect(
    screen
      .getByLabelText(`Items in ${goal.title}`)
      .querySelector(
        `.radar-dependency[data-from="${child.id}"][data-to="${tomorrow.id}"]`,
      ),
  ).toBeTruthy();
  expect(
    radar
      .getByRole("button", { name: child.title })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.keyDown(
    radar.getByRole("slider", { name: `Priority for ${child.title}` }),
    { key: "End" },
  );
  expect(JSON.parse(socket.send.mock.lastCall![0])).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: child.id, priority: 10 },
  });
  fireEvent.click(radar.getByRole("button", { name: "Back to All projects" }));
  expect(radar.getByRole("button", { name: goal.title })).toBeTruthy();
});

const grandchild = {
  ...child,
  id: "grandchild",
  parent_id: child.id,
  depth: 3,
  title: "Check backoff",
  status: "queued" as const,
};
const nested = {
  ...snapshot,
  items: [...snapshot.items, grandchild],
};
const attentionField = () =>
  within(screen.getByRole("region", { name: "Attention field" }));
const itemView = () =>
  attentionField()
    .queryByRole("navigation", { name: "Goal breadcrumb" })
    ?.querySelector("[aria-current]")?.textContent ?? null;
const inGraph = () =>
  screen.queryByRole("region", {
    name: `Dependency graph for ${goal.title}`,
  }) !== null;
function openNestedView() {
  for (const { title } of [goal, child])
    fireEvent.click(attentionField().getByRole("button", { name: title }));
  expect(itemView()).toBe(child.title);
}

it("goes up one level with the back control and jumps with the breadcrumb", async () => {
  // Drop the forward entries of earlier tests.
  window.history.pushState(null, "", "/");
  await openWorkspace(undefined, nested);
  const base = window.history.length;
  openNestedView();
  expect(window.location.hash).toBe("#item-child");
  expect(window.history.length).toBe(base + 2);
  const back = attentionField().getByRole("button", {
    name: `Back to ${goal.title}`,
  });
  expect(back.textContent).toBe(`←${goal.title}`);
  fireEvent.click(back);
  expect(itemView()).toBe(goal.title);
  await waitFor(() => expect(window.location.hash).toBe("#item-goal"));
  fireEvent.click(
    attentionField().getByRole("button", { name: "Back to All projects" }),
  );
  expect(itemView()).toBeNull();
  await waitFor(() => expect(window.location.hash).toBe(""));

  // Re-entering replaces the entries left behind.
  openNestedView();
  expect(window.history.length).toBe(base + 2);
  fireEvent.click(
    attentionField().getByRole("button", { name: "All projects" }),
  );
  expect(itemView()).toBeNull();
  await waitFor(() => expect(window.location.hash).toBe(""));
});

it("lets a long ancestor title shrink in the breadcrumb", async () => {
  loadStyles("radar.css");
  const title = "A very long ancestor title ".repeat(12).trim();
  const leaf = {
    ...grandchild,
    id: "leaf",
    parent_id: grandchild.id,
    title: "Leaf",
  };
  await openWorkspace(undefined, {
    ...nested,
    items: [
      ...nested.items.map((item) =>
        item.id === goal.id ? { ...item, title } : item,
      ),
      leaf,
    ],
  });
  for (const name of [title, child.title, grandchild.title])
    fireEvent.click(attentionField().getByRole("button", { name }));
  expect(itemView()).toBe(grandchild.title);

  // jsdom has no layout: every control must be an item of the row itself and
  // clip its text, and all but "All projects" must be able to shrink.
  const nav = attentionField().getByRole("navigation", {
    name: "Goal breadcrumb",
  });
  expect(getComputedStyle(nav).flexWrap).toBe("nowrap");
  const ancestor = within(nav).getByRole("button", { name: title });
  expect(getComputedStyle(ancestor.parentElement!).display).toBe("contents");
  for (const control of [
    within(nav).getByRole("button", { name: `Back to ${child.title}` }),
    nav.querySelector("[aria-current]")!,
    ancestor,
  ]) {
    const style = getComputedStyle(control);
    expect(Number(style.flexShrink)).toBeGreaterThan(0);
    expect(style.minWidth).not.toBe("auto");
    expect(style.overflow).toBe("hidden");
    expect(style.textOverflow).toBe("ellipsis");
    expect(style.whiteSpace).toBe("nowrap");
  }

  fireEvent.click(ancestor);
  expect(itemView()).toBe(title);
});

it("zooms out of an item view one level at a time", async () => {
  await openWorkspace(undefined, nested);
  openNestedView();
  fireEvent.keyDown(window, { key: "-" });
  expect(itemView()).toBe(goal.title);
  fireEvent.click(attentionField().getByRole("button", { name: "Zoom out" }));
  expect(itemView()).toBeNull();
  await waitFor(() => expect(window.location.hash).toBe(""));
});

it("leaves the graph for the radar with a single back control", async () => {
  await openWorkspace();
  fireEvent.click(
    selectItem(goal.title).getByRole("button", {
      name: "Open dependency graph",
    }),
  );
  expect(inGraph()).toBe(true);
  expect(window.location.hash).toBe("#graph-goal");
  expect(
    screen.queryByRole("button", { name: "Close dependency graph" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Back to radar$/ }));
  expect(inGraph()).toBe(false);
  expect(itemView()).toBeNull();
  await waitFor(() => expect(window.location.hash).toBe(""));
});

it("goes up one level with Escape, except while typing or cancelling a connection", async () => {
  await openWorkspace(undefined, nested);
  openGraph();
  fireEvent.click(
    screen.getByRole("button", {
      name: `Connect ${child.title} as a blocker`,
    }),
  );
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(inGraph()).toBe(true);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(inGraph()).toBe(false);
  expect(itemView()).toBe(goal.title);
  fireEvent.click(attentionField().getByRole("button", { name: child.title }));
  expect(itemView()).toBe(child.title);

  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
  expect(itemView()).toBe(child.title);
  fireEvent.click(menuAction("Hidden items"));
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(itemView()).toBe(child.title);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(itemView()).toBe(goal.title);
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(itemView()).toBeNull();
});

it("goes up one level with the browser's back button and down with forward", async () => {
  await openWorkspace(undefined, nested);
  openGraph();
  window.history.back();
  await waitFor(() => expect(inGraph()).toBe(false));
  expect(itemView()).toBe(goal.title);
  window.history.back();
  await waitFor(() => expect(itemView()).toBeNull());
  expect(window.location.hash).toBe("");
  window.history.forward();
  await waitFor(() => expect(itemView()).toBe(goal.title));
  window.history.forward();
  await waitFor(() => expect(inGraph()).toBe(true));
  expect(
    screen.getByRole("button", { name: new RegExp(`Back to ${goal.title}$`) }),
  ).toBeTruthy();
});

const leaf = (id: string): typeof goal => ({
  ...goal,
  id,
  title: `Leaf ${id}`,
  progress: { done: 0, total: 0 },
});
const [leafA, leafB, leafC] = ["a", "b", "c"].map(leaf);
// A and C both block B, so only B's chain has all three. The goal depends on A.
const chained = {
  ...snapshot,
  items: [...snapshot.items, leafA, leafB, leafC],
  dependencies: [
    { item_id: leafB.id, blocked_by_id: leafA.id },
    { item_id: leafB.id, blocked_by_id: leafC.id },
    { item_id: goal.id, blocked_by_id: leafA.id },
  ],
};
const shortcutLenses: readonly [Lens, ...Lens[]] = [
  lensRegistry[0],
  lensRegistry.find(({ id }) => id === "dependencies")!,
];
const chainRegion = (title: string) =>
  screen.queryByRole("region", { name: `Dependency chain for ${title}` });
const graphNode = (region: HTMLElement, title: string) =>
  within(region).getByTitle(title).closest("button")!;
async function closeThenForward(between = () => {}) {
  fireEvent.click(screen.getByRole("button", { name: /Back to radar$/ }));
  await waitFor(() => expect(window.location.hash).toBe(""));
  between();
  window.history.forward();
  await waitFor(() =>
    expect(screen.getByRole("region", { name: "Dependencies" })).toBeTruthy(),
  );
}

it.each([
  ["a chain item", null],
  ["an item outside the chain", leafC],
])("restores the displayed chain with %s selected", async (_, other) => {
  await openWorkspace(undefined, chained);
  fireEvent.click(
    selectItem(leafA.title).getByRole("button", {
      name: "Open dependency graph",
    }),
  );
  fireEvent.click(graphNode(chainRegion(leafA.title)!, leafB.title));
  expect(window.location.hash).toBe("#graph-a");
  await closeThenForward(() => {
    if (other) selectItem(other.title);
  });
  const restored = chainRegion(leafA.title)!;
  expect(restored).toBeTruthy();
  expect(within(restored).queryByTitle(leafC.title)).toBeNull();
  expect(
    graphNode(restored, other ? leafA.title : leafB.title).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");
  expect(window.location.hash).toBe("#graph-a");
});

it("restores the chain of an item with children as a chain", async () => {
  await openWorkspace(undefined, chained);
  fireEvent.click(
    selectItem(leafC.title).getByRole("button", {
      name: "Open dependency graph",
    }),
  );
  selectItem(goal.title);
  expect(chainRegion(goal.title)).toBeTruthy();
  await closeThenForward();
  expect(chainRegion(goal.title)).toBeTruthy();
});

it("restores a goal without children picked from the list as a goal", async () => {
  await openWorkspace(shortcutLenses, chained);
  fireEvent.keyDown(window, { key: "2" });
  fireEvent.click(
    within(screen.getByRole("region", { name: "Dependencies" })).getByRole(
      "button",
      { name: leafA.title },
    ),
  );
  expect(screen.getByRole("button", { name: "Change goal" })).toBeTruthy();
  await closeThenForward();
  expect(screen.getByRole("button", { name: "Change goal" })).toBeTruthy();
});

it("restores the goal list after a linked item was selected", async () => {
  await openWorkspace(shortcutLenses, chained);
  fireEvent.keyDown(window, { key: "2" });
  expect(window.location.hash).toBe("#graph");
  await closeThenForward(() => {
    fireEvent.click(
      attentionField().getByRole("button", { name: leafA.title }),
    );
    expect(
      screen.getByRole("region", { name: "Selected item" }).textContent,
    ).toContain(leafA.title);
  });
  expect(screen.getByText("Pick a goal to see its dependencies.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Selected item" })).toBeNull();
  expect(window.location.hash).toBe("#graph");
});

it("opens an item view from the URL, with its levels behind it", async () => {
  window.history.replaceState(null, "", "/?from=mail#item-child");
  await openWorkspace(undefined, nested);
  expect(itemView()).toBe(child.title);
  expect(window.location.hash).toBe("#item-child");
  window.history.back();
  await waitFor(() => expect(itemView()).toBe(goal.title));
  window.history.back();
  await waitFor(() => expect(itemView()).toBeNull());
  expect(window.location.href).toMatch(/\/\?from=mail$/);
});

it("opens the graph from the URL", async () => {
  window.history.replaceState(null, "", "/#graph-goal");
  await openWorkspace();
  expect(inGraph()).toBe(true);
  window.history.back();
  await waitFor(() => expect(itemView()).toBeNull());
  expect(inGraph()).toBe(false);
});

it.each(["#item-missing", "#graph-missing", "#item-%E0"])(
  "ignores %s in the URL",
  async (hash) => {
    window.history.replaceState(null, "", `/${hash}`);
    const { length } = window.history;
    await openWorkspace();
    expect(itemView()).toBeNull();
    expect(inGraph()).toBe(false);
    expect(window.history.length).toBe(length);
  },
);

/**
 * Keeps these projects' radar slices though nothing of theirs is drawn, as
 * Show on "Name (empty)" in the Hidden items panel does, for fixtures with
 * empty projects that test something else.
 */
function keepEmptySlices(...ids: string[]) {
  localStorage.setItem("heed.shownEmptyProjects", JSON.stringify(ids));
}

let tapClock = 0;
/**
 * Two finger taps on empty radar space, which fit the cell there (a mouse
 * double-click starts an item instead).
 */
function doubleTapEmpty(
  svg: Element,
  at: { clientX: number; clientY: number },
) {
  tapClock += 10_000;
  for (const time of [tapClock, tapClock + 200]) {
    const tap = createEvent.click(svg, { ...at, detail: 1 });
    Object.defineProperty(tap, "pointerType", { value: "touch" });
    Object.defineProperty(tap, "timeStamp", { value: time });
    fireEvent(svg, tap);
  }
}

function mockRadarSize(width: number, height: number) {
  let resize: (width: number, height: number) => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (!target.classList.contains("radar-chart")) return;
        resize = (width, height) =>
          this.callback(
            [
              {
                target,
                contentRect: new DOMRect(0, 0, width, height),
              } as ResizeObserverEntry,
            ],
            this,
          );
        resize(width, height);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  return (width: number, height: number) => act(() => resize(width, height));
}

it.each([
  [1440, 800, 655, true, 2, 5],
  // A wider count, which a small phone's diamond has no room for.
  [390, 365, 320, false, 12, 15],
])(
  "shows child progress inside the bubble, or in a mono sub-line where it does not fit, at %ipx",
  async (_width, chartWidth, chartHeight, inside, done, total) => {
    mockRadarSize(chartWidth, chartHeight);
    const parent = {
      ...goal,
      priority: 10,
      tags: '["ops"]',
      progress: { done, total },
    };
    await openWorkspace(undefined, {
      ...snapshot,
      settings: { ...snapshot.settings, tag_shapes: { ops: "diamond" } },
      items: [parent, child, tomorrow],
    });
    const bubble = within(
      screen.getByRole("region", { name: "Attention field" }),
    ).getByRole("button", { name: parent.title });
    // The overview carries progress in the label, not around the bubble.
    expect(bubble.querySelector(".radar-child-count")).toBeNull();
    expect(bubble.querySelector(".radar-progress")).toBeNull();
    const label = document.querySelector(`[data-label-for="${parent.id}"]`)!;
    expect(label.getAttribute("data-kind")).toBe("today");
    const token = bubble.querySelector(".radar-bubble-token");
    if (inside) {
      // One centred token in the bubble, its border a progress ring, and the
      // label back to its title alone.
      expect(token?.textContent).toBe("2/5");
      expect(token?.getAttribute("text-anchor")).toBe("middle");
      const ring = bubble.querySelector(".radar-progress-ring")!;
      expect(ring.getAttribute("stroke-dasharray")).toBe("0.4 1");
      expect(label.querySelector(".radar-item-sub")).toBeNull();
      return;
    }
    expect(token).toBeNull();
    expect(label.querySelector(".radar-item-sub")?.textContent).toBe("12/15");
    // The sub-line sits under the title lines, which sit under the bubble.
    const titleY = Math.max(
      ...[...label.querySelectorAll(".radar-item-title tspan")].map((line) =>
        Number(line.getAttribute("y")),
      ),
    );
    const subY = Number(
      label.querySelector(".radar-item-sub")!.getAttribute("y"),
    );
    expect(subY).toBeGreaterThan(titleY);
  },
);

it.each([
  [true, 932, 410],
  [true, 932, 500],
  [false, 358, 440],
] as const)(
  "labels both sparse day and week items without a highlight (desktop: %s)",
  async (desktop, width, height) => {
    mockViewport(desktop);
    mockRadarSize(width, height);
    const item = { ...goal, progress: { done: 0, total: 0 } };
    const { container } = await openWorkspace(undefined, {
      ...snapshot,
      items: [
        { ...item, id: "item1", title: "Draft the Q1 plan" },
        {
          ...item,
          id: "item3",
          title: "Call the bank",
          scheduled_on: "2024-04-04",
        },
      ],
    });
    const titles = [
      ...container.querySelectorAll(".radar-item-label .radar-item-title"),
    ].map((label) =>
      [...label.querySelectorAll("tspan")]
        .map((line) => line.textContent)
        .join(" "),
    );
    expect(titles.sort()).toEqual(["Call the bank", "Draft the Q1 plan"]);
  },
);

it.each([
  [320, 272, 245],
  [360, 360, 560],
  [390, 390, 560],
  [768, 410, 655],
  [1440, 800, 655],
])(
  "fits the radar and its outside labels and keeps label sizes through zoom at %ipx",
  async (width, chartWidth, chartHeight) => {
    mockViewport(width >= 768);
    mockRadarSize(chartWidth, chartHeight);
    keepEmptySlices("engineering");
    const { container } = await openWorkspace(undefined, {
      ...snapshot,
      projects: [
        ...snapshot.projects,
        {
          ...snapshot.projects[0],
          id: "engineering",
          name: "Platform Engineering and Developer Productivity Infrastructure",
        },
      ],
      items: [
        { ...goal, title: "Review payment reconciliation", priority: 10 },
      ],
    });
    const svg = container.querySelector(".radar-svg")!;
    const viewBox = svg.getAttribute("viewBox")!;
    const [, , viewWidth, viewHeight] = viewBox.split(" ").map(Number);
    const scale = chartWidth / viewWidth;
    expect(viewHeight * scale).toBeCloseTo(chartHeight);
    const outer = svg.querySelector('.radar-band[data-band="backlog"]')!;
    const diameter = Number(outer.getAttribute("r")) * 2 * scale;
    const phone = width < 768;
    if (phone) {
      // A phone's globe fills the width, less a 12 px gutter at most, with
      // compact badges just outside its rim.
      expect(diameter).toBeLessThanOrEqual(chartWidth - 24 + 1e-6);
      expect(diameter).toBeGreaterThanOrEqual(0.8 * chartWidth - 1e-6);
      expect(svg.querySelector(".radar-project-leader")).toBeNull();
    } else {
      // The globe and its labels share the view, the globe at least half of it.
      expect(diameter).toBeLessThan(Math.min(chartWidth, chartHeight));
      expect(diameter).toBeGreaterThanOrEqual(
        0.55 * Math.min(chartWidth, chartHeight) - 1e-6,
      );
    }
    function expectLabels() {
      const projectLabels = svg.querySelectorAll(".radar-project-label");
      expect(projectLabels).toHaveLength(2);
      if (phone) expect(svg.querySelector(".radar-project-name")).toBeNull();
      else
        expect(
          projectLabels[1].querySelector(".radar-project-name")?.textContent,
        ).toMatch(/…$/);
      for (const label of projectLabels) {
        expect(label.closest(".radar-project-labels")?.parentElement).toBe(svg);
        expect(Number(label.getAttribute("font-size")) * scale).toBeCloseTo(
          phone ? 10.5 : 14.5,
        );
      }
      const label = svg.querySelector(`[data-label-for="${goal.id}"]`);
      // A small radar has less room in Today: the title keeps whole words.
      if (width === 320) return;
      const lines = [...label!.querySelectorAll(".radar-item-title tspan")].map(
        (line) => line.textContent,
      );
      // Even on a phone a lone item gets the whole title where it fits.
      if (phone || width === 1440)
        expect(lines.join(" ")).toBe("Review payment reconciliation");
      else
        expect(lines.join(" ")).toMatch(
          /^Review( payment( reconciliation)?)?…?$/,
        );
      const title = label!.querySelector(".radar-item-title")!;
      expect(Number(title.getAttribute("font-size"))).toBe(12);
      // The label is drawn in CSS pixels, counter-scaled from the scene.
      const counterScale = Number(
        title.parentElement!.getAttribute("transform")!.slice(6, -1),
      );
      expect(counterScale * scale).toBeCloseTo(1);
    }

    expectLabels();
    if (phone) {
      expect(screen.queryByRole("button", { name: "Zoom in" })).toBeNull();
      return;
    }
    const names = svg.querySelector(".radar-project-labels")!.innerHTML;
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expectLabels();
    expect(svg.querySelector(".radar-project-labels")!.innerHTML).toBe(names);
    fireEvent.click(screen.getByRole("button", { name: "Reset view" }));
    expect(svg.getAttribute("viewBox")).toBe(viewBox);
    expect(svg.querySelector(":scope > g")?.hasAttribute("transform")).toBe(
      false,
    );
    expectLabels();
  },
);

it("edits a radar project through its popover and restores it from the hidden list", async () => {
  const engineering = { ...project, id: "engineering", name: "Engineering" };
  keepEmptySlices(engineering.id);
  await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, engineering],
  });
  const socket = TestSocket.current;
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const label = (name = "Engineering") =>
    radar.getByRole("button", { name: `Edit ${name}` });
  const input = () =>
    radar.getByRole<HTMLInputElement>("textbox", { name: "Project name" });
  expect(radar.queryByRole("button", { name: "Edit Inbox" })).toBeNull();

  const before = socket.send.mock.calls.length;
  fireEvent.click(label());
  expect(document.activeElement).toBe(input());
  expect(input().closest("svg")).toBeNull();
  expect(input().selectionStart).toBe(0);
  expect(input().selectionEnd).toBe("Engineering".length);
  fireEvent.change(input(), { target: { value: "Cancelled" } });
  fireEvent.keyDown(input(), { key: "Escape" });
  fireEvent.keyDown(label(), { key: "Enter" });
  fireEvent.change(input(), { target: { value: "  " } });
  fireEvent.keyDown(input(), { key: "Enter" });
  fireEvent.click(label());
  fireEvent.change(input(), { target: { value: "Outside" } });
  fireEvent.pointerDown(document.body);
  expect(radar.queryByRole("textbox", { name: "Project name" })).toBeNull();
  expect(socket.send).toHaveBeenCalledTimes(before);

  let seq = 2;
  const ack = (patch: Partial<typeof engineering>) => {
    const { requestId } = socket.latestRequest();
    socket.receive({
      type: "PROJECT_UPSERT",
      seq: seq++,
      project: { ...engineering, ...patch },
    });
    socket.receive({ type: "ACK", seq: seq++, requestId });
  };
  fireEvent.click(label());
  const renamed = input();
  fireEvent.change(renamed, { target: { value: " Platform " } });
  fireEvent.keyDown(renamed, { key: "Enter" });
  fireEvent.blur(renamed);
  expect(socket.send).toHaveBeenCalledTimes(before + 1);
  expect(document.activeElement).not.toBe(renamed);
  expect(document.activeElement).toBe(label("Platform"));
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_PROJECT",
    project_id: engineering.id,
    input: { name: "Platform" },
  });
  expect(radar.queryByRole("textbox", { name: "Project name" })).toBeNull();
  ack({ name: "Platform" });

  fireEvent.click(label("Platform"));
  fireEvent.click(radar.getByRole("button", { name: "rose" }));
  expect(socket.latestRequest()).toMatchObject({ input: { color: "rose" } });
  ack({ name: "Platform", color: "rose" });
  expect(
    radar.getByRole("button", { name: "rose" }).getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(radar.getByRole("button", { name: "Auto" }));
  expect(socket.latestRequest()).toMatchObject({ input: { color: null } });
  ack({ name: "Platform", color: null });

  fireEvent.click(radar.getByRole("button", { name: "Hide from radar" }));
  expect(socket.latestRequest()).toMatchObject({ input: { hidden: 1 } });
  ack({ name: "Platform", hidden: 1 });
  expect(radar.queryByRole("button", { name: "Edit Platform" })).toBeNull();
  // The header's count line, not the zoom controls, lists what is hidden.
  expect(
    within(radar.getByRole("group", { name: "Radar zoom" })).queryByRole(
      "button",
      { name: /hidden/ },
    ),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "1 hidden" }));
  fireEvent.click(screen.getByRole("button", { name: "Show Platform" }));
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_PROJECT",
    input: { hidden: 0 },
  });
  ack({ name: "Platform", hidden: 0 });
  expect(label("Platform")).toBeDefined();
  expect(screen.queryByRole("button", { name: "1 hidden" })).toBeNull();
});

it("shows a short title on the radar and in the Stream, and the full title in the detail", async () => {
  const fullTitle = "Review the payment reconciliation report";
  const task = {
    ...tomorrow,
    parent_id: null,
    depth: 1,
    title: fullTitle,
    short_title: "Payment report",
  };
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    items: [task, goal],
  });
  const label = container.querySelector(`[data-label-for="${task.id}"]`)!;
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const bubble = radar.getByRole("button", { name: fullTitle });
  expect(label.textContent).toBe("Payment report");
  expect(label.getAttribute("style")).toBe(
    bubble.parentElement?.getAttribute("style"),
  );
  // The Stream row reads the short title, as the radar does, and keeps the
  // full one as its name and hover title.
  const row = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  ).getByRole("button", { name: fullTitle });
  expect(row.querySelector(".attention-title")?.textContent).toBe(
    "Payment report",
  );
  expect(row.title).toBe(fullTitle);
  fireEvent.click(bubble);
  expect(
    within(screen.getByRole("region", selectedRegion)).getByText(fullTitle),
  ).toBeTruthy();
  // The selected label paints above the other labels; only the priority
  // handle paints above it, so the label can never cover the handle.
  const topLabel = () =>
    [...label.parentElement!.querySelectorAll(":scope > [data-label-for]")].at(
      -1,
    );
  expect(topLabel()).toBe(label);
  expect(label.parentElement?.lastElementChild?.classList).toContain(
    "radar-resize-anchor",
  );

  const other = container.querySelector(`[data-label-for="${goal.id}"]`)!;
  fireEvent.pointerEnter(radar.getByRole("button", { name: goal.title }), {
    pointerType: "mouse",
  });
  expect(topLabel()).toBe(other);
});

it("shows the built web version as the workspace menu's last line", async () => {
  const { container } = await openWorkspace();
  const versions = container.querySelectorAll(".heed-version");
  expect(versions).toHaveLength(1);
  const version = versions[0]!;
  expect(version.textContent).toMatch(/^Heed \d+\.\d+\.\d+/);
  // Not in the page corner: at the bottom of the "heed" wordmark menu.
  expect(container.querySelector(".attention-footer .heed-version")).toBeNull();
  const menu = version.closest(".wordmark-actions")!;
  expect(menu.getAttribute("role")).toBe("menu");
  expect(menu.closest(".wordmark-menu")).toBeTruthy();
  expect(menu.lastElementChild).toBe(version);
});

function radarBubbleGeometry(bubble: Element) {
  const [x, y] = bubble
    .parentElement!.getAttribute("transform")!
    .slice("translate(".length, -1)
    .split(",")
    .map(Number);
  const radius = Number(bubble.querySelector(".radar-disc")!.getAttribute("r"));
  return { x, y, radius };
}

it("renders packed bubbles apart, clear of the ring labels, on a phone and a desktop", async () => {
  const resizeViewport = mockViewport(false);
  const resize = mockRadarSize(360, 300);
  const titles = ["Review payment retries", "Test failover alerts"];
  // Sixteen slices, all but one empty but kept, make the crowded cell thin.
  keepEmptySlices(
    ...Array.from({ length: 15 }, (_, index) => `project-${index + 1}`),
  );
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    projects: Array.from({ length: 16 }, (_, sort) => ({
      ...project,
      id: sort === 0 ? project.id : `project-${sort}`,
      name: `Project ${sort + 1}`,
      sort,
    })),
    items: titles.map((title, index) => ({
      ...goal,
      id: `item-${index}`,
      title,
      progress: { done: 0, total: 0 },
      priority: 10,
      scheduled_on: tomorrow.scheduled_on,
      layout_pos: '{"radar":{"angle":0.5,"radius":0.5}}',
    })),
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const labels = () =>
    [...container.querySelectorAll<SVGGElement>(".radar-band-label")]
      .filter((label) => label.style.display !== "none")
      .map((label) => label.textContent);
  expect(labels()).toEqual([]);
  const bands = radar.queryByRole("group", { name: "Time bands" });
  expect(
    bands && within(bands).queryByRole("button", { name: "This week" }),
  ).toBeNull();
  const [a, b] = titles.map((name) => {
    const geometry = radarBubbleGeometry(radar.getByRole("button", { name }));
    expect(geometry.radius).toBeGreaterThan(0);
    return geometry;
  });
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(
    a.radius + b.radius,
  );

  // On a desktop the empty Today is a disc thick enough for its tag (at
  // least the tag's height and 3 px either side), so TODAY shows. A thicker
  // band never goes without while a thinner one keeps its tag, so This week
  // keeps its own too, and its two bubbles on the top spoke move clear of it.
  resizeViewport(true);
  resize(800, 655);
  const [, , viewWidth] = container
    .querySelector(".radar-svg")!
    .getAttribute("viewBox")!
    .split(" ")
    .map(Number);
  const todayDisc = bandBounds("today", radarEdges(0)).outer;
  expect(todayDisc * (800 / viewWidth)).toBeGreaterThanOrEqual(
    RING_PILL_MIN_BAND,
  );
  expect(labels()).toEqual(["TODAY", "THIS WEEK", "LATER", "BACKLOG"]);
  // With every tag drawn, no Time bands control stands in for one.
  expect(radar.queryByRole("group", { name: "Time bands" })).toBeNull();
  const week = container.querySelector<SVGGElement>(
    '.radar-band-label[data-band="this-week"]',
  )!;
  const [px, py] = week
    .getAttribute("transform")!
    .slice("translate(".length, -1)
    .split(",")
    .map(Number);
  const pill = week.querySelector(".radar-band-pill")!;
  const [left, top, width, height] = ["x", "y", "width", "height"].map((name) =>
    Number(pill.getAttribute(name)),
  );
  for (const name of titles) {
    const { x, y, radius } = radarBubbleGeometry(
      radar.getByRole("button", { name }),
    );
    const dx = Math.max(px + left - x, 0, x - (px + left + width));
    const dy = Math.max(py + top - y, 0, y - (py + top + height));
    expect(Math.hypot(dx, dy)).toBeGreaterThanOrEqual(radius);
  }
});

it.each(RADAR_BANDS)(
  "focuses %s through its label with mouse and keyboard",
  async (band) => {
    // Every band holds an item: an empty one is a strip too thin for its tag.
    await openWorkspace(undefined, {
      ...snapshot,
      items: [
        goal,
        child,
        { ...tomorrow, parent_id: null, depth: 1 },
        {
          ...goal,
          id: "later-item",
          title: "Plan Q3",
          scheduled_on: "2024-05-20",
        },
        { ...goal, id: "backlog-item", title: "Tidy docs", scheduled_on: null },
      ],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const nextBand = band === "today" ? "later" : "today";
    const label = radar.getByRole("button", { name: RADAR_LABELS[band] });
    const next = radar.getByRole("button", { name: RADAR_LABELS[nextBand] });
    fireEvent.click(next);
    fireEvent.keyDown(label, { key: "Enter" });
    expect(label.getAttribute("aria-pressed")).toBe("true");
    expect(next.getAttribute("aria-pressed")).toBe("false");
    expect(
      radar
        .getByText(`${RADAR_LABELS[band]} in focus.`)
        .getAttribute("aria-live"),
    ).toBe("polite");
    fireEvent.click(next);
    expect(next.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(label, { key: " " });
    expect(label.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(radar.getByRole("button", { name: "Reset view" }));
    expect(radar.getByText("Today in focus.")).toBeTruthy();
  },
);

it.each([
  {
    band: "today",
    now: "2024-04-03T12:00:00Z",
    completedAt: "2024-04-02T23:00:00Z",
    ghostDay: "2024-04-02",
    queuedDay: "2024-04-03",
    ghostRadius: 0.78,
    queuedRadius: 0.3,
    priority: 4,
  },
  {
    band: "this-week",
    now: "2024-04-03T12:00:00Z",
    completedAt: "2024-04-02T23:00:00Z",
    ghostDay: "2024-04-03",
    queuedDay: "2024-04-04",
    ghostRadius: 0.2,
    queuedRadius: 0.8,
    priority: 1,
  },
  {
    band: "later",
    now: "2024-04-08T12:00:00Z",
    completedAt: "2024-04-07T23:00:00Z",
    ghostDay: "2024-04-09",
    queuedDay: "2024-04-16",
    ghostRadius: 0.2,
    queuedRadius: 0.8,
    priority: 1,
  },
] as const)(
  "keeps previous-day ghosts separated from scheduled items in the $band band",
  async ({
    band,
    now,
    completedAt,
    ghostDay,
    queuedDay,
    ghostRadius,
    queuedRadius,
    priority,
  }) => {
    vi.mocked(Date.now).mockReturnValue(Date.parse(now));
    mockRadarSize(1350, 1350);
    const queued = {
      ...goal,
      priority,
      scheduled_on: queuedDay,
      progress: { done: 0, total: 0 },
      layout_pos: JSON.stringify({
        radar: { angle: 0.5, radius: queuedRadius },
      }),
    };
    const ghost = {
      ...queued,
      id: "finished",
      title: "Shipped work",
      status: "done",
      completed_at: completedAt,
      completed_band: band,
      scheduled_on: ghostDay,
      layout_pos: JSON.stringify({
        radar: { angle: 0.5, radius: ghostRadius },
      }),
    } as const;
    await openWorkspace(undefined, { ...snapshot, items: [ghost, queued] });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    function expectSeparated() {
      const ghostButton = radar.getByRole("button", { name: ghost.title });
      expect(ghostButton.getAttribute("data-ghost")).toBe("true");
      const a = radarBubbleGeometry(ghostButton);
      const b = radarBubbleGeometry(
        radar.getByRole("button", { name: queued.title }),
      );
      expect(a.x).toBeCloseTo(CENTER.x);
      expect(b.x).toBeCloseTo(CENTER.x);
      expect(a.radius).toBeGreaterThan(0);
      expect(b.radius).toBeGreaterThan(0);
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(
        a.radius + b.radius,
      );
    }

    expectSeparated();
    fireEvent.click(radar.getByRole("button", { name: RADAR_LABELS[band] }));
    expectSeparated();

    vi.mocked(Date.now).mockReturnValue(
      Date.parse(completedAt) + 24 * 60 * 60 * 1000,
    );
    fireEvent(document, new Event("visibilitychange"));
    expect(radar.queryByRole("button", { name: ghost.title })).toBeNull();
  },
);

it("packs bubbles again in their band, with compact labels, as another band takes focus", async () => {
  mockRadarSize(1350, 1350);
  const titles = ["Audit retries", "Check alerts"];
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    items: titles.map((title, index) => ({
      ...goal,
      id: `week-${index}`,
      title,
      scheduled_on: tomorrow.scheduled_on,
      priority: 4,
      progress: { done: 0, total: 0 },
      layout_pos: JSON.stringify({
        radar: { angle: 0.5 + index * 0.0515, radius: 0.5 },
      }),
    })),
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const geometry = () =>
    titles.map((name) =>
      radarBubbleGeometry(radar.getByRole("button", { name })),
    );
  const [before] = geometry();
  expect(before.radius).toBeGreaterThan(0);
  const kinds = () =>
    titles.map(
      (_, index) =>
        container
          .querySelector(`[data-label-for="week-${index}"]`)
          ?.getAttribute("data-kind") ?? null,
    );
  // In the outer rings at Today's focus, so compact.
  expect(kinds()).not.toContain("today");

  // Packed again for the new focus: each bubble keeps its band and stays
  // apart, and the narrowed This week keeps compact labels beside them.
  fireEvent.click(radar.getByRole("button", { name: "Backlog" }));
  const [a, b] = geometry();
  const newBand = bandBounds("this-week", radarEdges(3));
  for (const bubble of [a, b]) {
    const distance = Math.hypot(bubble.x - CENTER.x, bubble.y - CENTER.y);
    expect(distance - bubble.radius).toBeGreaterThanOrEqual(
      newBand.inner - 1e-6,
    );
    expect(distance + bubble.radius).toBeLessThanOrEqual(newBand.outer + 1e-6);
  }
  expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(
    a.radius + b.radius,
  );
  expect(kinds()).not.toContain("today");

  // Focused, This week's own labels take the full treatment.
  fireEvent.click(radar.getByRole("button", { name: "This week" }));
  expect(kinds()).toEqual(["today", "today"]);
});

it("keeps radar positions on status updates and toggles completed ghosts", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const socket = TestSocket.current;
  const finished = {
    ...goal,
    id: "finished",
    title: "Shipped work",
    status: "done",
    completed_at: "2024-04-03T12:00:00Z",
    completed_band: "later",
  } as const;
  socket.receive({ ...snapshot, seq: 2, items: [...snapshot.items, finished] });
  const marker = () =>
    radar
      .getByRole("button", { name: goal.title })
      .parentElement?.getAttribute("transform");
  const before = marker();
  socket.receive({
    type: "ITEM_UPSERT",
    seq: 3,
    item: {
      ...goal,
      status: "active",
      last_heartbeat_at: "2024-04-03T11:58:00Z",
    },
  });
  expect(marker()).toBe(before);
  socket.receive({
    type: "ITEM_UPSERT",
    seq: 4,
    item: {
      ...goal,
      status: "blocked",
    },
  });
  expect(marker()).toBe(before);
  const ghost = radar.getByRole("button", { name: finished.title });
  expect(ghost.getAttribute("data-ghost")).toBe("true");
  fireEvent.click(menuAction("Show finished items"));
  expect(radar.queryByRole("button", { name: finished.title })).toBeNull();

  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  expect(radar.getByRole("button", { name: child.title })).toBeTruthy();
});

it("hides completed items from the radar by default and remembers showing them", async () => {
  localStorage.removeItem("heed.showGhosts");
  const finished = {
    ...goal,
    id: "finished",
    title: "Shipped work",
    status: "done",
    completed_at: "2024-04-03T11:00:00Z",
    completed_band: "today",
  } as const;
  await openWorkspace(undefined, {
    ...snapshot,
    items: [...snapshot.items, finished],
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  expect(radar.queryByRole("button", { name: finished.title })).toBeNull();
  fireEvent.click(menuAction("Show finished items"));
  expect(radar.getByRole("button", { name: finished.title })).toBeTruthy();
  expect(localStorage.getItem("heed.showGhosts")).toBe("true");
});

const completedGoal = {
  ...goal,
  status: "done",
  completed_at: "2024-04-03T11:00:00Z",
} as const;

function startRadarRingDrop(
  bubble: HTMLElement,
  overview: boolean,
  band: Cell["band"] = "backlog",
  at?: { x: number; y: number },
) {
  const scene = bubble.closest(".radar-node")!.parentElement!;
  Object.defineProperty(scene, "getScreenCTM", {
    configurable: true,
    value: () => null,
  });
  const [clientX, clientY] = bubble
    .parentElement!.getAttribute("transform")!
    .slice("translate(".length, -1)
    .split(",")
    .map(Number);
  const target =
    at ??
    (overview
      ? cellPoint({ band, sector: 0, sectors: 1 }, { angle: 0.5, radius: 0.5 })
      : { x: 175 + RADAR_BANDS.indexOf(band) * 150, y: GOAL_CHIP_Y });
  const pointer = { pointerId: 1, isPrimary: true, button: 0 };
  const destination = { ...pointer, clientX: target.x, clientY: target.y };
  fireEvent.pointerDown(bubble, { ...pointer, clientX, clientY });
  fireEvent.pointerMove(bubble, destination);
  return () => fireEvent.pointerUp(bubble, destination);
}

it.each([
  ["This week", 1],
  ["Later", 2],
] as const)(
  "reschedules a drop into This week while %s is focused",
  async (label, focus) => {
    const task = { ...goal, scheduled_on: null };
    await openWorkspace(undefined, {
      ...snapshot,
      items: [task],
      settings: { ...snapshot.settings, timezone: "America/Los_Angeles" },
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    fireEvent.click(radar.getByRole("button", { name: label }));
    const point = cellPoint(
      { band: "this-week", sector: 0, sectors: 1 },
      { angle: 0.5, radius: 0.5 },
      focus,
    );
    startRadarRingDrop(
      radar.getByRole("button", { name: task.title }),
      true,
      "this-week",
      point,
    )();
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: {
        item_id: task.id,
        scheduled_on: "2024-04-04",
        layout_pos: {
          radar: { angle: expect.closeTo(0.5), radius: expect.closeTo(0.5) },
        },
      },
    });
  },
);

it.each(["goal", "overview", "new ancestor schedule", "no ancestor schedule"])(
  "checks inheritance before applying a Radar Backlog drop (%s)",
  async (scenario) => {
    const overview = scenario === "overview";
    const initiallyUnscheduled = scenario.includes("ancestor schedule");
    const parent = overview
      ? completedGoal
      : {
          ...goal,
          scheduled_on: initiallyUnscheduled ? null : goal.scheduled_on,
        };
    const task = {
      ...child,
      scheduled_on: initiallyUnscheduled ? goal.scheduled_on : null,
    };
    await openWorkspace(undefined, { ...snapshot, items: [parent, task] });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    if (overview) fireEvent.click(menuAction("Show finished items"));
    else fireEvent.click(radar.getByRole("button", { name: parent.title }));

    const release = startRadarRingDrop(
      radar.getByRole("button", { name: task.title }),
      overview,
    );
    const socket = TestSocket.current;
    expect(socket.send).not.toHaveBeenCalled();
    if (scenario === "new ancestor schedule")
      socket.receive({ type: "ITEM_UPSERT", seq: 2, item: goal });
    release();

    const rejection = /it would inherit a schedule from an ancestor/;
    if (scenario === "no ancestor schedule") {
      expect(JSON.parse(socket.send.mock.lastCall![0])).toMatchObject({
        type: "UPDATE_ITEM",
        input: { item_id: task.id, scheduled_on: null },
      });
      expect(radar.queryByText(rejection)).toBeNull();
    } else {
      expect(socket.send).not.toHaveBeenCalled();
      expect(toastRegion().getByText(rejection)).toBeTruthy();
    }
  },
);

it.each(["overview", "goal"])(
  "checks the resulting Radar Backlog band in the %s view",
  async (view) => {
    const overview = view === "overview";
    const parent = { ...goal, scheduled_on: null };
    const timed = {
      time_type: "fixed",
      time_at: "2024-04-10T12:00:00Z",
    } as const;
    const task = {
      ...child,
      scheduled_on: goal.scheduled_on,
      ...(overview ? { parent_id: null, depth: 1 } : {}),
    };
    const timedTask = { ...task, ...timed, id: "timed", title: "Vendor call" };
    const activeTask = {
      ...task,
      status: "active",
      id: "active",
      title: "Live rollout",
    } as const;
    const tasks = [task, timedTask, activeTask];
    await openWorkspace(undefined, {
      ...snapshot,
      items: overview ? tasks : [parent, ...tasks],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    if (!overview)
      fireEvent.click(radar.getByRole("button", { name: parent.title }));
    const socket = TestSocket.current;
    const startDrop = (title: string) =>
      startRadarRingDrop(radar.getByRole("button", { name: title }), overview);

    startDrop(timedTask.title)();
    expect(
      toastRegion().getByText(
        `${timedTask.title} can’t move to Backlog because it still has a time set.`,
      ),
    ).toBeTruthy();
    startDrop(activeTask.title)();
    expect(
      toastRegion().getByText(
        `${activeTask.title} can’t move to Backlog because it is active.`,
      ),
    ).toBeTruthy();

    const release = startDrop(task.title);
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...task, ...timed },
    });
    release();
    expect(
      toastRegion().getByText(
        `${task.title} can’t move to Backlog because it still has a time set.`,
      ),
    ).toBeTruthy();
    expect(socket.send).not.toHaveBeenCalled();

    socket.receive({ type: "ITEM_UPSERT", seq: 3, item: task });
    startDrop(task.title)();
    expect(JSON.parse(socket.send.mock.lastCall![0])).toMatchObject({
      type: "UPDATE_ITEM",
      input: {
        item_id: task.id,
        scheduled_on: null,
        ...(overview
          ? {
              layout_pos: {
                radar: { angle: 0.5, radius: expect.closeTo(0.5) },
              },
            }
          : {}),
      },
    });
    expect(radar.queryByText(/can’t move to Backlog/)).toBeNull();
  },
);

it.each(["overview", "goal"])(
  "checks future Radar destinations in the %s view using the state at release",
  async (view) => {
    const overview = view === "overview";
    const task = {
      ...child,
      scheduled_on: goal.scheduled_on,
      ...(overview ? { parent_id: null, depth: 1 } : {}),
    };
    const overdue = {
      ...task,
      id: "overdue",
      title: "Vendor call",
      time_type: "fixed",
      time_at: "2024-04-02T12:00:00Z",
    } as const;
    await openWorkspace(undefined, {
      ...snapshot,
      items: overview ? [task, overdue] : [goal, task, overdue],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    if (!overview)
      fireEvent.click(radar.getByRole("button", { name: goal.title }));
    const socket = TestSocket.current;
    const startDrop = (title: string, target: Cell["band"]) =>
      startRadarRingDrop(
        radar.getByRole("button", { name: title }),
        overview,
        target,
      );

    startDrop(overdue.title, "this-week")();
    expect(
      toastRegion().getByText(
        `${overdue.title} can’t move to This week because its time keeps it in Today.`,
      ),
    ).toBeTruthy();

    const release = startDrop(task.title, "later");
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...task, status: "active" },
    });
    release();
    expect(
      toastRegion().getByText(
        `${task.title} can’t move to Later because it is active.`,
      ),
    ).toBeTruthy();
    expect(socket.send).not.toHaveBeenCalled();

    socket.receive({ type: "ITEM_UPSERT", seq: 3, item: task });
    for (const [target, date] of [
      ["this-week", "2024-04-04"],
      ["later", "2024-04-08"],
      ["today", "2024-04-03"],
    ] as const) {
      socket.send.mockClear();
      startDrop(task.title, target)();
      expect(socket.send).toHaveBeenCalledTimes(1);
      expect(JSON.parse(socket.send.mock.lastCall![0])).toMatchObject({
        type: "UPDATE_ITEM",
        input: { item_id: task.id, scheduled_on: date },
      });
      expect(radar.queryByText(/can’t move to/)).toBeNull();
    }
  },
);

it("checks a Radar drop after a time becomes due between clock ticks", async () => {
  const clock = vi.mocked(Date.now);
  clock.mockReturnValue(Date.parse("2024-04-03T23:59:55Z"));
  const task = {
    ...goal,
    scheduled_on: null,
    time_type: "fixed",
    time_at: "2024-04-04T00:00:07Z",
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [task] });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const release = startRadarRingDrop(
    radar.getByRole("button", { name: task.title }),
    true,
    "later",
  );
  clock.mockReturnValue(Date.parse("2024-04-04T00:00:08Z"));
  release();
  expect(
    toastRegion().getByText(
      `${task.title} can’t move to Later because its time keeps it in Today.`,
    ),
  ).toBeTruthy();
  expect(TestSocket.current.send).not.toHaveBeenCalled();
});

/** Starts moving a radar bubble; jsdom has no elementsFromPoint, so it is stubbed. */
function startRadarFinishDrag(bubble: HTMLElement) {
  let under: Element[] = [];
  Object.defineProperty(document, "elementsFromPoint", {
    configurable: true,
    value: () => under,
  });
  onTestFinished(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
  });
  const scene = bubble.closest(".radar-node")!.parentElement!;
  Object.defineProperty(scene, "getScreenCTM", {
    configurable: true,
    value: () => null,
  });
  const [x, y] = bubble
    .parentElement!.getAttribute("transform")!
    .slice("translate(".length, -1)
    .split(",")
    .map(Number);
  const capture = vi.fn();
  Object.defineProperty(bubble.closest("svg")!, "setPointerCapture", {
    configurable: true,
    value: capture,
  });
  const pointer = { pointerId: 1, isPrimary: true, button: 0 };
  fireEvent.pointerDown(bubble, { ...pointer, clientX: x, clientY: y });
  const at = (point: { x: number; y: number }, elements: Element[] = []) => {
    under = elements;
    return { ...pointer, clientX: point.x, clientY: point.y };
  };
  return {
    capture,
    move: (point: { x: number; y: number }, elements?: Element[]) =>
      fireEvent.pointerMove(bubble, at(point, elements)),
    release: (point: { x: number; y: number }, elements?: Element[]) =>
      fireEvent.pointerUp(bubble, at(point, elements)),
  };
}

const finishTarget = (status: "done" | "cancelled") =>
  document.querySelector<HTMLElement>(`[data-drop-finish="${status}"]`);

it.each([
  [390, 320],
  [800, 655],
])(
  "keeps the item card in the column during a drag and after a cancel at %ipx",
  async (width, height) => {
    mockRadarSize(width, height);
    await openWorkspace();
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    fireEvent.click(radar.getByRole("button", { name: goal.title }));
    const bubble = radar.getByRole("button", { name: tomorrow.title });
    fireEvent.click(bubble);
    const card = screen.getByRole("region", selectedRegion);
    const drag = startRadarFinishDrag(bubble);
    const point = { x: CENTER.x, y: CENTER.y + 120 };
    drag.move(point);
    // The card sits in the column beside the radar, clear of the targets.
    expect(screen.getByRole("region", selectedRegion)).toBe(card);
    for (const status of ["done", "cancelled"] as const) {
      const target = finishTarget(status)!;
      // In the toolbar below the drawing, never over a ring.
      expect(target.closest(".radar-chart")).toBeNull();
      expect(target.closest(".radar-footer")).toBeTruthy();
      drag.move(point, [target]);
      expect(target.dataset.target).toBe("true");
    }
    fireEvent.pointerCancel(bubble, { pointerId: 1 });
    expect(screen.getByRole("region", selectedRegion)).toBe(card);
  },
);

it("shows the finish targets only while a bubble is moved", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  expect(finishTarget("done")).toBeNull();
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  // A selected item finishes from its card's footer, not from the radar.
  expect(screen.getByRole("region", selectedRegion)).toBeTruthy();
  expect(finishTarget("done")).toBeNull();
  expect(finishTarget("cancelled")).toBeNull();
  expect(
    screen.queryByRole("button", { name: `Mark ${goal.title} done` }),
  ).toBeNull();

  // Dragging a bubble shows them as drop zones for that bubble.
  const bubble = radar.getByRole("button", { name: tomorrow.title });
  const drag = startRadarFinishDrag(bubble);
  // Clear of its own origin outline, so the release is a real move.
  const inside = { x: CENTER.x + 40, y: CENTER.y + 120 };
  drag.move(inside);
  expect(finishTarget("done")!.textContent).toBe("✓Done");
  expect(finishTarget("cancelled")!.textContent).toBe("⊘Won't do");
  expect(finishTarget("done")!.dataset.target).toBe("false");
  expect(finishTarget("cancelled")!.getAttribute("aria-label")).toBe(
    `Mark ${tomorrow.title} won't do`,
  );
  expect(
    finishTarget("done")!.closest<HTMLElement>(".radar-finish")!.dataset.goal,
  ).toBe("true");
  // They stand in for the toolbar below the drawing, so they never cover a
  // ring; the toolbar keeps its place and only hides its controls.
  expect(finishTarget("done")!.closest(".radar-chart")).toBeNull();
  const footer = finishTarget("done")!.closest<HTMLElement>(".radar-footer")!;
  expect(footer.dataset.finishing).toBe("true");
  expect(footer.querySelector(".radar-zoom-controls")).toBeTruthy();
  // The canvas holds capture, so re-ordering the dragged bubble on top
  // (which releases the bubble's own capture) does not end the drag.
  expect(drag.capture).toHaveBeenCalledWith(1);
  fireEvent.lostPointerCapture(bubble, { pointerId: 1 });
  expect(finishTarget("done")).toBeTruthy();
  drag.release(inside);
  expect(screen.getByRole("region", selectedRegion)).toBeTruthy();
  // Gone again once nothing is dragged.
  expect(finishTarget("done")).toBeNull();
  expect(finishTarget("cancelled")).toBeNull();
  expect(TestSocket.current.latestRequest().type).toBe("UPDATE_ITEM");

  // Resizing for priority never offers them.
  fireEvent.click(bubble);
  const handle = radar.getByRole("slider", {
    name: `Priority for ${tomorrow.title}`,
  });
  const pointer = { pointerId: 2, isPrimary: true, button: 0 };
  fireEvent.pointerDown(handle, { ...pointer, clientX: 0, clientY: 0 });
  fireEvent.pointerMove(handle, { ...pointer, clientX: 40, clientY: 0 });
  expect(finishTarget("done")).toBeNull();
  fireEvent.pointerUp(handle, { ...pointer, clientX: 40, clientY: 0 });
});

it.each([
  ["done", "Marked Payment reliability done. 2 sub-items are still open."],
  [
    "cancelled",
    "Marked Payment reliability won't do. 2 sub-items are still open.",
  ],
] as const)(
  "finishes a radar bubble dropped on the %s target and can undo it",
  async (status, message) => {
    await openWorkspace();
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const socket = TestSocket.current;
    const bubble = radar.getByRole("button", { name: goal.title });
    const drag = startRadarFinishDrag(bubble);
    // A ring point: without the target this drop would reschedule.
    const point = cellPoint(
      { band: "backlog", sector: 0, sectors: 1 },
      { angle: 0.5, radius: 0.5 },
    );
    drag.move(point);
    const target = finishTarget(status)!;
    drag.move(point, [target.firstElementChild!, target]);
    expect(target.dataset.target).toBe("true");
    expect(bubble.dataset.ghost).toBe("true");
    expect(bubble.dataset.finishing).toBe(status);
    // A copy above the targets keeps the finishing look visible.
    expect(
      document
        .querySelector(".radar-drag-layer [data-radar-bubble]")
        ?.getAttribute("data-finishing"),
    ).toBe(status);
    expect(document.querySelector(".radar-drop-cell")).toBeNull();
    drag.release(point, [target]);

    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(socket.latestRequest()).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: goal.id, status },
    });
    expect(finishTarget(status)).toBeNull();
    expect(toastRegion().getByText(message)).toBeTruthy();

    fireEvent.click(toastRegion().getByRole("button", { name: "Undo" }));
    expect(socket.send).toHaveBeenCalledTimes(2);
    expect(socket.latestRequest()).toMatchObject({
      type: "UNDO_FINISH",
      input: { item_id: goal.id },
    });
    expect(toastRegion().queryByText(message)).toBeNull();
  },
);

it("keeps questions in the column, clear of the finish targets, while a bubble is moved", async () => {
  const question = {
    ...tomorrow,
    id: "question",
    title: "Client call",
    status: "blocked",
    handoff: 1,
    handoff_note: "Should we call the client today?",
    handoff_options: '["Yes","No"]',
    agent_name: "claude-code",
  } as const;
  await openWorkspace(undefined, {
    ...snapshot,
    items: [...snapshot.items, question],
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const needs = () => within(screen.getByRole("region", { name: "Needs you" }));
  const socket = TestSocket.current;
  // No question cards on the field: the Needs you list carries the options.
  expect(document.querySelector(".field-questions")).toBeNull();
  expect(needs().getByRole("button", { name: "Yes" })).toBeTruthy();

  const drag = startRadarFinishDrag(
    radar.getByRole("button", { name: goal.title }),
  );
  const point = cellPoint(
    { band: "backlog", sector: 0, sectors: 1 },
    { angle: 0.5, radius: 0.5 },
  );
  drag.move(point);
  expect(needs().getByRole("button", { name: "Yes" })).toBeTruthy();
  const target = finishTarget("cancelled")!;
  drag.move(point, [target]);
  expect(target.dataset.target).toBe("true");
  drag.release(point, [target]);

  expect(socket.latestRequest()).toMatchObject({
    type: "SET_STATUS",
    input: { item_id: goal.id, status: "cancelled" },
  });
  expect(needs().getByRole("button", { name: "Yes" })).toBeTruthy();
});

it("keeps today's radar drop when the bubble is released off the finish targets", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const socket = TestSocket.current;
  const drag = startRadarFinishDrag(
    radar.getByRole("button", { name: goal.title }),
  );
  const point = cellPoint(
    { band: "backlog", sector: 0, sectors: 1 },
    { angle: 0.5, radius: 0.5 },
  );
  drag.move(point);
  drag.move(point, [finishTarget("done")!]);
  // Leaving the target restores the ordinary drop.
  drag.move(point, []);
  expect(finishTarget("done")!.dataset.target).toBe("false");
  expect(document.querySelector(".radar-drop-cell")).toBeTruthy();
  drag.release(point, []);
  expect(socket.send).toHaveBeenCalledTimes(1);
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id, scheduled_on: null },
  });
  expect(screen.queryByText(/Moved .* to Backlog/)).toBeNull();
  const request = socket.latestRequest();
  if (request.type !== "UPDATE_ITEM")
    throw new Error("Expected an item update");
  socket.receive({
    type: "ITEM_UPSERT",
    seq: 2,
    item: {
      ...goal,
      scheduled_on: null,
      layout_pos: JSON.stringify(request.input.layout_pos),
    },
  });
  socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
  const confirmation = within(
    await screen.findByRole("region", { name: "View" }),
  );
  expect(confirmation.getByText(/Moved .* to Backlog/)).toBeTruthy();
  fireEvent.click(confirmation.getByRole("button", { name: "Undo" }));
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: {
      item_id: goal.id,
      scheduled_on: goal.scheduled_on,
      layout_pos: {},
    },
  });
});

it.each(["today", "this-week"] as const)(
  "announces and undoes a radar project change into %s",
  async (band) => {
    const target = { ...project, id: "heed", name: "Heed", sort: 1 };
    const source = {
      ...goal,
      title: "Russian proofreading",
      priority: 1,
      scheduled_on: "2024-04-02",
      kept_on: "2024-04-03",
      layout_pos: JSON.stringify({ radar: { angle: 0.3, radius: 0.6 } }),
    };
    await openWorkspace(undefined, {
      ...snapshot,
      projects: [project, target],
      items: [
        source,
        { ...goal, id: "other", project_id: target.id, scheduled_on: null },
      ],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const socket = TestSocket.current;
    const bubble = radar.getByRole("button", { name: source.title });
    const drag = startRadarFinishDrag(bubble);
    const point = cellPoint(
      { band, sector: 1, sectors: 2 },
      { angle: 0.5, radius: 0.5 },
    );
    drag.move(point);
    const pill = document.querySelector<HTMLElement>(".radar-drop-label")!;
    const label =
      band === "today" ? "Heed · Today" : "Heed · This week · Thu 4 – Sun 7";
    expect(pill?.textContent).toBe(label);
    expect(pill.dataset.kind).toBe("ring");
    expect(screen.getByText(`Drop in ${label}`)).toBeTruthy();
    expect(
      document.querySelector(".radar-drop-ring")?.hasAttribute("data-neutral"),
    ).toBe(false);
    expect(socket.send).not.toHaveBeenCalled();
    drag.release(point);
    expect(socket.send).toHaveBeenCalledTimes(1);
    const request = socket.latestRequest();
    if (request.type !== "UPDATE_ITEM") throw new Error("Expected item update");
    expect(request.input.project).toBe(target.id);
    expect(request.input.scheduled_on).toBe(
      band === "today" ? undefined : "2024-04-04",
    );
    expect(screen.queryByText(/Moved .* to Heed/)).toBeNull();
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: {
        ...source,
        project_id: target.id,
        layout_pos: JSON.stringify(request.input.layout_pos),
        ...(band === "this-week" && {
          scheduled_on: "2024-04-04",
          kept_on: null,
        }),
      },
    });
    socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
    const destination = band === "today" ? "Heed" : "Heed · This week (Thu)";
    expect(
      await screen.findByText(
        `Moved “Russian proofreading” to ${destination}.`,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    const undo = socket.latestRequest();
    if (undo.type !== "UPDATE_ITEM") throw new Error("Expected item update");
    expect(undo.input).toEqual({
      item_id: source.id,
      project: project.id,
      layout_pos: JSON.parse(source.layout_pos),
      ...(band === "this-week" && {
        scheduled_on: source.scheduled_on,
        kept_on: source.kept_on,
      }),
    });
  },
);

it.each(["rejected", "rescheduled", "repositioned", "reset", "disconnected"])(
  "does not undo a %s ring move",
  async (scenario) => {
    await openWorkspace();
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const socket = TestSocket.current;
    const drag = startRadarFinishDrag(
      radar.getByRole("button", { name: goal.title }),
    );
    const point = cellPoint(
      { band: "backlog", sector: 0, sectors: 1 },
      { angle: 0.5, radius: 0.5 },
    );
    drag.move(point);
    if (scenario === "disconnected") socket.readyState = 3;
    drag.release(point, []);
    if (scenario === "disconnected") {
      expect(await screen.findByText(/Changes can be saved when/)).toBeTruthy();
      expect(screen.queryByText(/Moved .* to Backlog/)).toBeNull();
      expect(socket.send).not.toHaveBeenCalled();
      return;
    }
    const request = socket.latestRequest();
    if (request.type !== "UPDATE_ITEM")
      throw new Error("Expected an item update");
    if (scenario === "rejected") {
      socket.receive({
        type: "ERROR",
        seq: 2,
        requestId: request.requestId,
        error: { code: "invalid_input", message: "Move rejected" },
      });
      expect(await screen.findByText("Move rejected")).toBeTruthy();
      expect(screen.queryByText(/Moved .* to Backlog/)).toBeNull();
    } else {
      const moved = {
        ...goal,
        scheduled_on: null,
        layout_pos: JSON.stringify(request.input.layout_pos),
      };
      socket.receive({ type: "ITEM_UPSERT", seq: 2, item: moved });
      socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
      const undo = await screen.findByRole("button", { name: "Undo" });
      if (scenario === "reset") {
        act(() => socket.close(WORKSPACE_RESET_CLOSE_CODE));
        expect(screen.queryByText(/Moved .* to Backlog/)).toBeNull();
        expect(socket.send).toHaveBeenCalledTimes(1);
        return;
      }
      socket.receive({
        type: "ITEM_UPSERT",
        seq: 4,
        item:
          scenario === "rescheduled"
            ? { ...moved, scheduled_on: "2024-04-04" }
            : { ...moved, layout_pos: '{"radar":{"angle":0.1,"radius":0.1}}' },
      });
      fireEvent.click(undo);
      expect(screen.getByText(/The item changed/)).toBeTruthy();
    }
    expect(socket.send).toHaveBeenCalledTimes(1);
  },
);

it("always reads a drop over the rings as a ring move, never a finish", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const socket = TestSocket.current;
  const chart = document.querySelector<HTMLElement>(".radar-chart")!;
  Object.defineProperty(chart, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(-2000, -2000, 4000, 4000),
  });
  const drag = startRadarFinishDrag(
    radar.getByRole("button", { name: goal.title }),
  );
  const point = cellPoint(
    { band: "backlog", sector: 0, sectors: 1 },
    { angle: 0.5, radius: 0.5 },
  );
  drag.move(point);
  // Even if a target were reported under a pointer that is over the drawing,
  // the ring wins.
  const target = finishTarget("cancelled")!;
  drag.move(point, [target]);
  expect(target.dataset.target).toBe("false");
  drag.release(point, [target]);
  expect(socket.send).toHaveBeenCalledTimes(1);
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id, scheduled_on: null },
  });
});

const walkthrough = {
  ...live043Snapshot,
  items: live043Snapshot.items
    .filter((item) => item.id !== "handoff-goforex")
    .map((item) =>
      item.id === "russian"
        ? { ...item, scheduled_on: "2024-04-04" }
        : item.id === "live-backlog-0"
          ? { ...item, title: "add mcp server" }
          : item,
    ),
};

it("keeps the drag targets clear and restores nearby titles on cancel", async () => {
  mockViewport(true, true);
  mockRadarSize(1320, 780);
  const { container } = await openWorkspace(undefined, walkthrough);
  const labels = () =>
    [...container.querySelectorAll("[data-label-for]")].map((e) =>
      e.getAttribute("data-label-for"),
    );
  const before = labels();
  const bubble = container.querySelector<HTMLElement>(
    '[data-radar-bubble="twitter"]',
  )!;
  const drag = startRadarFinishDrag(bubble);
  drag.move({ x: 500, y: 500 });
  expect(container.querySelectorAll(".radar-drag-ring-label")).toHaveLength(4);
  expect(
    before.some(
      (id) => id?.startsWith("live-backlog") && !labels().includes(id),
    ),
  ).toBe(true);
  expect(labels()).toContain("analytics");
  fireEvent.keyDown(window, { key: "Escape" });
  expect(labels().sort()).toEqual(before.sort());
});

it("retains short Today labels in a seven-item phone radar", async () => {
  mockViewport(false, true);
  mockRadarSize(356, 480);
  const { container } = await openWorkspace(undefined, walkthrough);
  fireEvent.click(screen.getByRole("button", { name: "Radar" }));
  const labels = container.querySelectorAll(
    '[data-label-for][data-band="today"]',
  );
  expect(labels.length).toBeGreaterThanOrEqual(4);
  for (const label of labels) {
    expect(label.textContent).not.toMatch(/^(TI$|.{0,3}…)/);
  }
});

it("names and highlights the ring a radar move would land in, without writing", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const socket = TestSocket.current;
  const bubble = radar.getByRole("button", { name: goal.title });
  const origin = bubblePoint(bubble);
  const chart = document.querySelector<HTMLElement>(".radar-chart")!;
  const pill = () => document.querySelector<HTMLElement>(".radar-drop-label");
  const ring = () => document.querySelector<SVGElement>(".radar-drop-ring");
  const live = () =>
    [...document.querySelectorAll(".sr-only[aria-live]")].map(
      ({ textContent }) => textContent,
    );
  const tags = () =>
    [...document.querySelectorAll<SVGGElement>(".radar-drag-ring-label")].map(
      (tag) => ({
        text: tag.textContent,
        target: tag.dataset.target !== undefined,
      }),
    );
  // At rest nothing names a drop.
  expect(pill()).toBeNull();
  expect(chart.dataset.ringDrag).toBeUndefined();

  const drag = startRadarFinishDrag(bubble);
  const point = cellPoint(
    { band: "backlog", sector: 0, sectors: 1 },
    { angle: 0.5, radius: 0.5 },
  );
  drag.move(point);
  expect(pill()?.textContent).toBe("Backlog");
  expect(pill()?.dataset.kind).toBe("ring");
  expect(live()).toContain("Drop in Backlog");
  // The whole ring is tinted, and the cell in the item's sector more strongly.
  expect(ring()?.dataset.band).toBe("backlog");
  expect(ring()?.dataset.neutral).toBeUndefined();
  expect(document.querySelector(".radar-drop-cell")).toBeTruthy();
  // All four ring tags show, Backlog's emphasised; the resting tags step aside.
  expect(chart.dataset.ringDrag).toBe("true");
  expect(tags()).toEqual([
    { text: "TODAY", target: false },
    { text: "THIS WEEK", target: false },
    { text: "LATER", target: false },
    { text: "BACKLOG", target: true },
  ]);

  // Back in its own ring: no change, and a neutral highlight.
  drag.move(origin);
  expect(pill()?.textContent).toBe("Today (no change)");
  expect(pill()?.dataset.kind).toBe("unchanged");
  expect(ring()?.dataset.band).toBe("today");
  expect(ring()?.dataset.neutral).toBe("true");
  expect(live()).toContain("Drop in Today (no change)");

  // Over a finish target the pill names it.
  drag.move(point, [finishTarget("done")!]);
  expect(pill()?.textContent).toBe("Done");
  expect(live()).toContain("Drop on Done");
  expect(ring()).toBeNull();

  // Feedback only: nothing was written until the drop, which writes once.
  expect(socket.send).not.toHaveBeenCalled();
  drag.move(point, []);
  drag.release(point, []);
  expect(socket.send).toHaveBeenCalledTimes(1);
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id, scheduled_on: null },
  });
  expect(pill()).toBeNull();
  expect(document.querySelector(".radar-drag-ring-labels")).toBeNull();
});

const bubblePoint = (bubble: HTMLElement) => {
  const [x, y] = bubble
    .parentElement!.getAttribute("transform")!
    .slice("translate(".length, -1)
    .split(",")
    .map(Number);
  return { x, y };
};

it("keeps every radar bubble in place while a reply shrinks the chart and after it closes", async () => {
  const resize = mockRadarSize(800, 655);
  await openWorkspace(undefined, live041Snapshot);
  const places = () =>
    Object.fromEntries(
      [...document.querySelectorAll<HTMLElement>("[data-radar-bubble]")].map(
        (bubble) => [bubble.dataset.radarBubble, bubblePoint(bubble)],
      ),
    );
  // Every label as drawn, in scene units.
  const labels = () =>
    [...document.querySelectorAll("[data-label-for]")].map(
      (label) => label.outerHTML,
    );
  const before = places();
  const labelled = labels();
  expect(Object.keys(before).length).toBeGreaterThan(10);
  // A reply opening under the radar takes some of its height: the whole
  // drawing scales, labels included, and no bubble is packed again elsewhere.
  resize(800, 480);
  expect(places()).toEqual(before);
  expect(labels()).toEqual(labelled);
  resize(800, 655);
  expect(places()).toEqual(before);
  expect(labels()).toEqual(labelled);
});

it("cancels a radar move with Escape and ignores the release that follows", async () => {
  const question = {
    ...tomorrow,
    id: "question",
    title: "Client call",
    status: "blocked",
    handoff: 1,
    handoff_note: "Should we call the client today?",
    handoff_options: '["Yes","No"]',
    agent_name: "claude-code",
  } as const;
  await openWorkspace(undefined, {
    ...snapshot,
    items: [...snapshot.items, question],
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const socket = TestSocket.current;
  const bubble = radar.getByRole("button", { name: goal.title });
  const origin = bubble.parentElement!.getAttribute("transform");
  const drag = startRadarFinishDrag(bubble);
  const point = cellPoint(
    { band: "backlog", sector: 0, sectors: 1 },
    { angle: 0.5, radius: 0.5 },
  );
  drag.move(point);
  const target = finishTarget("done")!;
  drag.move(point, [target]);
  expect(target.dataset.target).toBe("true");
  expect(bubble.parentElement!.getAttribute("transform")).not.toBe(origin);
  expect(document.querySelector(".radar-drag-hint")?.textContent).toBe(
    "Esc to cancel",
  );

  const escape = createEvent.keyDown(bubble, { key: "Escape" });
  fireEvent(bubble, escape);
  expect(escape.defaultPrevented).toBe(true);
  // Everything is back as if the drag never happened.
  expect(finishTarget("done")).toBeNull();
  expect(bubble.parentElement!.getAttribute("transform")).toBe(origin);
  expect(bubble.dataset.finishing).toBeUndefined();
  expect(document.querySelector(".radar-drop-cell")).toBeNull();
  expect(document.querySelector(".radar-origin")).toBeNull();
  expect(document.querySelector(".radar-drag-hint")).toBeNull();
  expect(toastRegion().getByText("Move cancelled.")).toBeTruthy();

  // The release neither drops nor counts as a click.
  drag.release(point, [target]);
  fireEvent.click(bubble, { detail: 1 });
  expect(socket.send).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", selectedRegion)).toBeNull();
  expect(finishTarget("done")).toBeNull();
});

it("cancels nesting with Escape", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  const drag = startRadarFinishDrag(
    radar.getByRole("button", { name: child.title }),
  );
  const other = bubblePoint(
    radar.getByRole("button", { name: tomorrow.title }),
  );
  drag.move({ x: other.x + 30, y: other.y });
  drag.move(other);
  expect(document.querySelector(".radar-nest-target")).toBeTruthy();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(document.querySelector(".radar-nest-target")).toBeNull();
  drag.release(other);
  expect(TestSocket.current.send).not.toHaveBeenCalled();
});

it("writes nothing when a moved bubble is dropped back on its origin", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const bubble = radar.getByRole("button", { name: goal.title });
  const start = bubblePoint(bubble);
  const drag = startRadarFinishDrag(bubble);
  drag.move(
    cellPoint(
      { band: "backlog", sector: 0, sectors: 1 },
      { angle: 0.5, radius: 0.5 },
    ),
  );
  const outline = document.querySelector<SVGGElement>(".radar-origin")!;
  expect(outline.getAttribute("aria-hidden")).toBe("true");
  expect(outline.getAttribute("transform")).toBe(
    `translate(${start.x},${start.y})`,
  );
  expect(outline.dataset.target).toBe("false");
  // Back within the original outline, though not exactly where it started.
  const home = { x: start.x + 2, y: start.y - 1 };
  drag.move(home);
  expect(outline.dataset.target).toBe("true");
  expect(document.querySelector(".radar-drop-cell")).toBeNull();
  expect(document.querySelector(".radar-nest-target")).toBeNull();
  drag.release(home);
  expect(TestSocket.current.send).not.toHaveBeenCalled();
  expect(document.querySelector(".radar-origin")).toBeNull();
  expect(document.querySelector(".radar-tooltip")).toBeNull();
});

it("cancels a move only inside the origin outline as drawn, not its circle", async () => {
  await openWorkspace(undefined, {
    ...snapshot,
    items: snapshot.items.map((item) =>
      item.id === goal.id ? { ...item, tags: '["ops"]' } : item,
    ),
    settings: { ...snapshot.settings, tag_shapes: { ops: "square" } },
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const bubble = radar.getByRole("button", { name: goal.title });
  const start = bubblePoint(bubble);
  const drag = startRadarFinishDrag(bubble);
  drag.move(
    cellPoint(
      { band: "backlog", sector: 0, sectors: 1 },
      { angle: 0.5, radius: 0.5 },
    ),
  );
  const outline = document.querySelector<SVGGElement>(".radar-origin")!;
  const marker = outline.querySelector("path")!;
  // The square's half-width: its top edge starts at (0, -h).
  const h = -Number(marker.getAttribute("d")!.split(" ")[2]);
  const r = h / (Math.sqrt(Math.PI) / 2);
  // Within the circle of equal area but outside the drawn square.
  const outside = { x: start.x + 0.95 * r, y: start.y };
  drag.move(outside);
  expect(outline.dataset.target).toBe("false");
  // Near a corner: outside that circle but inside the square.
  const corner = { x: start.x + 0.8 * r, y: start.y - 0.8 * r };
  drag.move(corner);
  expect(outline.dataset.target).toBe("true");
  drag.release(corner);
  expect(TestSocket.current.send).not.toHaveBeenCalled();
  expect(document.querySelector(".radar-origin")).toBeNull();
});

it.each([
  ["Low", 3, 9],
  ["Normal", 5, 9],
  ["High", 8, 2],
] as const)(
  "names %s priority only after ACK and restores the exact former value",
  async (name, priority, previous) => {
    await openWorkspace(undefined, {
      ...snapshot,
      items: [{ ...goal, priority: previous }],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    fireEvent.click(radar.getByRole("button", { name: goal.title }));
    const row = within(screen.getByRole("group", { name: "Priority" }));
    fireEvent.click(row.getByRole("button", { name }));
    const socket = TestSocket.current;
    const request = socket.latestRequest();
    expect(request).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: goal.id, priority },
    });
    expect(row.getByRole("button", { name, pressed: true })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...goal, priority },
    });
    socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
    expect(
      await screen.findByText(
        `Set “${goal.title}” to ${name.toLowerCase()} priority.`,
      ),
    ).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: goal.id, priority: previous },
    });
  },
);

it("uses the phone Undo strip for an acknowledged sheet priority tap and marks the editable project", async () => {
  mockViewport(false, true);
  const item = { ...goal, priority: 2 };
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  fireEvent.click(screen.getAllByRole("button", { name: item.title })[0]);
  const card = within(screen.getByRole("region", selectedRegion));
  const chip = card.getByRole("button", { name: /^Move to project/ });
  expect(
    chip
      .querySelector('[aria-hidden="true"].item-project-caret')
      ?.textContent?.trim(),
  ).toBe("▾");
  fireEvent.click(card.getByRole("button", { name: "High" }));
  const socket = TestSocket.current;
  const request = socket.latestRequest();
  expect(screen.queryByLabelText("Dismiss result")).toBeNull();
  socket.receive({
    type: "ITEM_UPSERT",
    seq: 2,
    item: { ...item, priority: 8 },
  });
  socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
  const result = await screen.findByLabelText("Dismiss result");
  const strip = result.closest(".phone-outcome")!;
  expect(strip.textContent).toContain("high priority.");
  expect(document.querySelector(".view-toast")).toBeNull();
  fireEvent.click(result);
  expect(screen.queryByText("Undo")).toBeNull();
  fireEvent.click(
    document.querySelector(".command-bar input, .command-bar textarea")!,
  );
  fireEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id, priority: 2 },
  });
});

it("keeps a sub-item’s inherited project read-only", async () => {
  await openWorkspace();
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  fireEvent.click(stream.getByRole("button", { name: child.title }));
  const card = within(screen.getByRole("region", selectedRegion));
  expect(card.getByRole("heading", { name: child.title })).toBeTruthy();
  expect(card.queryByRole("button", { name: /^Move to project/ })).toBeNull();
  expect(document.querySelector(".item-project-caret")).toBeNull();
});
it("cancels a priority resize with Escape", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  fireEvent.click(radar.getByRole("button", { name: tomorrow.title }));
  const handle = radar.getByRole("slider", {
    name: `Priority for ${tomorrow.title}`,
  });
  Object.defineProperty(
    handle.closest(".radar-resize-anchor")!.parentElement,
    "getScreenCTM",
    {
      configurable: true,
      value: () => null,
    },
  );
  Object.defineProperty(handle.closest("svg")!, "setPointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
  const translate = (element: Element) =>
    element.getAttribute("transform")!.slice(10, -1).split(",").map(Number);
  const [x, y] = translate(handle.parentElement!);
  const [dx, dy] = translate(handle);
  const press = {
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    clientX: x + dx,
    clientY: y + dy,
  };
  const pull = { ...press, clientX: press.clientX + 40 };
  fireEvent.pointerDown(handle, press);
  fireEvent.pointerMove(handle, pull);
  expect(document.querySelector(".radar-drag-hint")).toBeTruthy();
  fireEvent.keyDown(handle, { key: "Escape" });
  expect(document.querySelector(".radar-drag-hint")).toBeNull();
  fireEvent.pointerUp(handle, pull);
  expect(TestSocket.current.send).not.toHaveBeenCalled();
  // The item stays selected.
  expect(screen.getByRole("region", selectedRegion)).toBeTruthy();
});

it("does not start a new item from the release after an Escape cancel", async () => {
  const { draft, radar, svg } = await openStartRadar();
  Object.defineProperty(svg, "setPointerCapture", {
    configurable: true,
    value: vi.fn(),
  });
  const bubble = radar.getByRole("button", { name: notes.title });
  const start = bubblePoint(bubble);
  const pointer = { pointerId: 1, isPrimary: true, button: 0 };
  const away = cellPoint(
    { band: "backlog", sector: 1, sectors: 3 },
    { angle: 0.5, radius: 0.5 },
  );
  fireEvent.pointerDown(bubble, {
    ...pointer,
    clientX: start.x,
    clientY: start.y,
  });
  fireEvent.pointerMove(svg, { ...pointer, clientX: away.x, clientY: away.y });
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.pointerUp(svg, { ...pointer, clientX: away.x, clientY: away.y });
  fireEvent.click(svg, { clientX: away.x, clientY: away.y, detail: 1 });
  expect(draft.value).toBe("");
  expect(screen.queryByRole("region", selectedRegion)).toBeNull();
  expect(TestSocket.current.send).not.toHaveBeenCalled();
});

it.each([
  [
    "done",
    "✓ Done",
    "Marked Payment reliability done. 2 sub-items are still open.",
  ],
  [
    "cancelled",
    "Won't do",
    "Marked Payment reliability won't do. 2 sub-items are still open.",
  ],
] as const)(
  "finishes the selected item from the card's %s button",
  async (status, label, message) => {
    await openWorkspace();
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const socket = TestSocket.current;
    fireEvent.click(radar.getByRole("button", { name: goal.title }));
    expect(finishTarget(status)).toBeNull();
    fireEvent.click(
      within(screen.getByRole("region", selectedRegion)).getByRole("button", {
        name: label,
      }),
    );

    expect(socket.send).toHaveBeenCalledTimes(1);
    expect(socket.latestRequest()).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: goal.id, status },
    });
    expect(toastRegion().getByText(message)).toBeTruthy();

    // The card closed with the finish; no radar targets appear; Undo stays.
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...goal, status, completed_at: "2024-04-03T12:00:00Z" },
    });
    expect(finishTarget("done")).toBeNull();
    fireEvent.click(toastRegion().getByRole("button", { name: "Undo" }));
    expect(socket.latestRequest()).toMatchObject({
      type: "UNDO_FINISH",
      input: { item_id: goal.id },
    });
  },
);

it.each([
  ["done", "drop"],
  ["cancelled", "drop"],
  ["done", "button"],
  ["cancelled", "button"],
] as const)(
  "closes the detail card and clears selection after finishing as %s by %s",
  async (status, method) => {
    const item = { ...goal, progress: { done: 0, total: 0 } };
    await openWorkspace(undefined, { ...snapshot, items: [item] });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const bubble = () => radar.getByRole("button", { name: item.title });
    fireEvent.click(bubble());
    const card = screen.getByRole("region", selectedRegion);
    expect(bubble().getAttribute("aria-pressed")).toBe("true");

    if (method === "drop") {
      const drag = startRadarFinishDrag(bubble());
      const point = cellPoint(
        { band: "backlog", sector: 0, sectors: 1 },
        { angle: 0.5, radius: 0.5 },
      );
      drag.move(point);
      drag.release(point, [finishTarget(status)!]);
    } else {
      fireEvent.click(
        within(card).getByRole("button", {
          name: status === "done" ? "✓ Done" : "Won't do",
        }),
      );
    }

    const socket = TestSocket.current;
    const request = socket.latestRequest();
    expect(request).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: item.id, status },
    });
    socket.receive(
      status === "done"
        ? {
            type: "ITEM_UPSERT",
            seq: 2,
            item: {
              ...item,
              status,
              completed_at: "2024-04-03T12:00:00Z",
              completed_band: "today",
            },
          }
        : { type: "ITEM_REMOVE", seq: 2, item_id: item.id },
    );
    socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
    expect.soft(card.isConnected, "the detail card should close").toBe(false);

    // Reopening elsewhere exposes stale selection even if the bubble was removed.
    socket.receive({ type: "ITEM_UPSERT", seq: 4, item });
    expect(bubble().getAttribute("aria-pressed")).toBe("false");
  },
);

it.each(["done", "cancelled"] as const)(
  "offers no finish buttons for a selected %s item",
  async (status) => {
    await openWorkspace();
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    fireEvent.click(radar.getByRole("button", { name: goal.title }));
    const card = within(screen.getByRole("region", selectedRegion));
    expect(card.getByRole("button", { name: "✓ Done" })).toBeTruthy();
    // Finished elsewhere (another tab, an agent) while it stays selected.
    TestSocket.current.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...goal, status, completed_at: "2024-04-03T11:00:00Z" },
    });
    expect(screen.getByRole("region", { name: "Selected item" })).toBeTruthy();
    expect(card.queryByRole("button", { name: "✓ Done" })).toBeNull();
    expect(card.queryByRole("button", { name: "Won't do" })).toBeNull();
    expect(card.getByRole("button", { name: "Reopen" })).toBeTruthy();
    expect(finishTarget("done")).toBeNull();
    expect(finishTarget("cancelled")).toBeNull();
  },
);

it("answers from the item card", async () => {
  const question = {
    ...tomorrow,
    id: "question",
    parent_id: null,
    depth: 1,
    title: "Client call",
    status: "blocked",
    handoff: 1,
    handoff_note: "Should we call the client today?",
    handoff_options: '["Yes","No"]',
    agent_name: "claude-code",
  } as const;
  await openWorkspace(undefined, {
    ...snapshot,
    items: [...snapshot.items, question],
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: question.title }));
  // The item card's question box carries the handoff's own options.
  const box = within(
    screen.getByRole("group", { name: `Question about ${question.title}` }),
  );
  expect(box.getByText(question.handoff_note)).toBeTruthy();
  await answerAfterDelay(() =>
    fireEvent.click(box.getByRole("button", { name: "Yes" })),
  );
  expect(TestSocket.current.latestRequest()).toMatchObject({
    type: "ANSWER_HANDOFF",
    input: { item_id: question.id, text: "Yes" },
  });
});
it("clears the finish message and its Undo after a few seconds", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  const drag = startRadarFinishDrag(
    radar.getByRole("button", { name: tomorrow.title }),
  );
  const point = { x: 400, y: 740 };
  drag.move(point);
  vi.useFakeTimers();
  try {
    drag.release(point, [finishTarget("done")!]);
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: tomorrow.id, status: "done" },
    });
    expect(
      toastRegion().getByText(/^Marked Run failover drill done\./),
    ).toBeTruthy();
    act(() => vi.advanceTimersByTime(8000));
    expect(toastRegion().queryByRole("button", { name: "Undo" })).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it.each(["Radar", "List"])(
  "reveals a selected %s child through a hidden completed ancestor",
  async (source) => {
    const middle = {
      ...completedGoal,
      id: "middle",
      parent_id: goal.id,
      title: "Completed milestone",
    };
    const task = { ...child, parent_id: middle.id, depth: 3 };
    await openWorkspace(undefined, {
      ...snapshot,
      items: [goal, middle, task],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    fireEvent.click(menuAction("Show finished items"));
    if (source === "List") {
      switchLens("List");
      const list = within(screen.getByRole("region", { name: "List" }));
      fireEvent.click(
        list.getByRole("button", { name: new RegExp(task.title) }),
      );
      switchLens("Radar");
    } else {
      const stream = within(
        screen.getByRole("complementary", { name: "Day stream" }),
      );
      fireEvent.click(stream.getByRole("button", { name: task.title }));
    }
    expect(radar.queryByRole("button", { name: middle.title })).toBeNull();
    expect(radar.getByLabelText(`Items in ${goal.title}`)).toBeTruthy();
    expect(
      radar
        .getByRole("button", { name: task.title })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  },
);

it("resets the radar to its starting view from the button or the 0 key", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const breadcrumb = () =>
    radar.queryByRole("navigation", { name: "Goal breadcrumb" });

  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  expect(breadcrumb()).toBeTruthy();
  fireEvent.click(radar.getByRole("button", { name: "Reset view" }));
  expect(breadcrumb()).toBeNull();
  expect(
    radar
      .getByRole("button", { name: goal.title })
      .getAttribute("aria-pressed"),
  ).not.toBe("true");

  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  expect(breadcrumb()).toBeTruthy();
  fireEvent.keyDown(window, { key: "0" });
  expect(breadcrumb()).toBeNull();
});

function radarZoomGesture(
  svg: Element,
  input: "wheel" | "pinch",
  { x, y }: { x: number; y: number },
) {
  const touches = (spread: number, shift = 0) =>
    [-1, 1].map((side, identifier) => ({
      identifier,
      clientX: x + shift + (side * spread) / 2,
      clientY: y,
    }));
  let fingers = touches(100);
  let lastFactor = 1;
  if (input === "pinch")
    fireEvent.touchStart(svg, { touches: fingers, changedTouches: fingers });
  return {
    scale(factor: number, shift = 0) {
      if (input === "wheel") {
        fireEvent.wheel(svg, {
          clientX: x,
          clientY: y,
          deltaY: -Math.log2(factor / lastFactor) / 0.003,
        });
        lastFactor = factor;
      } else {
        fingers = touches(100 * factor, shift);
        fireEvent.touchMove(svg, { touches: fingers, changedTouches: fingers });
      }
    },
    end() {
      if (input === "pinch")
        fireEvent.touchEnd(svg, { touches: [], changedTouches: fingers });
      vi.mocked(performance.now).mockReturnValue(performance.now() + 351);
    },
  };
}

it.each(["wheel", "pinch"] as const)(
  "anchors magnification and jumps directly to the band under a %s gesture",
  async (input) => {
    await openWorkspace();
    vi.spyOn(performance, "now").mockReturnValue(0);
    const region = screen.getByRole("region", { name: "Attention field" });
    const radar = within(region);
    const svg = region.querySelector<SVGSVGElement>("svg.radar-svg")!;
    const scale = () => zoomTransform(svg).k;
    const todayCircle = svg.querySelector('[data-band="today"].radar-band')!;
    const todayRadius = () => Number(todayCircle.getAttribute("r")) * scale();
    const focus = (band: string) =>
      expect(radar.getByText(`${band} in focus.`)).toBeTruthy();
    const today = { x: CENTER.x + 50, y: CENTER.y - 20 };
    const backlog = { x: CENTER.x, y: CENTER.y - RADAR_RADIUS + 5 };
    function gesture(factor: number, anchor = today) {
      const current = radarZoomGesture(svg, input, anchor);
      current.scale(factor);
      current.scale(factor > 1 ? 1.65 : Math.min(0.65, factor / 2));
      current.end();
    }

    const initial = zoomTransform(svg);
    const fittedRadius = todayRadius();
    gesture(0.85);
    focus("Today");
    expect(zoomTransform(svg)).toBe(initial);

    gesture(1.25);
    focus("Today");
    expect(scale()).toBeGreaterThan(1.2);
    expect(todayRadius()).toBeGreaterThan(fittedRadius);
    const [x, y] = zoomTransform(svg).apply([today.x, today.y]);
    expect(x).toBeCloseTo(today.x);
    expect(y).toBeCloseTo(today.y);

    // Zooming out returns to 1× first, and never past it in one gesture.
    gesture(0.2);
    focus("Today");
    expect(scale()).toBe(1);

    // Touch focus uses the midpoint at the threshold, even if the fingers
    // have traveled since touchstart.
    const overBacklog = radarZoomGesture(
      svg,
      input,
      input === "pinch" ? { ...backlog, x: backlog.x + 100 } : backlog,
    );
    overBacklog.scale(1.25, input === "pinch" ? -100 : 0);
    overBacklog.scale(1.65);
    overBacklog.end();
    focus("Backlog");
    expect(scale()).toBe(1);

    gesture(1.25, backlog);
    focus("Backlog");
    expect(scale()).toBeGreaterThan(1.2);
    gesture(0.2, backlog);
    focus("Backlog");
    expect(scale()).toBe(1);
    gesture(0.85, backlog);
    focus("Later");

    fireEvent.click(radar.getByRole("button", { name: goal.title }));
    expect(radar.getByLabelText(`Items in ${goal.title}`)).toBeTruthy();
    gesture(0.85);
    focus("Later");
    expect(scale()).toBe(1);
  },
);

it.each(["wheel", "pinch"] as const)(
  "magnifies continuously with a %s up to the cap and back to 1×",
  async (input) => {
    await openWorkspace();
    vi.spyOn(performance, "now").mockReturnValue(0);
    const region = screen.getByRole("region", { name: "Attention field" });
    const svg = region.querySelector<SVGSVGElement>("svg.radar-svg")!;
    const chart = svg.parentElement!;
    const node = within(region).getByRole("button", {
      name: goal.title,
    }).parentElement!;
    const anchor = { x: CENTER.x + 50, y: CENTER.y - 20 };
    const scales: number[] = [];
    const gesture = radarZoomGesture(svg, input, anchor);
    for (const factor of [1.1, 1.5, 2, 3, 5]) {
      const drawn = node.style.transform;
      gesture.scale(factor);
      scales.push(zoomTransform(svg).k);
      // Only the layer moves during a gesture.
      expect(node.style.transform).toBe(drawn);
      const live = Number(
        node
          .querySelector<SVGElement>(".radar-bubble")!
          .style.getPropertyValue("scale") || 1,
      );
      expect(live * zoomTransform(svg).k).toBeCloseTo(1);
    }
    expect(scales).toEqual([...new Set(scales)].sort((a, b) => a - b));
    expect(scales.at(-1)).toBeGreaterThan(3);
    gesture.end();
    await waitFor(() => expect(chart.dataset.magnified).toBe("true"));
    expect(chart.hasAttribute("data-zooming")).toBe(false);
    expect(
      node
        .querySelector<SVGElement>(".radar-bubble")!
        .style.getPropertyValue("scale"),
    ).toBe("");
    expect(within(region).getByText("Today in focus.")).toBeTruthy();

    const again = radarZoomGesture(svg, input, anchor);
    again.scale(1.1);
    again.scale(40);
    again.end();
    expect(zoomTransform(svg).k).toBe(16);
    const out = radarZoomGesture(svg, input, anchor);
    out.scale(0.9);
    out.scale(0.01);
    out.end();
    expect(zoomTransform(svg).k).toBe(1);
    await waitFor(() => expect(chart.dataset.magnified).toBeUndefined());
  },
);

it("zooms the radar where a command response points, once", async () => {
  mockRadarSize(800, 760);
  const { send } = await openCommandBar(
    commandResult("Zoomed into Inbox.", {
      zoom: { band: "later", project_id: "inbox" },
    }),
  );
  const svg = document.querySelector("svg.radar-svg")!;
  send("please look at the far inbox");
  await waitFor(() => expect(zoomTransform(svg).k).toBeGreaterThanOrEqual(2));
  expect(screen.getByText("Inbox · Later")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Zoom out fully" }));
  expect(zoomTransform(svg).k).toBe(1);
});

it("waits for a command's project to reach the browser before zooming", async () => {
  mockRadarSize(800, 760);
  keepEmptySlices("acme");
  const { send } = await openCommandBar(
    commandResult("Zoomed into Acme today.", {
      zoom: { band: "today", project_id: "acme" },
    }),
  );
  const svg = document.querySelector("svg.radar-svg")!;
  send("please make Acme visible and look at it");
  await screen.findByText("Zoomed into Acme today.");
  expect(zoomTransform(svg).k).toBe(1);
  act(() =>
    TestSocket.current.receive({
      type: "PROJECT_UPSERT",
      seq: 2,
      project: { ...project, id: "acme", name: "Acme", sort: 1 },
    }),
  );
  await waitFor(() => expect(zoomTransform(svg).k).toBeGreaterThanOrEqual(2));
  expect(screen.getByText("Acme · Today")).toBeTruthy();
});

it("treats a trackpad pinch as a continuous zoom", async () => {
  await openWorkspace();
  const svg = document.querySelector("svg.radar-svg")!;
  const pinch = createEvent.wheel(svg, {
    clientX: CENTER.x,
    clientY: CENTER.y,
    deltaY: -4,
    ctrlKey: true,
  });
  fireEvent(svg, pinch);
  expect(pinch.defaultPrevented).toBe(true);
  const { k } = zoomTransform(svg);
  expect(k).toBeGreaterThan(1.02);
  expect(k).toBeLessThan(1.1);
});

describe("deep zoom", () => {
  const longTitle =
    "Reconcile the quarterly payment reports with the operations team";
  const parent = {
    ...goal,
    priority: 9,
    title: longTitle,
    short_title: "Reconcile",
    agent_name: "Billing agent",
  };
  const zupaflow = { ...project, id: "zupaflow", name: "Zupaflow", sort: 1 };
  const design = { ...project, id: "design", name: "Design", sort: 2 };
  const own = { ...parent, project_id: zupaflow.id };
  const sub = { ...child, project_id: zupaflow.id };
  const data = {
    ...snapshot,
    projects: [project, zupaflow, design],
    items: [own, sub],
  };

  async function open() {
    const resize = mockRadarSize(800, 760);
    keepEmptySlices(project.id, design.id);
    const view = await openWorkspace(undefined, data);
    const region = screen.getByRole("region", { name: "Attention field" });
    const svg = region.querySelector<SVGSVGElement>("svg.radar-svg")!;
    return {
      ...view,
      resize,
      svg,
      chart: svg.parentElement!,
      radar: within(region),
      scale: () => zoomTransform(svg).k,
      caption: () =>
        within(region).queryByRole("group", { name: "Zoomed cell" }),
    };
  }
  /** A point in Zupaflow's part of Today, away from its items. */
  const empty = {
    clientX: CENTER.x + 40 * Math.cos(Math.PI / 6 + 0.9),
    clientY: CENTER.y + 40 * Math.sin(Math.PI / 6 + 0.9),
  };
  const bubbleLabel = (id: string) =>
    document.querySelector(`[data-label-for="${id}"]`);
  const text = (element: Element | null) =>
    element?.querySelector(".radar-item-title")
      ? [...element.querySelectorAll(".radar-item-title tspan")]
          .map((line) => line.textContent)
          .join(" ")
      : element
          ?.querySelector(".radar-bubble-title")
          ?.textContent.replace(/\n/g, " ");

  it("shows whole titles from 2×, short ones before", async () => {
    const { radar, scale } = await open();
    expect(text(bubbleLabel(goal.id))).toBe("Reconcile");
    const plus = radar.getByRole("button", { name: "Zoom in" });
    fireEvent.click(plus);
    expect(scale()).toBeLessThan(2);
    expect(text(bubbleLabel(goal.id))).toBe("Reconcile");
    fireEvent.click(plus);
    expect(scale()).toBeGreaterThanOrEqual(2);
    expect(text(bubbleLabel(goal.id))).toBe(longTitle);
    expect(bubbleLabel(goal.id)!.hasAttribute("data-placed")).toBe(true);
  });

  it("keeps the selected item's detailed label at full strength while the rest dim", async () => {
    loadStyles("radar.css");
    const { radar, scale, svg, chart } = await open();
    const plus = radar.getByRole("button", { name: "Zoom in" });
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(scale()).toBeGreaterThanOrEqual(2);
    const label = bubbleLabel(own.id)!;
    // The detailed renderer, not the overview's item label.
    expect(label.hasAttribute("data-placed")).toBe(true);
    expect(label.classList.contains("radar-item-label")).toBe(false);
    fireEvent.click(
      svg.querySelector<SVGGElement>(`[data-radar-bubble="${own.id}"]`)!,
    );
    expect(chart.hasAttribute("data-selecting")).toBe(true);
    expect(bubbleLabel(own.id)!.hasAttribute("data-selected")).toBe(true);
    expect(getComputedStyle(bubbleLabel(own.id)!).filter).not.toContain(
      "opacity",
    );
    const others = [
      ...svg.querySelectorAll<SVGGElement>(
        ".radar-bubble-label:not(.radar-item-label)",
      ),
    ].filter((other) => other.dataset.labelFor !== own.id);
    for (const other of others) {
      expect(other.hasAttribute("data-selected")).toBe(false);
      expect(getComputedStyle(other).filter).toBe("opacity(0.5)");
    }
  });

  it("fits a cell on a double-tap, captions it, and zooms out on the next", async () => {
    const { svg, scale, caption, chart } = await open();
    expect(caption()).toBeNull();
    doubleTapEmpty(svg, empty);
    const fitted = scale();
    expect(fitted).toBeGreaterThanOrEqual(2);
    expect(caption()!.textContent).toContain("Zupaflow · Today");
    expect(chart.dataset.level).toBe("cell");
    // Details replace the badges.
    const label = bubbleLabel(goal.id)!;
    expect(text(label)).toBe(longTitle);
    expect(
      label
        .querySelector(".radar-bubble-detail")!
        .textContent.replace(/\n/g, " "),
    ).toContain("Billing agent");

    doubleTapEmpty(svg, empty);
    expect(scale()).toBe(1);
    expect(caption()).toBeNull();

    doubleTapEmpty(svg, empty);
    fireEvent.click(
      within(caption()!).getByRole("button", { name: "Zoom out fully" }),
    );
    expect(scale()).toBe(1);
  });

  it("shows no +N beside a crowded cell's bubbles, all of which are drawn", async () => {
    const crowd = Array.from({ length: 24 }, (_, index) => ({
      ...own,
      id: `crowd-${index}`,
      title: `Reconcile ledger batch ${index + 1}`,
      short_title: null,
      agent_name: null,
      priority: (index % 10) + 1,
    }));
    // An item in each outer band keeps Today at about its usual 60%.
    const outer = (["2024-04-04", "2024-05-20", null] as const).map(
      (scheduled_on, index) => ({
        ...own,
        id: `outer-${index}`,
        title: `Outer ${index + 1}`,
        short_title: null,
        agent_name: null,
        scheduled_on,
      }),
    );
    mockRadarSize(800, 760);
    await openWorkspace(undefined, { ...data, items: [...crowd, ...outer] });
    const region = screen.getByRole("region", { name: "Attention field" });
    const svg = region.querySelector<SVGSVGElement>("svg.radar-svg")!;
    const shown = crowd.filter(({ id }) =>
      document.querySelector(`[data-label-for="${id}"]`),
    );

    // Most keep a label, the highest priorities among them.
    expect(shown.length).toBeGreaterThanOrEqual(3);
    for (const { id } of crowd.filter(({ priority }) => priority === 10))
      expect(document.querySelector(`[data-label-for="${id}"]`)).not.toBeNull();
    // Every bubble is drawn, so no "+N" claims more items: an unlabelled
    // bubble is simply a dot.
    for (const { id } of crowd)
      expect(svg.querySelector(`[data-radar-bubble="${id}"]`)).not.toBeNull();
    expect(svg.querySelector("[data-radar-more]")).toBeNull();
    expect(
      within(region).queryByRole("button", { name: /more in/ }),
    ).toBeNull();
    // The selected item is always labelled, on top where it had no room.
    const hidden = crowd.find((item) => !shown.includes(item))!;
    fireEvent.click(within(region).getByRole("button", { name: hidden.title }));
    const label = document.querySelector(`[data-label-for="${hidden.id}"]`);
    expect(label?.getAttribute("data-kind")).toBe("selected");
    expect(
      [...label!.querySelectorAll(".radar-item-title tspan")]
        .map((line) => line.textContent)
        .join(" "),
    ).toBe(hidden.title);
  });

  it.each([0, 1, 2])(
    "captions the cell under the first zoom step, turned by %s sectors",
    async (steps) => {
      localStorage.setItem("heed.radarRotationSteps", String(steps));
      const { svg, chart, scale, caption } = await open();
      const turn = radarGrid().angleOf(steps);
      expect(
        parseFloat(chart.style.getPropertyValue("--radar-rotation")),
      ).toBeCloseTo(turn);
      expect(svg.hasAttribute("data-edge-fade")).toBe(false);
      // Zupaflow is the second of three sectors, clockwise from the top.
      const weights = radarWeights();
      const at = polar(sliceMiddle(1, 3, weights) + (turn * Math.PI) / 180, 60);
      for (let notch = 0; notch < 4; notch++)
        fireEvent.wheel(svg, { clientX: at.x, clientY: at.y, deltaY: -100 });
      expect(scale()).toBeGreaterThan(2);
      expect(svg.hasAttribute("data-edge-fade")).toBe(true);
      await waitFor(() =>
        expect(caption()!.textContent).toContain("Zupaflow · Today"),
      );
      fireEvent.click(
        within(caption()!).getByRole("button", { name: "Zoom out fully" }),
      );
      expect(scale()).toBe(1);
      expect(svg.hasAttribute("data-edge-fade")).toBe(false);
    },
  );

  it("captions the middle of the view after a pan", async () => {
    const { svg, caption } = await open();
    fireEvent.wheel(svg, { ...empty, deltaY: -600 });
    await waitFor(() => expect(caption()).toBeTruthy());
    const anchored = zoomTransform(svg);
    drag(svg, "mouse", true);
    expect(zoomTransform(svg).x).toBeLessThan(anchored.x);
    const [x, y] = zoomTransform(svg).invert([CENTER.x, CENTER.y]);
    const { band, sector } = targetCell({ x, y }, 3, radarEdges(0))!;
    expect(caption()!.textContent).toContain(
      `${["Attention", "Zupaflow", "Design"][sector]} · ${RADAR_LABELS[band]}`,
    );
  });

  it("fits a cell on a touch double-tap", async () => {
    const { svg, scale } = await open();
    for (const time of [0, 200]) {
      const tap = createEvent.click(svg, { ...empty, detail: 1 });
      Object.defineProperty(tap, "pointerType", { value: "touch" });
      Object.defineProperty(tap, "timeStamp", { value: time });
      fireEvent(svg, tap);
    }
    expect(scale()).toBeGreaterThanOrEqual(2);
    await waitFor(() =>
      expect(
        screen.getByRole<HTMLInputElement>("textbox", { name: /command/i })
          .value,
      ).toBe(""),
    );
  });

  it("shows children only past their threshold and selects them in place", async () => {
    const { svg, radar, scale } = await open();
    doubleTapEmpty(svg, empty);
    const fitted = scale();
    const children = () => radar.queryByRole("button", { name: child.title });
    expect(children()).toBeNull();
    const plus = radar.getByRole("button", { name: "Zoom in" });
    vi.spyOn(performance, "now").mockReturnValue(0);
    function zoomTo(k: number) {
      vi.mocked(performance.now).mockReturnValue(performance.now() + 400);
      const at = zoomTransform(svg).apply(
        itemPoint(radar.getByRole("button", { name: longTitle })),
      );
      fireEvent.wheel(svg, {
        clientX: at[0],
        clientY: at[1],
        deltaY: -Math.log2(k / scale()) / 0.003,
      });
    }
    function itemPoint(bubble: HTMLElement): [number, number] {
      const [x, y] = bubble
        .parentElement!.getAttribute("transform")!
        .match(/-?[\d.]+/g)!
        .map(Number);
      return [x, y];
    }
    zoomTo(fitted * 1.3);
    await waitFor(() =>
      expect(svg.querySelector(".radar-bubble-detail")).toBeTruthy(),
    );
    expect(children()).toBeNull();
    zoomTo(20);
    await waitFor(() => expect(children()).toBeTruthy());
    expect((plus as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(children()!);
    expect(children()!.getAttribute("aria-pressed")).toBe("true");
    expect(
      radar.queryByRole("navigation", { name: "Goal breadcrumb" }),
    ).toBeNull();

    // A click on the parent only selects it; Enter opens its view.
    const bubble = radar.getByRole("button", { name: longTitle });
    fireEvent.click(bubble, { detail: 1 });
    expect(bubble.getAttribute("aria-pressed")).toBe("true");
    expect(
      radar.queryByRole("navigation", { name: "Goal breadcrumb" }),
    ).toBeNull();
    fireEvent.doubleClick(bubble);
    const breadcrumb = radar.getByRole("navigation", {
      name: "Goal breadcrumb",
    });
    fireEvent.click(
      within(breadcrumb).getByRole("button", { name: "Back to All projects" }),
    );
    expect(scale()).toBe(1);
    expect(children()).toBeNull();
  });

  function leaveGoal() {
    fireEvent.click(
      screen.getByRole("button", { name: "Back to All projects" }),
    );
  }

  it("returns to 1× from a parent opened right after fitting its cell", async () => {
    const { svg, radar, scale, caption } = await open();
    doubleTapEmpty(svg, empty);
    expect(scale()).toBeGreaterThanOrEqual(2);
    fireEvent.doubleClick(radar.getByRole("button", { name: longTitle }));
    leaveGoal();
    expect(scale()).toBe(1);
    expect(caption()).toBeNull();
  });

  it("fits a cell for a command that closes an item view", async () => {
    const { svg, radar, scale, caption } = await open();
    doubleTapEmpty(svg, empty);
    fireEvent.doubleClick(radar.getByRole("button", { name: longTitle }));
    await sendCommand("zoom into zupaflow this week");
    expect(
      screen.queryByRole("button", { name: "Back to All projects" }),
    ).toBeNull();
    expect(scale()).toBeGreaterThanOrEqual(2);
    expect(caption()!.textContent).toContain("Zupaflow · This week");
  });

  it("does not refit an old command's cell after another lens", async () => {
    const { radar } = await open();
    await sendCommand("zoom into zupaflow today");
    fireEvent.doubleClick(radar.getByRole("button", { name: longTitle }));
    expect(
      screen.getByRole("button", { name: "Back to All projects" }),
    ).toBeTruthy();
    switchLens("List");
    switchLens("Radar");
    leaveGoal();
    const svg = document.querySelector("svg.radar-svg")!;
    expect(zoomTransform(svg).k).toBe(1);
    expect(screen.queryByRole("group", { name: "Zoomed cell" })).toBeNull();
  });

  it.each(["zoom into zupaflow today", "zoom into backlog"])(
    "does not replay “%s” on the overview after another lens",
    async (command) => {
      const { radar } = await open();
      await sendCommand(command);
      fireEvent.keyDown(window, { key: "0" });
      expect(radar.getByText("Today in focus.")).toBeTruthy();
      switchLens("List");
      switchLens("Radar");
      const svg = document.querySelector("svg.radar-svg")!;
      expect(zoomTransform(svg).k).toBe(1);
      expect(screen.queryByRole("group", { name: "Zoomed cell" })).toBeNull();
      expect(screen.getByText("Today in focus.")).toBeTruthy();

      // The same command again is a new request.
      await sendCommand(command);
      if (command.includes("backlog"))
        expect(screen.getByText("Backlog in focus.")).toBeTruthy();
      else expect(zoomTransform(svg).k).toBeGreaterThanOrEqual(2);
    },
  );

  it("applies a command's zoom when it opens the radar", async () => {
    await open();
    switchLens("List");
    await sendCommand("zoom into zupaflow this week");
    const svg = document.querySelector("svg.radar-svg")!;
    expect(zoomTransform(svg).k).toBeGreaterThanOrEqual(2);
    switchLens("List");
    switchLens("Radar");
    expect(zoomTransform(document.querySelector("svg.radar-svg")!).k).toBe(1);
  });

  function drag(svg: Element, input: "mouse" | "touch", moves: boolean) {
    const at = (x: number) => ({ ...empty, clientX: empty.clientX + x });
    if (input === "touch") {
      const touches = (x: number) =>
        [{ identifier: 0, target: svg, ...at(x) }] as unknown as Touch[];
      const fire = (
        type: "touchStart" | "touchMove" | "touchEnd",
        x: number,
        time: number,
      ) => {
        const event = createEvent[type](svg, {
          touches: type === "touchEnd" ? [] : touches(x),
          changedTouches: touches(x),
        });
        Object.defineProperty(event, "timeStamp", { value: time });
        fireEvent(svg, event);
      };
      fire("touchStart", 0, 0);
      if (moves) fire("touchMove", -60, 200);
      fire("touchEnd", moves ? -60 : 0, 600);
      return;
    }
    const fire = (
      type: "mouseDown" | "mouseMove" | "mouseUp",
      target: Element | Window,
      x: number,
    ) => {
      const event = createEvent[type](target, at(x));
      // d3 listens for movement and release on the event's window.
      Object.defineProperty(event, "view", { value: window });
      fireEvent(target, event);
    };
    fire("mouseDown", svg, 0);
    if (moves) fire("mouseMove", window, -60);
    fire("mouseUp", window, moves ? -60 : 0);
  }

  it.each(["mouse", "touch"] as const)(
    "keeps a %s pan of a fitted cell through a resize",
    async (input) => {
      const { svg, resize } = await open();
      doubleTapEmpty(svg, empty);
      const fitted = zoomTransform(svg);
      drag(svg, input, true);
      const panned = zoomTransform(svg);
      expect(panned.k).toBe(fitted.k);
      expect(panned.x).toBeLessThan(fitted.x);
      resize(760, 700);
      expect(zoomTransform(svg).toString()).toBe(panned.toString());
    },
  );

  it.each(["mouse", "touch"] as const)(
    "fits a cell again on a resize after a %s press without movement",
    async (input) => {
      const { svg, resize } = await open();
      doubleTapEmpty(svg, empty);
      const fitted = zoomTransform(svg);
      drag(svg, input, false);
      expect(zoomTransform(svg).toString()).toBe(fitted.toString());
      resize(400, 700);
      expect(zoomTransform(svg).toString()).not.toBe(fitted.toString());
    },
  );

  it("only offers Reset above 1x and resets on a blank phone double tap", async () => {
    mockViewport(false, true);
    localStorage.setItem("heed.phoneTab", "radar");
    const { svg, scale, radar } = await open();
    const reset = () => radar.queryByRole("button", { name: "Reset" });
    expect(reset()).toBeNull();
    vi.spyOn(performance, "now").mockReturnValue(0);
    const pinch = radarZoomGesture(svg, "pinch", {
      x: CENTER.x + 50,
      y: CENTER.y - 20,
    });
    pinch.scale(1.1);
    pinch.scale(1.7);
    expect(scale()).toBeGreaterThan(1);
    pinch.end();
    await waitFor(() => expect(reset()).toBeTruthy());
    doubleTapEmpty(svg, empty);
    await waitFor(() => expect(scale()).toBe(1));
    expect(reset()).toBeNull();
  });

  it("lets a pan take over a cell still being fitted", async () => {
    mockViewport(true);
    const { svg, resize } = await open();
    vi.spyOn(performance, "now").mockReturnValue(100);
    const frame = vi.spyOn(window, "requestAnimationFrame");
    frame.mockReturnValue(1);
    doubleTapEmpty(svg, empty);
    act(() => frame.mock.calls.forEach(([run]) => run(150)));
    expect(zoomTransform(svg).k).toBeGreaterThan(1);
    drag(svg, "mouse", true);
    const panned = zoomTransform(svg).toString();
    frame.mockClear();
    resize(760, 700);
    act(() => frame.mock.calls.forEach(([run]) => run(1000)));
    expect(zoomTransform(svg).toString()).toBe(panned);
  });

  it("zooms to a cell from the text line", async () => {
    const { scale, caption, radar } = await open();
    await sendCommand("zoom into zupaflow this week");
    expect(scale()).toBeGreaterThanOrEqual(2);
    expect(caption()!.textContent).toContain("Zupaflow · This week");
    expect(radar.getByText("This week in focus.")).toBeTruthy();
    // Back to 1× before the focus moves.
    const out = radar.getByRole("button", { name: "Zoom out" });
    while (scale() > 1) {
      fireEvent.click(out);
      expect(radar.getByText("This week in focus.")).toBeTruthy();
    }
    fireEvent.click(out);
    expect(radar.getByText("Today in focus.")).toBeTruthy();
  });
});

it("uses the keyboard and buttons to magnify the focused band and leave a goal", async () => {
  // Later holds an item, so it has a Time bands control.
  await openWorkspace(undefined, {
    ...snapshot,
    items: [
      ...snapshot.items,
      {
        ...goal,
        id: "later-item",
        title: "Later work",
        progress: { done: 0, total: 0 },
        scheduled_on: "2024-05-20",
      },
    ],
  });
  const region = screen.getByRole("region", { name: "Attention field" });
  const radar = within(region);
  const svg = region.querySelector("svg.radar-svg")!;
  const out = radar.getByRole<HTMLButtonElement>("button", {
    name: "Zoom out",
  });
  const plus = radar.getByRole<HTMLButtonElement>("button", {
    name: "Zoom in",
  });
  expect(out.disabled).toBe(true);
  fireEvent.keyDown(window, { key: "+" });
  expect(radar.getByText("Today in focus.")).toBeTruthy();
  expect(zoomTransform(svg).apply([CENTER.x, CENTER.y])).toEqual([
    CENTER.x,
    CENTER.y,
  ]);
  expect(zoomTransform(svg).k).toBeCloseTo(1.5);
  for (let press = 0; press < 6; press++) fireEvent.click(plus);
  expect(zoomTransform(svg).k).toBe(16);
  expect(plus.disabled).toBe(true);
  fireEvent.click(out);
  expect(zoomTransform(svg).k).toBeCloseTo(16 / 1.5);
  for (let press = 0; press < 6; press++) fireEvent.click(out);
  expect(zoomTransform(svg).k).toBe(1);
  expect(radar.getByText("Today in focus.")).toBeTruthy();

  const later = radar.getByRole("button", { name: "Later" });
  fireEvent.click(later);
  expect(later.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(plus);
  expect(zoomTransform(svg).k).toBeCloseTo(1.5);
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  fireEvent.click(out);
  expect(radar.getByText("Later in focus.")).toBeTruthy();
  expect(zoomTransform(svg).k).toBe(1);
  fireEvent.keyDown(window, { key: "-" });
  expect(radar.getByText("This week in focus.")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Home" });
  expect(out.disabled).toBe(true);
});

it("pans at magnification and restores rotation drag at 1×", async () => {
  mockViewport(true, true);
  keepEmptySlices(...rotationProjects.map(({ id }) => id));
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    projects: rotationProjects,
  });
  const svg = container.querySelector("svg.radar-svg")!;
  const chart = svg.parentElement!;
  const angle = () => chart.style.getPropertyValue("--radar-rotation");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  const initial = zoomTransform(svg);
  expect(initial.k).toBeGreaterThan(1);

  const from = rotationPointer("mouse", 0);
  const to = rotationPointer("mouse", 30);
  function mouse(
    type: "mouseDown" | "mouseMove" | "mouseUp",
    target: Element | Window,
    point: typeof from,
  ) {
    const event = createEvent[type](target, point);
    // d3 listens for movement and release on the event's window.
    Object.defineProperty(event, "view", { value: window });
    fireEvent(target, event);
  }
  fireEvent.pointerDown(svg, from);
  mouse("mouseDown", svg, from);
  fireEvent.pointerMove(svg, to);
  mouse("mouseMove", window, to);
  fireEvent.pointerUp(svg, to);
  mouse("mouseUp", window, to);
  expect(zoomTransform(svg).k).toBe(initial.k);
  expect(zoomTransform(svg).y).toBeGreaterThan(initial.y);
  expect(angle()).toBe("0deg");

  fireEvent.keyDown(window, { key: "-" });
  expect(zoomTransform(svg).k).toBe(1);
  rotationEvent(svg, "pointerDown", "mouse", 0, 0);
  rotationEvent(svg, "pointerMove", "mouse", 30, 200);
  rotationEvent(svg, "pointerUp", "mouse", 30, 350);
  expect(parseFloat(angle())).toBeCloseTo(radarGrid().angleOf(1));
});

it("projects the rings and mounted bubbles at fractional focus during an animated turn", async () => {
  mockViewport(true);
  // This week holds an item, so it has a Time bands control.
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    items: [
      ...snapshot.items,
      {
        ...tomorrow,
        id: "week-item",
        title: "Week work",
        parent_id: null,
        depth: 1,
      },
    ],
  });
  vi.spyOn(performance, "now").mockReturnValue(100);
  const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  const field = screen.getByRole("region", { name: "Attention field" });
  const today = container.querySelector<SVGCircleElement>(
    '.radar-band[data-band="today"]',
  )!;
  const bubble = within(field).getByRole("button", { name: goal.title });
  const initial = bubble.parentElement!.getAttribute("transform");
  fireEvent.click(within(field).getByRole("button", { name: "This week" }));

  act(() => frame.mock.lastCall![0](260));
  const halfway = 1 - 0.5 ** 3;
  expect(parseFloat(today.style.getPropertyValue("r"))).toBeCloseTo(
    radarEdges(halfway)[1],
  );
  expect(Number(bubble.parentElement!.style.opacity)).toBeCloseTo(
    radarVisibility(0, halfway),
  );
  expect(bubble.parentElement!.getAttribute("transform")).toBe(initial);

  act(() => frame.mock.lastCall![0](420));
  expect(today.style.getPropertyValue("r")).toBe("");
  expect(Number(today.getAttribute("r"))).toBeCloseTo(radarEdges(1)[1]);
  expect(bubble.parentElement!.getAttribute("transform")).not.toBe(initial);
  expect(within(field).getByRole("button", { name: goal.title })).toBe(bubble);
});

it.each([false, true])(
  "hands focus from a ring tag too small to draw to its Time bands control (animated: %s)",
  async (animated) => {
    if (animated) mockViewport(true);
    mockRadarSize(500, 500);
    // At the top, where Today's tag sits.
    const item = {
      ...goal,
      priority: 1,
      progress: { done: 0, total: 0 },
      layout_pos: JSON.stringify({ radar: { angle: 0.5, radius: 0.78 } }),
    };
    // Every band holds items, so focusing Backlog compresses This week and
    // Today the most.
    const outer = [tomorrow.scheduled_on, "2024-05-20", null].flatMap(
      (scheduled_on, band) =>
        [0, 1, 2].map((index) => ({
          ...goal,
          id: `outer-${band}-${index}`,
          title: `Outer ${band}.${index}`,
          priority: 3,
          progress: { done: 0, total: 0 },
          scheduled_on,
          layout_pos: JSON.stringify({
            radar: { angle: 0.2 + 0.3 * index, radius: 0.5 },
          }),
        })),
    );
    await openWorkspace(undefined, {
      ...snapshot,
      items: [item, ...outer],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const week = radar.getByRole("button", { name: "This week" });
    const today = radar.getByRole("button", { name: "Today" });
    const bubble = radar.getByRole("button", { name: item.title });
    const initial = radarBubbleGeometry(bubble);
    expect(week.style.display).toBe("");
    week.focus();

    vi.spyOn(performance, "now").mockReturnValue(100);
    const frame = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    fireEvent.click(radar.getByRole("button", { name: "Backlog" }));
    if (animated) {
      // Through the turn the bubble keeps its slot.
      act(() => frame.mock.lastCall![0](260));
      expect(radarBubbleGeometry(bubble)).toEqual(initial);
      act(() => frame.mock.lastCall![0](420));
    }

    // Packed again in the compressed Today, smaller and inside it.
    const compressed = radarBubbleGeometry(bubble);
    const disc = bandBounds("today", radarEdges(3));
    expect(compressed.radius).toBeLessThan(initial.radius);
    expect(
      Math.hypot(compressed.x - CENTER.x, compressed.y - CENTER.y) +
        compressed.radius,
    ).toBeLessThanOrEqual(disc.outer + 1e-6);
    const [, , viewWidth] = document
      .querySelector(".radar-svg")!
      .getAttribute("viewBox")!
      .split(" ")
      .map(Number);
    // The Today disc keeps room for its tag, which stays.
    expect(disc.outer * (500 / viewWidth)).toBeGreaterThanOrEqual(
      RING_PILL_MIN_BAND,
    );
    expect(today.style.display).toBe("");
    // This week is now thinner than its tag and 3 px either side: the Time
    // bands control stands in for it and takes the keyboard focus.
    const thin = bandBounds("this-week", radarEdges(3));
    expect((thin.outer - thin.inner) * (500 / viewWidth)).toBeLessThan(
      RING_PILL_MIN_BAND,
    );
    expect(week.style.display).toBe("none");
    const fallback = within(
      radar.getByRole("group", { name: "Time bands" }),
    ).getByRole("button", { name: "This week" });
    expect(fallback).toBe(document.activeElement);
    expect(radar.getByRole("button", { name: "This week" })).toBe(fallback);
    expect(screen.getByText("Focused: Backlog")).toBeTruthy();

    // Focusing This week again widens it: its tag returns, with the focus.
    fireEvent.click(fallback);
    if (animated) act(() => frame.mock.lastCall![0](420));
    expect(
      radar.getByRole("button", { name: "This week", pressed: true }),
    ).toBe(week);
    expect(week.style.display).toBe("");
    expect(document.activeElement).toBe(week);

    fireEvent.click(today);
    if (animated) act(() => frame.mock.lastCall![0](420));
    expect(radar.getByRole("button", { name: "Today", pressed: true })).toBe(
      today,
    );
    expect(radarBubbleGeometry(bubble)).toEqual(initial);
    expect(screen.getByText("Focused: Today").hidden).toBe(true);
  },
);

it("keeps every shown ring tag clear of the bubbles at each focus, the focused one emphasised", async () => {
  mockViewport(true);
  mockRadarSize(800, 700);
  const item = {
    ...goal,
    priority: 1,
    progress: { done: 0, total: 0 },
    scheduled_on: tomorrow.scheduled_on,
    // Just clockwise of the top, where the slice is centred.
    layout_pos: '{"radar":{"angle":0.585,"radius":0.5}}',
  };
  // Every band holds an item, far from the top, so each has a shortcut to
  // focus it by (an empty band has none).
  const others = [
    ["today", "2024-04-03"],
    ["later", "2024-05-20"],
    ["backlog", null],
  ].map(([band, scheduled_on]) => ({
    ...item,
    id: `other-${band}`,
    title: `Other ${band}`,
    scheduled_on,
    layout_pos: '{"radar":{"angle":0.1,"radius":0.5}}',
  }));
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    items: [item, ...others],
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  const bubble = radar.getByRole("button", { name: item.title });
  const tags = () =>
    [...container.querySelectorAll<SVGGElement>(".radar-band-label")].filter(
      (tag) => tag.style.display !== "none",
    );
  // The Time bands controls, hidden while every tag is drawn.
  const controls = () => [
    ...container.querySelectorAll<HTMLButtonElement>(
      ".radar-band-controls button",
    ),
  ];
  for (const band of RADAR_BANDS) {
    fireEvent.click(
      controls().find((control) => control.dataset.band === band)!,
    );
    const { x, y, radius } = radarBubbleGeometry(bubble);
    for (const tag of tags()) {
      const [tx, ty] = tag
        .getAttribute("transform")!
        .slice("translate(".length, -1)
        .split(",")
        .map(Number);
      const pill = tag.querySelector("rect")!;
      const left = tx + Number(pill.getAttribute("x"));
      const top = ty + Number(pill.getAttribute("y"));
      const gap = Math.hypot(
        Math.max(0, left - x, x - left - Number(pill.getAttribute("width"))),
        Math.max(0, top - y, y - top - Number(pill.getAttribute("height"))),
      );
      expect(gap).toBeGreaterThanOrEqual(radius);
    }
    // The focused band's tag, when drawn, is the emphasised one.
    for (const tag of tags())
      expect(tag.hasAttribute("data-focused")).toBe(tag.dataset.band === band);
    // A tag not drawn has its Time bands control instead.
    for (const control of controls())
      expect(control.hidden).toBe(
        tags().some((tag) => tag.dataset.band === control.dataset.band),
      );
  }
});

it("keeps the fitted drawing centred, and unmoved, whichever band is in focus", async () => {
  mockRadarSize(980, 560);
  const delivery = { ...project, id: "delivery", name: "Delivery", sort: 1 };
  const design = { ...project, id: "design", name: "Design", sort: 2 };
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, delivery, design],
    // Every band holds items, so each has a shortcut and their tags differ
    // by focus.
    items: [
      goal,
      {
        ...goal,
        id: "week",
        title: "Week",
        scheduled_on: tomorrow.scheduled_on,
      },
      {
        ...goal,
        id: "later",
        title: "Later on",
        project_id: "design",
        scheduled_on: "2024-05-20",
      },
      {
        ...goal,
        id: "backlog",
        title: "Someday",
        project_id: "delivery",
        scheduled_on: null,
      },
    ],
  });
  const svg = container.querySelector<SVGSVGElement>(".radar-svg")!;
  // The Time bands controls and the focus caption sit in the toolbar under
  // the drawing, never above it, so showing them cannot move it.
  const controls = container.querySelector(".radar-band-controls")!;
  expect(controls.closest(".radar-footer")).not.toBeNull();
  /** Space above and below the globe and its rim labels, in CSS pixels. */
  const margins = () => {
    const [x, y, width, height] = svg
      .getAttribute("viewBox")!
      .split(" ")
      .map(Number);
    const scale = 560 / height;
    let top = CENTER.y - RADAR_RADIUS;
    let bottom = CENTER.y + RADAR_RADIUS;
    for (const rim of container.querySelectorAll(
      ".radar-project-rim > g[transform]",
    )) {
      const [, labelY] = rim
        .getAttribute("transform")!
        .slice("translate(".length, -1)
        .split(",")
        .map(Number);
      top = Math.min(top, labelY - RIM_LABEL.badgeHeight / 2 / scale);
      bottom = Math.max(bottom, labelY + RIM_LABEL.badgeHeight / 2 / scale);
    }
    return {
      viewBox: [x, y, width, height],
      top: (top - y) * scale,
      bottom: (y + height - bottom) * scale,
    };
  };
  const rest = margins();
  expect(Math.abs(rest.top - rest.bottom)).toBeLessThan(2);
  for (const band of RADAR_BANDS) {
    fireEvent.click(
      [...controls.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => button.dataset.band === band,
      )!,
    );
    const focused = margins();
    expect(focused).toEqual(rest);
    const caption = container.querySelector<HTMLElement>(
      ".radar-focus-caption",
    )!;
    expect(caption.textContent).toBe(`Focused: ${RADAR_LABELS[band]}`);
    expect(caption.hidden).toBe(band === "today");
  }
});

it("offers a registered Dependencies lens for the focused goal", async () => {
  const dependencies: Lens = {
    id: "dependencies",
    label: "Dependencies",
    component: ({ goalId }) => <p>Dependencies for {goalId}</p>,
  };
  await openWorkspace([lensRegistry[0], dependencies]);
  expect(screen.queryByRole("tab", { name: "Dependencies" })).toBeNull();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  fireEvent.click(radar.getByRole("button", { name: "Dependencies" }));
  expect(screen.getByText("Dependencies for goal")).toBeTruthy();
});

it.each(["Radar", "selection"])(
  "returns to where it was opened with touch controls after opening Dependencies from %s",
  async (entry) => {
    mockViewport(false);
    await openWorkspace();
    if (entry === "Radar") openGraph();
    else {
      fireEvent.click(
        selectItem(goal.title).getByRole("button", {
          name: "Open dependency graph",
        }),
      );
    }
    expect(
      screen.getByRole("region", {
        name: `Dependency graph for ${goal.title}`,
      }),
    ).toBeTruthy();

    fireEvent.click(menuAction("Back to Radar"));

    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    // From the overview it goes back there, not into the goal.
    expect(
      radar.getByRole("button", {
        name: entry === "Radar" ? child.title : goal.title,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Dependencies" })).toBeNull();
  },
);

it.each([false, true])(
  "carries Radar's completed ghost visibility (%s) into Dependencies",
  async (showGhosts) => {
    const finished = {
      ...child,
      id: "finished",
      title: "Trace checkout errors",
      status: "done" as const,
      completed_at: "2024-04-03T11:00:00Z",
    };
    const external = {
      ...finished,
      id: "external",
      parent_id: null,
      depth: 1,
      title: "Confirm vendor capacity",
    };
    await openWorkspace(undefined, {
      ...snapshot,
      items: [...snapshot.items, finished, external],
      dependencies: [
        { item_id: child.id, blocked_by_id: finished.id },
        { item_id: tomorrow.id, blocked_by_id: external.id },
        { item_id: tomorrow.id, blocked_by_id: child.id },
      ],
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    if (!showGhosts) {
      fireEvent.click(menuAction("Show finished items"));
    }
    fireEvent.click(radar.getByRole("button", { name: goal.title }));
    fireEvent.click(radar.getByRole("button", { name: "Dependencies" }));
    const graph = within(
      screen.getByRole("region", {
        name: `Dependency graph for ${goal.title}`,
      }),
    );

    expect(graph.getByText(child.title)).toBeTruthy();
    expect(graph.getByText(tomorrow.title)).toBeTruthy();
    expect(
      graph.getByRole("button", {
        name: `${child.title} blocks ${tomorrow.title}`,
      }),
    ).toBeTruthy();
    expect(Boolean(graph.queryByText(finished.title))).toBe(showGhosts);
    expect(Boolean(graph.queryByText(external.title))).toBe(showGhosts);
    for (const [blocker, blocked] of [
      [finished, child],
      [external, tomorrow],
    ]) {
      expect(
        Boolean(
          graph.queryByRole("button", {
            name: `${blocker.title} blocks ${blocked.title}`,
          }),
        ),
      ).toBe(showGhosts);
    }
  },
);

it("opens the goal graph from the selection and highlights the leading blocker", async () => {
  const upstream = {
    ...goal,
    id: "vendor",
    title: "Confirm vendor capacity",
    status: "active" as const,
    agent_name: "Vendor agent",
    last_heartbeat_at: "2024-04-03T11:55:00Z",
  };
  await openWorkspace(undefined, {
    ...snapshot,
    items: [...snapshot.items, upstream],
    dependencies: [
      { item_id: child.id, blocked_by_id: upstream.id },
      { item_id: tomorrow.id, blocked_by_id: child.id },
    ],
  });
  const summary = selectItem(goal.title);
  fireEvent.click(
    summary.getByRole("button", { name: "Open dependency graph" }),
  );
  const graph = within(
    screen.getByRole("region", { name: `Dependency graph for ${goal.title}` }),
  );
  const vendor = graph.getByRole("button", {
    name: /Confirm vendor capacity.*Live.*Vendor agent.*External.*Blocks 2 items/,
  });
  expect(vendor.parentElement?.dataset.blocker).toBe("true");
  expect(vendor.parentElement?.dataset.external).toBe("true");
  expect(
    graph.getByRole("button", { name: /Review retry policy.*Needs input/ })
      .parentElement?.dataset.blocker,
  ).toBe("false");
  fireEvent.click(vendor);
  expect(vendor.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("region", { name: "Dependencies" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Change goal" }));
  expect(screen.getByText("Pick a goal to see its dependencies.")).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole("region", { name: "Dependencies" })).getByRole(
      "button",
      { name: goal.title },
    ),
  );
  expect(
    screen.getByRole("region", { name: `Dependency graph for ${goal.title}` }),
  ).toBeTruthy();
});

it("saves node drags, removes selected edges, and shows server cycle errors inline", async () => {
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  fireEvent.click(radar.getByRole("button", { name: "Dependencies" }));
  const lens = within(screen.getByRole("region", { name: "Dependencies" }));
  const graph = within(
    lens.getByRole("region", { name: `Dependency graph for ${goal.title}` }),
  );
  const socket = TestSocket.current;
  const handle = graph.getByRole("button", {
    name: `Connect ${child.title} as a blocker`,
  });
  const target = graph.getByRole("button", {
    name: new RegExp(`^${tomorrow.title}\\s*Queued$`),
  });
  const hitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  const pointer = {
    pointerId: 1,
    pointerType: "mouse",
    button: 0,
    clientY: 100,
  };
  try {
    fireEvent.pointerDown(handle, { ...pointer, clientX: 50 });
    fireEvent.pointerMove(handle, { ...pointer, clientX: 200 });
    expect(socket.send).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { ...pointer, clientX: 200 });
  } finally {
    if (hitTest) Object.defineProperty(document, "elementFromPoint", hitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }

  const dependency = { item_id: tomorrow.id, blocked_by_id: child.id };
  expect(socket.latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { ...dependency, action: "add" },
  });
  socket.receive({ type: "DEPENDENCY_ADD", seq: 2, dependency });
  socket.receive({
    type: "ACK",
    seq: 3,
    requestId: socket.latestRequest().requestId,
  });
  const connection = graph.getByRole("button", {
    name: `${child.title} blocks ${tomorrow.title}`,
  });
  await waitFor(() => expect(handle).toHaveProperty("disabled", false));

  fireEvent.click(
    graph.getByRole("button", {
      name: `Connect ${tomorrow.title} as a blocker`,
    }),
  );
  fireEvent.click(
    graph.getByRole("button", {
      name: new RegExp(`^${child.title}\\s*Needs input`),
    }),
  );
  expect(socket.latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { item_id: child.id, blocked_by_id: tomorrow.id, action: "add" },
  });
  socket.receive({
    type: "ERROR",
    seq: 4,
    requestId: socket.latestRequest().requestId,
    error: {
      code: "invalid_input",
      message: "Dependency would create a cycle.",
    },
  });
  expect((await lens.findByRole("alert")).textContent).toBe(
    "Dependency would create a cycle.",
  );
  expect(screen.getAllByRole("alert")).toHaveLength(1);

  fireEvent.click(connection);
  fireEvent.click(lens.getByRole("button", { name: "Remove dependency" }));
  expect(socket.latestRequest()).toMatchObject({
    type: "SET_DEPENDENCY",
    input: { ...dependency, action: "remove" },
  });
  socket.receive({ type: "DEPENDENCY_REMOVE", seq: 5, dependency });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 6,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(
    graph.queryByRole("button", {
      name: `${child.title} blocks ${tomorrow.title}`,
    }),
  ).toBeNull();
  expect(lens.queryByRole("alert")).toBeNull();
});

it.each([
  "Escape",
  "Escape outside the graph",
  "pointer cancel",
  "lost pointer capture",
])(
  "clears a connection drag on %s and ignores its release and click",
  async (cancel) => {
    await openWorkspace();
    openGraph();
    const graph = screen.getByRole("region", {
      name: `Dependency graph for ${goal.title}`,
    });
    const handle = within(graph).getByRole("button", {
      name: `Connect ${child.title} as a blocker`,
    });
    const target = within(graph).getByRole("button", {
      name: new RegExp(`^${tomorrow.title}`),
    });
    const hitTest = Object.getOwnPropertyDescriptor(
      document,
      "elementFromPoint",
    );
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => target,
    });
    const pointer = { pointerId: 1, button: 0, clientY: 100 };
    try {
      fireEvent.pointerDown(handle, { ...pointer, clientX: 50 });
      fireEvent.pointerMove(handle, { ...pointer, clientX: 200 });
      expect(graph.querySelector(".dependency-preview")).toBeTruthy();
      if (cancel === "Escape") fireEvent.keyDown(handle, { key: "Escape" });
      else if (cancel === "Escape outside the graph")
        fireEvent.keyDown(document.body, { key: "Escape" });
      else if (cancel === "pointer cancel")
        fireEvent.pointerCancel(handle, pointer);
      else fireEvent.lostPointerCapture(handle, pointer);
      expect(graph.querySelector(".dependency-preview")).toBeNull();
      fireEvent.pointerUp(handle, { ...pointer, clientX: 200 });
      fireEvent.click(handle, { detail: 1 });
      expect(handle.getAttribute("aria-pressed")).toBe("false");
      expect(TestSocket.current.send).not.toHaveBeenCalled();

      fireEvent.pointerDown(handle, { ...pointer, clientX: 50 });
      fireEvent.pointerUp(handle, { ...pointer, clientX: 50 });
      fireEvent.click(handle, { detail: 1 });
      expect(handle.getAttribute("aria-pressed")).toBe("true");
    } finally {
      if (hitTest) Object.defineProperty(document, "elementFromPoint", hitTest);
      else Reflect.deleteProperty(document, "elementFromPoint");
    }
  },
);

it.each([
  {
    action: "add",
    navigation: "switching lenses",
    navigateFirst: true,
    seq: 2,
  },
  {
    action: "remove",
    navigation: "changing goals",
    navigateFirst: true,
    seq: 3,
  },
  {
    action: "add",
    navigation: "switching lenses",
    navigateFirst: false,
    seq: 2,
  },
  {
    action: "add",
    navigation: "switching lenses",
    navigateFirst: true,
    seq: 2,
    disconnect: true,
  },
])(
  "keeps an $action failure visible when $navigation (navigate before reply: $navigateFirst, connection lost: $disconnect)",
  async ({ action, navigation, navigateFirst, seq, disconnect }) => {
    const nextGoal = { ...goal, id: "next-goal", title: "Incident response" };
    await openWorkspace(undefined, {
      ...snapshot,
      items: [...snapshot.items, nextGoal],
      dependencies: [{ item_id: tomorrow.id, blocked_by_id: child.id }],
    });
    openGraph();
    const pickGoal = (id: string) =>
      fireEvent.click(
        within(screen.getByRole("region", { name: "Dependencies" })).getByRole(
          "button",
          { name: id === goal.id ? goal.title : nextGoal.title },
        ),
      );
    const lens = within(screen.getByRole("region", { name: "Dependencies" }));
    const graph = within(
      lens.getByRole("region", { name: `Dependency graph for ${goal.title}` }),
    );
    if (action === "add") {
      fireEvent.click(
        graph.getByRole("button", {
          name: `Connect ${tomorrow.title} as a blocker`,
        }),
      );
      fireEvent.click(
        graph.getByRole("button", {
          name: new RegExp(child.title + "\\s*Needs input"),
        }),
      );
    } else {
      fireEvent.click(
        graph.getByRole("button", {
          name: `${child.title} blocks ${tomorrow.title}`,
        }),
      );
      fireEvent.click(lens.getByRole("button", { name: "Remove dependency" }));
    }
    const socket = TestSocket.current;
    const request = socket.latestRequest();
    expect(request).toMatchObject({
      type: "SET_DEPENDENCY",
      input: { action },
    });
    function navigate() {
      if (navigation === "changing goals") {
        fireEvent.click(lens.getByRole("button", { name: "Change goal" }));
        pickGoal(nextGoal.id);
      } else {
        switchLens("List");
      }
    }
    if (navigateFirst) navigate();
    const rejection =
      action === "add"
        ? "Dependency would create a cycle."
        : "The dependency could not be removed.";
    await act(async () => {
      if (disconnect) {
        socket.close();
        return;
      }
      socket.receive({
        type: "ERROR",
        seq,
        requestId: request.requestId,
        error: { code: "invalid_input", message: rejection },
      });
    });
    const message = disconnect
      ? "Connection lost while saving. Check the workspace after reconnecting."
      : rejection;
    if (!navigateFirst) {
      expect(lens.getByRole("alert").textContent).toBe(message);
      navigate();
    }
    const error = screen.getByRole("alert");
    expect(error.textContent).toBe(message);
    expect(error.closest(".error-banner")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

it("opens the selected child's goal when switching from List to Radar", async () => {
  await openWorkspace();
  switchLens("List");
  const list = within(screen.getByRole("region", { name: "List" }));
  fireEvent.click(list.getByRole("button", { name: new RegExp(child.title) }));
  switchLens("Radar");
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  expect(
    radar
      .getByRole("button", { name: child.title })
      .getAttribute("aria-pressed"),
  ).toBe("true");
});

function selectItem(title: string) {
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  // The item card replaces the lists; close it to pick another row.
  const close = stream.queryByRole("button", { name: "Clear selection" });
  if (close) fireEvent.click(close);
  fireEvent.click(stream.getByRole("button", { name: title }));
  return within(screen.getByRole("region", selectedRegion));
}

it("closes the item card with the dialogs' × control or Escape", async () => {
  await openWorkspace();
  const card = selectItem(goal.title);
  const close = card.getByRole("button", { name: "Clear selection" });
  // The same close control as every dialog (see Panel).
  expect(close.className).toBe("close-control");
  expect(close.textContent).toBe("×");
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("region", selectedRegion)).toBeNull(),
  );
});

it("edits the selected card title and clears the short radar title", async () => {
  const item = { ...goal, short_title: "Payments" };
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  const summary = selectItem(item.title);
  const socket = TestSocket.current;
  const sentBefore = socket.send.mock.calls.length;
  function edit(title: string) {
    fireEvent.click(summary.getByRole("button", { name: `Rename ${title}` }));
    return summary.getByRole<HTMLInputElement>("textbox", {
      name: "Item title",
    });
  }

  const input = edit(item.title);
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([
    0,
    item.title.length,
  ]);
  fireEvent.change(input, { target: { value: "Cancelled edit" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    summary.getByRole("button", { name: `Rename ${item.title}` }),
  );
  expect(socket.send).toHaveBeenCalledTimes(sentBefore);

  // Enter during IME composition only confirms the composed text.
  const composing = edit(item.title);
  fireEvent.keyDown(composing, { key: "Enter", isComposing: true });
  expect(document.activeElement).toBe(composing);
  fireEvent.keyDown(composing, { key: "Escape" });

  const empty = edit(item.title);
  fireEvent.change(empty, { target: { value: "  " } });
  fireEvent.keyDown(empty, { key: "Enter" });
  expect(socket.send).toHaveBeenCalledTimes(sentBefore);

  const rename = edit(item.title);
  fireEvent.change(rename, { target: { value: "Payment recovery" } });
  fireEvent.keyDown(rename, { key: "Enter" });
  // Enter leaves edit mode at once and the blur that follows saves nothing.
  fireEvent.blur(rename);
  expect(socket.send).toHaveBeenCalledTimes(sentBefore + 1);
  expect(rename.isConnected).toBe(false);
  expect(summary.queryByRole("textbox", { name: "Item title" })).toBeNull();
  expect(document.activeElement).not.toBe(rename);
  expect(document.activeElement).toBe(
    summary.getByRole("button", { name: "Rename Payment recovery" }),
  );
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: item.id, title: "Payment recovery" },
  });
  const field = within(screen.getByRole("region", { name: "Attention field" }));
  expect(field.queryByText("Payments")).toBeNull();
  expect(
    field.getByRole("button", { name: "Payment recovery", pressed: true }),
  ).toBeTruthy();

  const blur = edit("Payment recovery");
  fireEvent.change(blur, { target: { value: "Payment roadmap" } });
  fireEvent.blur(blur);
  expect(socket.send).toHaveBeenCalledTimes(sentBefore + 2);
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: item.id, title: "Payment roadmap" },
  });
});

it("reorders a Today parent on touch drop and keeps its children under it", async () => {
  const product = {
    ...project,
    id: "product",
    name: "Product",
    code: "PR",
    color: "blue",
  };
  const parent = { ...goal, project_id: product.id };
  const nested = { ...child, project_id: product.id, handoff: 0 } as const;
  const peer = { ...goal, id: "peer", title: "Tidy the inbox" };
  const fixed = {
    ...goal,
    id: "fixed",
    title: "Design review",
    time_type: "fixed",
    time_at: "2024-04-03T14:00:00Z",
  } as const;
  await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, product],
    items: [parent, nested, peer, fixed],
  });
  const today = screen.getByRole("region", { name: "Up next today" });
  const withinToday = within(today);
  const parentRow = withinToday.getByRole("button", { name: parent.title });
  const peerRow = withinToday.getByRole("button", { name: peer.title });
  const fixedRow = withinToday.getByRole("button", { name: fixed.title });
  const childRow = withinToday.getByRole("button", { name: nested.title });
  expect(parentRow.querySelector('[data-project="blue"]')?.textContent).toBe(
    "PR",
  );
  expect(childRow.querySelector('[data-project="blue"]')?.textContent).toBe(
    "PR",
  );
  expect(peerRow.querySelector("[data-project]")).toBeNull();
  expect(fixedRow.hasAttribute("aria-keyshortcuts")).toBe(false);
  expect(childRow.hasAttribute("aria-keyshortcuts")).toBe(false);

  const handle = withinToday.getByRole("button", {
    name: `Drag to reorder ${parent.title}`,
  });
  Object.defineProperty(handle, "setPointerCapture", { value: vi.fn() });
  const hitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => peerRow,
  });
  vi.spyOn(peerRow, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 40, 100, 40),
  );
  const socket = TestSocket.current;
  const sentBefore = socket.send.mock.calls.length;
  const pointer = {
    pointerId: 1,
    pointerType: "touch",
    button: 0,
    clientX: 50,
  };
  function drag() {
    fireEvent.pointerDown(handle, { ...pointer, clientY: 20 });
    fireEvent.pointerMove(handle, { ...pointer, clientY: 70 });
    expect(peerRow.closest("li")?.dataset.insert).toBe("after");
    expect(socket.send).toHaveBeenCalledTimes(sentBefore);
  }
  function drop() {
    fireEvent.pointerUp(handle, { ...pointer, clientY: 70 });
  }
  try {
    drag();
    fireEvent.keyDown(handle, { key: "Escape" });
    expect(peerRow.closest("li")?.dataset.insert).toBeUndefined();
    drop();
    expect(socket.send).toHaveBeenCalledTimes(sentBefore);

    drag();
    drop();
    expect(socket.send).toHaveBeenCalledTimes(sentBefore + 1);
    expect(socket.latestRequest()).toMatchObject({
      type: "REORDER_ITEMS",
      input: [
        { item_id: peer.id, sort_key: 0 },
        { item_id: parent.id, sort_key: 1 },
      ],
    });
    expect([...today.querySelectorAll(".attention-row")]).toEqual([
      fixedRow,
      peerRow,
      parentRow,
      childRow,
    ]);
    expect(parentRow.closest("li")?.contains(childRow)).toBe(true);
  } finally {
    if (hitTest) Object.defineProperty(document, "elementFromPoint", hitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

it("orders different days within This week by keyboard without rescheduling", async () => {
  const nextDay = { ...tomorrow, sort_key: 10 };
  const later = {
    ...goal,
    id: "later",
    title: "Prepare next release",
    scheduled_on: "2024-04-05",
    sort_key: 20,
  };
  await openWorkspace(undefined, {
    ...snapshot,
    items: [goal, child, nextDay, later],
  });
  const week = screen.getByRole("region", { name: "This week" });
  const first = within(week).getByRole("button", { name: nextDay.title });
  const second = within(week).getByRole("button", { name: later.title });
  expect([...week.querySelectorAll(".attention-row")]).toEqual([first, second]);
  second.focus();
  fireEvent.keyDown(second, { key: "ArrowUp", altKey: true });
  expect(TestSocket.current.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: later.id, sort_key: 9 },
  });
  expect([...week.querySelectorAll(".attention-row")]).toEqual([second, first]);
  expect(document.activeElement).toBe(second);

  const needs = within(screen.getByRole("region", { name: "Needs you" }));
  expect(
    needs
      .getByRole("button", { name: child.title })
      .hasAttribute("aria-keyshortcuts"),
  ).toBe(false);
  expect(needs.queryByRole("button", { name: /Drag to reorder/ })).toBeNull();
});

it("discloses activity and the latest shadow verdict in the mobile item card", async () => {
  mockViewport(false);
  const evidence = "  Test suite\n    12 passed\n";
  const baseEvent = { item_id: goal.id, at: goal.updated_at, actor: "Runner" };
  const completion: Event = {
    ...baseEvent,
    id: 2,
    kind: "status",
    detail: JSON.stringify({ new: "done", evidence }),
  };
  const verdict: Event = {
    ...baseEvent,
    id: 3,
    kind: "judged",
    detail: JSON.stringify({
      status_event_id: 2,
      model: "judge/example",
      criteria: [
        "Unit tests pass",
        "Load test passes",
        "Review is complete",
        "Docs published",
      ],
      probabilities: [0.7, 0.3, 0.51, null],
      evidence_supplied: true,
    }),
  };
  const older: Event = {
    ...verdict,
    id: 1,
    detail: verdict.detail!.replace("judge/example", "judge/older"),
  };
  const events = [verdict, completion, older];
  const judged = {
    ...goal,
    acceptance: "[]",
    status: "done",
    completed_at: completion.at,
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [judged, child] }, () =>
    Response.json(events),
  );
  fireEvent.click(menuAction("Done today 1"));
  const summary = selectItem(goal.title);
  const history = summary.getByText("History").closest("details")!;
  expect(history.open).toBe(false);
  fireEvent.click(summary.getByText("History"));
  expect(history.open).toBe(true);
  expect(
    summary.getByRole("region", { name: "Activity" }).closest("details"),
  ).toBe(history);
  // The History summary is the only heading: no "Activity" under it.
  expect(
    within(history).queryByRole("heading", { name: "Activity" }),
  ).toBeNull();
  const result = within(
    await summary.findByRole("region", { name: "Shadow verdict" }),
  );
  expect(result.getByText("judge/example · Evidence supplied")).toBeTruthy();
  for (const score of [
    "Likely met · 70%",
    "Likely not met · 30%",
    "Unclear · 51%",
    "Unclear · No probability",
  ]) {
    expect(result.getByText(score)).toBeTruthy();
  }
  expect(result.getByText(/Advisory only/)).toBeTruthy();
  expect(summary.queryByText(/judge\/older/)).toBeNull();
  const disclosure = summary.getByText("Evidence").closest("details")!;
  expect(disclosure.open).toBe(false);
  expect(disclosure.querySelector("pre")?.textContent).toBe(evidence);

  const agree = result.getByRole("button", { name: "Agree" });
  const disagree = result.getByRole("button", { name: "Disagree" });
  expect(agree.getAttribute("aria-pressed")).toBe("false");
  expect(disagree.getAttribute("aria-pressed")).toBe("false");
  const socket = TestSocket.current;
  let seq = 1;
  for (const [button, other, agrees] of [
    [agree, disagree, true],
    [disagree, agree, false],
  ] as const) {
    fireEvent.click(button);
    const input = { item_id: goal.id, judged_event_id: verdict.id, agrees };
    expect(socket.latestRequest()).toMatchObject({
      type: "JUDGE_FEEDBACK",
      input,
    });
    const feedback: Event = {
      ...baseEvent,
      id: seq + 3,
      kind: "judge_feedback",
      detail: JSON.stringify({ judged_event_id: verdict.id, agrees }),
    };
    events.unshift(feedback);
    socket.receive({ type: "EVENT_APPEND", seq: ++seq, event: feedback });
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: ++seq,
        requestId: socket.latestRequest().requestId,
      }),
    );
    await waitFor(() =>
      expect(button.getAttribute("aria-pressed")).toBe("true"),
    );
    expect(other.getAttribute("aria-pressed")).toBe("false");
  }
  socket.receive({
    type: "ITEM_UPSERT",
    seq: ++seq,
    item: {
      ...judged,
      acceptance: '["Docs published","Unit tests pass"]',
    },
  });
  expect(result.getByText("Judged against earlier criteria")).toBeTruthy();
  expect(result.getByText("Likely met · 70%")).toBeTruthy();
  const criteria = within(
    summary.getByRole("list", { name: "Acceptance criteria" }),
  );
  const currentDocs = criteria.getByText("Docs published").closest("li")!;
  expect(within(currentDocs).queryByText(/%|No probability/)).toBeNull();
});

it("shows optional judging by command and refreshes counts and agreement as verdicts arrive", async () => {
  let agreement = { verdicts: 0, reviewed: 0, agreed: 0 };
  await openWorkspace(undefined, snapshot, (path) =>
    Response.json(path === "/api/judge/agreement" ? agreement : []),
  );
  await sendCommand("shadow judge");
  const section = within(screen.getByRole("dialog", { name: "Shadow judge" }));
  expect(
    await section.findByText(/No verdicts yet.*optional.*host/),
  ).toBeTruthy();

  agreement = { verdicts: 3, reviewed: 0, agreed: 0 };
  const socket = TestSocket.current;
  const event = {
    item_id: goal.id,
    id: 2,
    at: goal.updated_at,
    actor: "Runner",
    detail: null,
  };
  socket.receive({
    type: "EVENT_APPEND",
    seq: 2,
    event: { ...event, kind: "judged" },
  });
  await section.findByText("Verdicts");
  expect(
    section.getAllByRole("definition").map((entry) => entry.textContent),
  ).toEqual(["3", "0", "—"]);

  agreement = { verdicts: 3, reviewed: 2, agreed: 1 };
  socket.receive({
    type: "EVENT_APPEND",
    seq: 3,
    event: { ...event, id: 3, kind: "judge_feedback" },
  });
  await section.findByText("50%");
  expect(
    section.getAllByRole("definition").map((entry) => entry.textContent),
  ).toEqual(["3", "2", "50%"]);
});

it("enforces the guidance limit and applies settings broadcasts to an open editor", async () => {
  await openWorkspace();
  await sendCommand("edit guidance");
  const editor = within(screen.getByRole("dialog", { name: "Guidance" }));
  const textarea = editor.getByLabelText("Instructions for your agents");
  expect(textarea.getAttribute("placeholder")).toContain(
    "Client launch work comes first.",
  );
  const save = editor.getByRole("button", {
    name: "Save guidance",
  }) as HTMLButtonElement;
  const socket = TestSocket.current;

  socket.receive({
    type: "SETTINGS_UPDATE",
    seq: 2,
    settings: {
      ...snapshot.settings,
      guidance: "Prioritize billing.",
      guidance_updated_at: "2024-04-03T12:00:00Z",
    },
  });
  expect((textarea as HTMLTextAreaElement).value).toBe("Prioritize billing.");
  expect(editor.getByText(/^Updated /)).toBeTruthy();

  fireEvent.change(textarea, { target: { value: "🌱".repeat(2001) } });
  expect(editor.getByText("2,001 / 2,000")).toBeTruthy();
  expect(save.disabled).toBe(true);
  fireEvent.submit(save.form!);
  expect(socket.send).not.toHaveBeenCalled();

  const text = "🌱".repeat(2000);
  fireEvent.change(textarea, { target: { value: text } });
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  expect(socket.latestRequest()).toMatchObject({
    type: "SET_GUIDANCE",
    input: { text },
  });
  socket.receive({
    type: "SETTINGS_UPDATE",
    seq: 3,
    settings: {
      ...snapshot.settings,
      guidance: text,
      guidance_updated_at: "2024-04-03T12:01:00Z",
    },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 4,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(editor.getByText("Guidance saved.")).toBeTruthy();
});

it("orders fixed, manual and priority work, and shows quiet time metadata", async () => {
  await openWorkspace();
  const titled = (title: string) => ({
    ...goal,
    id: title,
    title,
    progress: { done: 0, total: 0 },
  });
  TestSocket.current.receive({
    ...snapshot,
    seq: 2,
    items: [
      { ...titled("Low priority"), priority: 1 },
      {
        ...titled("Carried over"),
        priority: 9,
        scheduled_on: "2024-04-02",
        reopen_count: 1,
      },
      {
        ...titled("Manual"),
        sort_key: 2,
        time_type: "deadline",
        time_at: "2024-04-03T16:00:00Z",
      },
      {
        ...titled("Second meeting"),
        time_type: "fixed",
        time_at: "2024-04-03T12:00:00Z",
      },
      {
        ...titled("First meeting"),
        time_type: "fixed",
        time_at: "2024-04-03T08:00:00Z",
      },
    ],
  });
  const today = within(screen.getByRole("region", { name: "Up next today" }));
  expect(
    today
      .getAllByRole("button", { pressed: false })
      .map((row) => row.querySelector(".attention-title")?.textContent),
  ).toEqual([
    "First meeting",
    "Second meeting",
    "Manual",
    "Carried over",
    "Low priority",
  ]);
  expect(today.getByText("at 08:00")).toBeTruthy();
  expect(today.getByText("at 12:00")).toBeTruthy();
  // One day in Today is not rolled over, so it carries no age tag.
  expect(today.queryByText("1d")).toBeNull();
  expect(
    today
      .getByRole("button", { name: "Manual" })
      .querySelector(".attention-agent"),
  ).toBeNull();
  expect(today.getAllByText(/^at \d\d:\d\d$/)).toHaveLength(2);
});

it("searches and pages through history, then reopens an item with a reason", async () => {
  await openWorkspace();
  const history_at = "2024-04-02T12:00:00.000Z";
  const old = {
    ...goal,
    id: "old",
    title: "Old incident",
    status: "cancelled",
    history_at,
  };
  const older = { ...old, id: "older", title: "Older incident" };
  const cursor = `${history_at}|${old.id}`;
  const requests: URL[] = [];
  fetchSession.mockImplementation(async (url: string) => {
    const request = new URL(url, "https://heed.test");
    requests.push(request);
    return Response.json(
      request.searchParams.has("before")
        ? { items: [older], next_before: null }
        : { items: [old], next_before: cursor },
    );
  });
  fireEvent.click(menuAction("History"));
  await screen.findByText(old.title);
  fireEvent.change(screen.getByRole("searchbox", { name: "Search history" }), {
    target: { value: "incident" },
  });
  // The search filters as you type: there is no Search button.
  expect(screen.queryByRole("button", { name: "Search" })).toBeNull();
  await waitFor(() =>
    expect(requests.at(-1)!.searchParams.get("q")).toBe("incident"),
  );
  fireEvent.click(screen.getByRole("button", { name: project.name }));
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  await screen.findByText(older.title);
  expect(Object.fromEntries(requests.at(-1)!.searchParams)).toEqual({
    q: "incident",
    project: project.id,
    before: cursor,
  });

  const row = within(screen.getByText(older.title).closest("li")!);
  fireEvent.click(row.getByRole("button", { name: "Reopen" }));
  const submit = row.getByRole("button", { name: "Reopen item" });
  expect(submit.hasAttribute("disabled")).toBe(true);
  fireEvent.change(row.getByRole("textbox", { name: "Reason for reopening" }), {
    target: { value: "Follow-up requested" },
  });
  fireEvent.click(submit);
  expect(JSON.parse(TestSocket.current.send.mock.lastCall![0])).toMatchObject({
    type: "REOPEN_ITEM",
    input: { item_id: older.id, reason: "Follow-up requested" },
  });
  TestSocket.current.receive({
    type: "ITEM_UPSERT",
    seq: 2,
    item: { ...goal, id: older.id, title: older.title, reopen_count: 1 },
  });
  const history = within(
    screen.getByRole("dialog", { name: "Workspace history" }),
  );
  expect(history.queryByText(older.title)).toBeNull();
  expect(history.queryByRole("button", { name: "Back to stream" })).toBeNull();
  fireEvent.click(history.getByRole("button", { name: "Close" }));
  expect(
    within(screen.getByRole("region", { name: "Up next today" })).getByRole(
      "button",
      {
        name: older.title,
      },
    ),
  ).toBeTruthy();
});

it("selects Treemap tiles, zooms into parents and returns through their breadcrumbs", async () => {
  const finished = {
    ...child,
    id: "finished",
    title: "Shipped work",
    status: "done",
    completed_at: "2024-04-03T11:00:00Z",
  } as const;
  const parent = { ...goal, progress: { done: 1, total: 3 } };
  await openWorkspace(undefined, {
    ...snapshot,
    items: [parent, child, tomorrow, finished],
  });
  switchLens("Treemap");

  const lens = within(screen.getByRole("region", { name: "Treemap" }));
  const overview = lens.getByRole("button", { name: goal.title });
  expect(overview.getAttribute("aria-description")).toContain(
    "1 of 3 complete",
  );
  expect(
    overview.parentElement
      ?.querySelector(".treemap-rollup")
      ?.getAttribute("data-ring"),
  ).toBe("handoff");
  expect(
    lens
      .getByRole("button", { name: child.title })
      .parentElement?.getAttribute("data-ring"),
  ).toBe("handoff");

  fireEvent.click(overview);
  expect(overview.getAttribute("aria-pressed")).toBe("true");
  expect(
    within(screen.getByRole("region", selectedRegion)).getByRole("heading", {
      name: goal.title,
    }),
  ).toBeTruthy();
  expect(lens.getByRole("button", { name: project.name })).toBeTruthy();
  fireEvent.doubleClick(overview);

  const breadcrumb = within(
    lens.getByRole("navigation", { name: "Treemap breadcrumb" }),
  );
  expect(breadcrumb.getByText(goal.title).getAttribute("aria-current")).toBe(
    "location",
  );
  expect(lens.queryByRole("button", { name: goal.title })).toBeNull();
  expect(breadcrumb.getByRole("button", { name: project.name })).toBeTruthy();
  fireEvent.click(lens.getByRole("button", { name: child.title }));
  expect(
    lens
      .getByRole("button", { name: child.title })
      .getAttribute("aria-pressed"),
  ).toBe("true");

  const ghost = lens.getByRole("button", { name: finished.title });
  expect(ghost.parentElement?.getAttribute("data-ghost")).toBe("true");
  fireEvent.click(menuAction("Show finished items"));
  expect(lens.queryByRole("button", { name: finished.title })).toBeNull();
  fireEvent.click(breadcrumb.getByRole("button", { name: "All projects" }));
  expect(lens.getByRole("button", { name: project.name })).toBeTruthy();
  expect(
    lens
      .getByRole("button", { name: goal.title })
      .getAttribute("aria-description"),
  ).toContain("1 of 3 complete");
  const fill = lens
    .getByRole("button", { name: goal.title })
    .parentElement?.querySelector<HTMLElement>(
      ":scope > .treemap-progress > span",
    );
  expect(Number.parseFloat(fill?.style.width ?? "")).toBeCloseTo(100 / 3);
});

it("places top-level Board cards by project and Radar band with Stream ordering and markers", async () => {
  const product = { ...project, id: "product", name: "Product", sort: 1 };
  const hidden = {
    ...project,
    id: "hidden",
    name: "Hidden project",
    hidden: 1,
  } as const;
  const fixed = {
    ...goal,
    id: "fixed",
    title: "Architecture review",
    time_type: "fixed",
    time_at: "2024-04-03T14:00:00Z",
    priority: 1,
    progress: { done: 0, total: 0 },
  } as const;
  const marked = {
    ...goal,
    status: "active",
    scheduled_on: "2024-04-01",
    agent_name: "Build agent",
    last_heartbeat_at: "2024-04-03T11:58:00Z",
    handoff: 1,
    reopen_count: 1,
  } as const;
  const upcoming = {
    ...goal,
    id: "upcoming",
    title: "Publish release notes",
    project_id: product.id,
    scheduled_on: "2024-04-04",
  };
  const ghost = {
    ...goal,
    id: "completed",
    title: "Build export",
    status: "done",
    completed_band: "later",
    completed_at: "2024-04-03T11:00:00Z",
  } as const;
  const backlog = {
    ...goal,
    id: "backlog",
    title: "Review templates",
    scheduled_on: null,
  };
  await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, product, hidden],
    items: [marked, child, tomorrow, fixed, upcoming, ghost, backlog],
  });
  switchLens("Board");

  const board = within(
    screen.getByRole("table", { name: "Projects by time band" }),
  );
  expect(
    board.getAllByRole("columnheader").map((header) => header.textContent),
  ).toEqual(["Project", "Today", "This week", "Later", "Backlog"]);
  expect(
    board.getAllByRole("rowheader").map((header) => header.textContent),
  ).toEqual(["Inbox", "Product"]);
  const todayCell = within(
    board
      .getByRole("rowheader", { name: "Inbox" })
      .parentElement!.querySelector('[data-board-band="today"]')!,
  );
  expect(
    todayCell
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-pressed"))
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([fixed.title, goal.title]);
  for (const text of [
    "FIXED",
    "Build agent",
    "0/2 complete",
    "Handoff",
    "Reopened",
    "from Mon",
  ])
    expect(todayCell.getByText(text)).toBeTruthy();
  expect(todayCell.getByRole("img", { name: "Live" })).toBeTruthy();
  for (const [title, projectId, band] of [
    [upcoming.title, product.id, "this-week"],
    [ghost.title, project.id, "later"],
    [backlog.title, project.id, "backlog"],
  ]) {
    expect(
      board.getByRole("button", { name: title }).closest("td")?.dataset,
    ).toMatchObject({ boardProject: projectId, boardBand: band });
  }
  expect(board.queryByRole("button", { name: child.title })).toBeNull();
  expect(board.queryByRole("button", { name: tomorrow.title })).toBeNull();
  fireEvent.click(todayCell.getByRole("button", { name: goal.title }));
  expect(
    todayCell
      .getByRole("button", { name: goal.title })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  selectItem(tomorrow.title);
  expect(screen.getByRole("heading", { name: tomorrow.title })).toBeTruthy();
  fireEvent.click(menuAction("Show finished items"));
  expect(board.queryByRole("button", { name: ghost.title })).toBeNull();
});

it("commits Board pointer drops through the workspace socket", async () => {
  const product = { ...project, id: "product", name: "Product", sort: 1 };
  const first = { ...goal, id: "first", title: "First", sort_key: 10 };
  const second = { ...goal, id: "second", title: "Second", sort_key: 20 };
  const moved = { ...goal, id: "moved", title: "Moved", sort_key: 30 };
  const active = {
    ...goal,
    id: "active",
    title: "Active",
    status: "active",
  } as const;
  await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, product],
    items: [first, second, moved, active],
  });
  switchLens("Board");
  const board = screen.getByRole("table", { name: "Projects by time band" });
  const cell = (projectId: string, band: string) =>
    board.querySelector(
      `[data-board-project="${projectId}"][data-board-band="${band}"]`,
    )!;
  const hitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  const socket = TestSocket.current;

  function drag(title: string, target: Element) {
    const handle = within(board).getByRole("button", { name: `Move ${title}` });
    Object.defineProperty(handle, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => target,
    });
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 40, 100, 40),
    );
    const pointer = {
      pointerId: 1,
      pointerType: "touch",
      button: 0,
      clientX: 50,
    };
    const sentBefore = socket.send.mock.calls.length;
    const press = createEvent.pointerDown(handle, { ...pointer, clientY: 100 });
    const movement = createEvent.pointerMove(handle, {
      ...pointer,
      clientY: 45,
    });
    Object.defineProperty(movement, "timeStamp", {
      value: press.timeStamp + 500,
    });
    fireEvent(handle, press);
    fireEvent(handle, movement);
    expect(socket.send).toHaveBeenCalledTimes(sentBefore);
    fireEvent.pointerUp(handle, { ...pointer, clientY: 45 });
  }

  try {
    drag(moved.title, board.querySelector('[data-board-card="second"]')!);
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: moved.id, sort_key: 15 },
    });
    drag(moved.title, cell(product.id, "today"));
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: moved.id, project: product.id },
    });
    drag(moved.title, cell(product.id, "this-week"));
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: moved.id, scheduled_on: "2024-04-04" },
    });
    drag(moved.title, cell(project.id, "backlog"));
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: moved.id, project: project.id, scheduled_on: null },
    });
    expect(
      cell(project.id, "backlog").contains(
        within(board).getByRole("button", { name: moved.title }),
      ),
    ).toBe(true);
    drag(active.title, cell(product.id, "later"));
    expect(socket.send).toHaveBeenCalledTimes(4);
    expect(screen.getByText(/Active can’t move to Later/)).toBeTruthy();
  } finally {
    if (hitTest) Object.defineProperty(document, "elementFromPoint", hitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

it("cancels a Board drag with Escape", async () => {
  await openWorkspace(undefined, { ...snapshot, items: [goal] });
  switchLens("Board");
  const board = screen.getByRole("table", { name: "Projects by time band" });
  const target = board.querySelector(
    `[data-board-project="${project.id}"][data-board-band="later"]`,
  )!;
  const hitTest = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => target,
  });
  try {
    const handle = within(board).getByRole("button", {
      name: `Move ${goal.title}`,
    });
    Object.defineProperty(handle, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    const pointer = { pointerId: 1, pointerType: "mouse", button: 0 };
    fireEvent.pointerDown(handle, { ...pointer, clientX: 50, clientY: 100 });
    fireEvent.pointerMove(handle, { ...pointer, clientX: 50, clientY: 45 });
    const escape = createEvent.keyDown(handle, { key: "Escape" });
    fireEvent(handle, escape);
    expect(escape.defaultPrevented).toBe(true);
    fireEvent.pointerUp(handle, { ...pointer, clientX: 50, clientY: 45 });
    expect(TestSocket.current.send).not.toHaveBeenCalled();
  } finally {
    if (hitTest) Object.defineProperty(document, "elementFromPoint", hitTest);
    else Reflect.deleteProperty(document, "elementFromPoint");
  }
});

function mockViewport(desktop: boolean, reducedMotion = false) {
  const media = Object.assign(new EventTarget(), { matches: desktop });
  vi.stubGlobal("matchMedia", (query: string) => {
    if (query === "(prefers-reduced-motion: reduce)")
      return Object.assign(new EventTarget(), { matches: reducedMotion });
    if (query === "(min-width: 1600px)")
      return Object.assign(new EventTarget(), { matches: false });
    expect(query).toBe("(min-width: 761px)");
    return media;
  });
  return (desktop: boolean) => {
    media.matches = desktop;
    act(() => media.dispatchEvent(new Event("change")));
  };
}

it("heads the desktop page with the headline beside the date and agent pill, and keeps it in the phone's list", async () => {
  const resize = mockViewport(true);
  await openWorkspace();
  const header = document.querySelector(".attention-header")!;
  const sentence = header.querySelector(":scope > .day-sentence")!;
  expect(sentence.querySelector("h1")).toBeTruthy();
  // Wordmark above, then the headline block and the meta on one row.
  expect([...header.children].map((child) => child.className)).toEqual([
    "wordmark-menu",
    "day-sentence",
    "attention-meta",
  ]);
  // The radar card is the field's first box, beside the rail.
  expect(
    document.querySelector(".attention-field")!.firstElementChild?.className,
  ).toBe("attention-lens");
  resize(false);
  expect(header.querySelector(".day-sentence")).toBeNull();
  expect(
    document.querySelector(".attention-field > .day-sentence h1"),
  ).toBeTruthy();
});

it("keeps the mobile Radar priority handle usable while the summary is visible", async () => {
  mockViewport(false);
  await openWorkspace();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  expect(screen.queryByRole("dialog")).toBeNull();
  const bubble = radar.getByRole("button", { name: tomorrow.title });
  fireEvent.click(bubble);
  expect(bubble.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByRole("dialog")).toBeNull();

  const priorityHandle = () =>
    radar.getByRole("slider", { name: `Priority for ${tomorrow.title}` });
  const handle = priorityHandle();
  const node = handle.parentElement!;
  Object.defineProperty(node.parentElement, "getScreenCTM", {
    value: () => null,
  });
  const translate = (element: Element) =>
    element.getAttribute("transform")!.slice(10, -1).split(",").map(Number);
  const [x, y] = translate(node);
  const [dx, dy] = translate(handle);
  const press = {
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    clientX: x + dx,
    clientY: y + dy,
  };
  const drag = { ...press, clientX: press.clientX + 40 };
  vi.useFakeTimers();
  try {
    fireEvent.pointerDown(handle, press);
    act(() => vi.advanceTimersByTime(450));
    fireEvent.pointerMove(handle, drag);
    fireEvent.pointerUp(handle, drag);
  } finally {
    vi.useRealTimers();
  }
  expect(TestSocket.current.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: tomorrow.id, priority: 10 },
  });

  expect(
    within(screen.getByRole("region", selectedRegion)).getByRole("heading", {
      name: tomorrow.title,
    }),
  ).toBeTruthy();
  expect(bubble.getAttribute("aria-pressed")).toBe("true");
  expect(priorityHandle()).toBeTruthy();
});

it("lets a second mobile Treemap tap zoom into the selected parent", async () => {
  mockViewport(false);
  await openWorkspace();
  switchLens("Treemap");
  const treemap = within(screen.getByRole("region", { name: "Treemap" }));
  const tile = treemap.getByRole("button", { name: goal.title });
  const breadcrumb = treemap.getByRole("navigation", {
    name: "Treemap breadcrumb",
  });
  function tap(timeStamp: number) {
    const event = new PointerEvent("click", {
      bubbles: true,
      cancelable: true,
      pointerType: "touch",
      detail: 1,
    });
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
    fireEvent(tile, event);
  }

  tap(100);
  expect(tile.getAttribute("aria-pressed")).toBe("true");
  expect(breadcrumb.querySelector("[aria-current]")?.textContent).toBe(
    "All projects",
  );
  expect(screen.queryByRole("dialog")).toBeNull();

  tap(250);
  expect(breadcrumb.querySelector("[aria-current]")?.textContent).toBe(
    goal.title,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    within(screen.getByRole("region", selectedRegion)).getByRole("heading", {
      name: goal.title,
    }),
  ).toBeTruthy();
});

it("opens the empty attention field directly after sign-in", async () => {
  localStorage.setItem("heed.lens", "board");
  await openWorkspace(undefined, { ...snapshot, items: [] });
  const field = screen.getByRole("region", { name: "Attention field" });
  // On a desktop the headline heads the page, in the header row.
  expect(
    within(screen.getByRole("banner")).getByRole("heading", {
      name: "Nothing needs you.",
    }),
  ).toBeTruthy();
  expect(field.querySelectorAll(".radar-band")).toHaveLength(4);
  expect(
    screen.getByRole("complementary", { name: "Day stream" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("textbox", { name: "Workspace command" }),
  ).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("tablist")).toBeNull();
  expect(document.querySelector("select, .board-card")).toBeNull();
});

it("adds and removes a selected item's link from the text line", async () => {
  await openWorkspace();
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  fireEvent.click(stream.getByRole("button", { name: goal.title }));
  const summary = within(screen.getByRole("region", selectedRegion));
  const socket = await openedSocket();
  const url = "https://github.com/acme/app/pull/317";
  await sendCommand(`link ${url}`);
  const add = socket.latestRequest();
  expect(add).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id, links: [{ url }] },
  });
  socket.receive({
    type: "ITEM_UPSERT",
    seq: snapshot.seq + 1,
    item: {
      ...goal,
      links: JSON.stringify([{ url, label: "PR #317", kind: "pr" }]),
    },
  });
  socket.receive({
    type: "ACK",
    seq: snapshot.seq + 2,
    requestId: add.requestId,
  });
  expect(
    summary.getByRole("link", { name: "PR #317" }).getAttribute("href"),
  ).toBe(url);
  await sendCommand("unlink PR #317");
  const remove = socket.latestRequest();
  expect(remove).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id, remove_link: "PR #317" },
  });
  socket.receive({ type: "ITEM_UPSERT", seq: snapshot.seq + 3, item: goal });
  socket.receive({
    type: "ACK",
    seq: snapshot.seq + 4,
    requestId: remove.requestId,
  });
  expect(summary.queryByRole("link", { name: "PR #317" })).toBeNull();
});

it("groups the day and shows an item summary that follows selection in both directions", async () => {
  const review = {
    ...child,
    note: "Check the backoff settings.",
    agent_name: "Build agent",
    acceptance: '["Retry test passes"]',
    links: JSON.stringify([
      {
        url: "https://example.test/retry",
        label: "example.test",
        kind: "link",
      },
    ]),
  };
  const running = {
    ...goal,
    id: "running",
    title: "Running tests",
    agent_name: "QA agent",
    status: "active" as const,
    last_heartbeat_at: "2024-04-03T11:59:00Z",
  };
  const done = {
    ...goal,
    id: "done",
    title: "Shipped parser",
    status: "done" as const,
    completed_at: "2024-04-03T11:15:00Z",
  };
  await openWorkspace(undefined, {
    ...snapshot,
    items: [goal, review, tomorrow, running, done],
  });
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  // Working items stay in Up next today, in Stream order.
  expect(
    stream.getAllByRole("heading").map((heading) => heading.textContent),
  ).toEqual([
    "Needs you · 1",
    "Up next today · 2",
    "This week · 1",
    "Done today · 1",
  ]);
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
    `Build agent is waiting for your review of ${review.title}.`,
  );
  expect(document.querySelector(".day-counts")?.textContent).toBe(
    "3 left today (1 needs you) · 1 done",
  );
  expect(
    within(stream.getByRole("region", { name: "Up next today" }))
      .getByText("QA agent · working now")
      .closest("[data-live]"),
  ).toBeTruthy();
  const row = stream.getByRole("button", { name: review.title });
  row.focus();
  expect(document.activeElement).toBe(row);
  fireEvent.click(row);
  const summary = within(screen.getByRole("region", selectedRegion));
  expect(summary.getByRole("heading", { name: review.title })).toBeTruthy();
  // Its question waits on the user: its agent is not working on it.
  expect(summary.getByText("Build agent · waiting for you")).toBeTruthy();
  expect(summary.getByText(review.note)).toBeTruthy();
  expect(summary.getByText("Retry test passes")).toBeTruthy();
  expect(summary.getByRole("link").getAttribute("href")).toBe(
    "https://example.test/retry",
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  const field = within(screen.getByRole("region", { name: "Attention field" }));
  expect(
    field.getByRole("button", { name: review.title, pressed: true }),
  ).toBeTruthy();
  fireEvent.click(field.getByRole("button", { name: tomorrow.title }));
  expect(
    within(stream.getByRole("region", selectedRegion)).getByRole("heading", {
      name: tomorrow.title,
    }),
  ).toBeTruthy();
});

it("shows each row's facts on its second line and the age tag on the right", async () => {
  const task = { ...goal, progress: { done: 0, total: 0 } };
  const billing = { ...project, id: "billing", name: "Billing" };
  const active = {
    status: "active",
    last_heartbeat_at: "2024-04-03T11:59:00Z",
  } as const;
  const parent = {
    ...task,
    title: "Rollout",
    progress: { done: 1, total: 3 },
  };
  const overdue = {
    ...task,
    id: "past",
    title: "Missed rollout",
    scheduled_on: "2024-03-31",
  };
  const blocked = {
    ...task,
    id: "blocked",
    title: "Missing access",
    status: "blocked",
    note: "The VPN token expired and IT has not issued a new one yet",
  } as const;
  const waits = {
    ...blocked,
    id: "waits",
    title: "Ship release",
    scheduled_on: "2024-04-05",
    note: null,
    blocked_by_reason_id: blocked.id,
  };
  await openWorkspace(undefined, {
    ...snapshot,
    settings: { ...snapshot.settings, timezone: "America/Los_Angeles" },
    projects: [project, billing],
    dependencies: [
      { item_id: waits.id, blocked_by_id: blocked.id },
      { item_id: overdue.id, blocked_by_id: blocked.id },
    ],
    items: [
      parent,
      overdue,
      blocked,
      waits,
      {
        ...task,
        ...active,
        id: "fixed",
        title: "Fixed sync",
        time_type: "fixed",
        time_at: "2024-04-04T00:00:00Z",
      },
      {
        ...task,
        ...active,
        id: "live",
        title: "Running tests",
        scheduled_on: "2024-04-01",
      },
      {
        ...task,
        id: "inherited",
        title: "Missed follow-up",
        parent_id: overdue.id,
        scheduled_on: null,
      },
      {
        ...task,
        id: "friday",
        title: "Friday prep",
        scheduled_on: "2024-04-05",
        progress: parent.progress,
      },
      { ...task, id: "untimed", title: "Tidy notes" },
      {
        ...task,
        id: "shipped",
        title: "Shipped parser",
        project_id: billing.id,
        status: "done",
        completed_at: "2024-04-03T11:00:00Z",
      },
    ],
  });
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  const row = (name: string) => stream.getByRole("button", { name });
  const sub = (name: string) =>
    row(name).querySelector(".attention-agent")?.textContent ?? null;
  const age = (name: string) =>
    row(name).closest("li")!.querySelector(":scope > div > .attention-age");

  expect(sub("Fixed sync")).toBe("Agent · working now · at 17:00");
  expect(sub("Running tests")).toBe("Agent · working now");
  expect(
    row("Running tests").querySelector(".agent-state[data-live]"),
  ).toBeTruthy();
  // Three days in Today: rolled over, with the age tag on the right.
  expect(age(overdue.title)?.textContent).toBe("3d");
  expect(age(overdue.title)?.getAttribute("title")).toBe("In Today for 3 days");
  // Two days is carried over but not rolled over. A nested row uses the
  // same predicate: this one inherits its parent's schedule.
  expect(age("Running tests")).toBeNull();
  expect(age("Missed follow-up")?.textContent).toBe("3d");
  // A block names its reason: the item it waits for, or the agent's note.
  expect(sub(waits.title)).toBe(
    "Fri · Blocked: waiting for Missing access · after: Missing access",
  );
  expect(sub(blocked.title)).toBe(
    "Blocked: The VPN token expired and IT has not issued a… · 2 items wait on this",
  );
  expect(sub("Friday prep")).toBe("1/3 done · Fri");
  expect(sub(parent.title)).toBe("1/3 done");
  expect(sub("Tidy notes")).toBeNull();
  expect(sub("Shipped parser")).toBe("done 04:00");
  expect(row("Shipped parser").hasAttribute("data-finished")).toBe(true);
  expect(within(row("Shipped parser")).getByTitle(billing.name)).toBeTruthy();
  expect(row("Tidy notes").hasAttribute("data-finished")).toBe(false);
});

it("shows only the selected completion's verdict as item updates and verdicts arrive", async () => {
  const criteria = ["Retry test passes"];
  const item = {
    ...goal,
    acceptance: JSON.stringify(criteria),
    status: "done" as const,
    completed_at: "2024-04-03T11:15:00.000Z",
  };
  const base = { item_id: item.id, actor: "Build agent" };
  const firstCompletion: Event = {
    ...base,
    id: 1,
    at: item.completed_at,
    kind: "status",
    detail: JSON.stringify({ new: "done" }),
  };
  const firstVerdict: Event = {
    ...base,
    id: 2,
    at: "2024-04-03T11:16:00.000Z",
    kind: "judged",
    detail: JSON.stringify({
      status_event_id: firstCompletion.id,
      model: "test/judge",
      criteria,
      probabilities: [0.8],
      evidence_supplied: true,
    }),
  };
  let activity: Response | Promise<Response> = Response.json([
    firstVerdict,
    firstCompletion,
  ]);
  const readActivity = vi.fn(() => activity);
  await openWorkspace(undefined, { ...snapshot, items: [item] }, readActivity);
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  const select = () =>
    fireEvent.click(stream.getByRole("button", { name: item.title }));
  select();
  const summary = () => within(screen.getByRole("region", selectedRegion));
  expect(await summary().findByText("Met")).toBeTruthy();

  const socket = TestSocket.current;
  const reopened = {
    ...item,
    status: "queued" as const,
    completed_at: null,
    reopen_count: 1,
  };
  socket.receive({ type: "ITEM_UPSERT", seq: 2, item: reopened });
  expect(summary().queryByText("Met")).toBeNull();

  const secondCompletion = {
    ...firstCompletion,
    id: 5,
    at: "2024-04-03T11:30:00.000Z",
  };
  const completedAgain = {
    ...reopened,
    status: "done" as const,
    completed_at: secondCompletion.at,
  };
  const history = [secondCompletion, firstVerdict, firstCompletion];
  let releaseRefresh!: () => void;
  activity = new Promise((resolve) => {
    releaseRefresh = () => resolve(Response.json(history));
  });
  socket.receive({ type: "ITEM_UPSERT", seq: 3, item: completedAgain });
  expect(readActivity).toHaveBeenCalledTimes(3);
  expect(summary().queryByText("Met")).toBeNull();

  await act(async () => releaseRefresh());
  expect(summary().queryByText("Met")).toBeNull();

  await act(async () => {
    fireEvent.click(summary().getByRole("button", { name: "Clear selection" }));
  });
  activity = Response.json(history);
  await act(async () => select());
  expect(readActivity).toHaveBeenCalledTimes(4);
  expect(summary().getByText(criteria[0])).toBeTruthy();
  expect(summary().queryByText("Met")).toBeNull();

  const secondVerdict = {
    ...firstVerdict,
    id: 6,
    at: "2024-04-03T11:31:00.000Z",
    detail: JSON.stringify({
      ...JSON.parse(firstVerdict.detail!),
      status_event_id: secondCompletion.id,
      probabilities: [0.2],
    }),
  };
  const lateFirstVerdict = {
    ...firstVerdict,
    id: 7,
    at: "2024-04-03T11:32:00.000Z",
  };
  activity = Response.json([lateFirstVerdict, secondVerdict, ...history]);
  socket.receive({ type: "EVENT_APPEND", seq: 4, event: lateFirstVerdict });
  expect(
    await summary().findByTitle("Shadow verdict: Likely not met"),
  ).toBeTruthy();

  socket.receive({
    type: "ITEM_UPSERT",
    seq: 5,
    item: { ...completedAgain, acceptance: '["Check the rollout"]' },
  });
  expect(summary().getByText("Check the rollout")).toBeTruthy();
  expect(summary().queryByTitle(/Shadow verdict/)).toBeNull();
});

it("reveals a collapsed descendant in the day list when its bubble is selected", async () => {
  const followup = { ...child, handoff: 0 as const };
  await openWorkspace(undefined, { ...snapshot, items: [goal, followup] });
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  fireEvent.click(
    stream.getByRole("button", { name: `Collapse ${goal.title}` }),
  );
  expect(stream.queryByRole("button", { name: followup.title })).toBeNull();
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  fireEvent.click(radar.getByRole("button", { name: followup.title }));
  // The card shows while it is selected; the list shows it again after.
  fireEvent.click(stream.getByRole("button", { name: "Clear selection" }));
  expect(stream.getByRole("button", { name: followup.title })).toBeTruthy();
});

it.each([
  ["visible", "suggestion"],
  ["visible", "typed reply"],
  ["hidden", "suggestion"],
  ["hidden", "typed reply"],
])("answers a %s item's handoff with a %s", async (visibility, method) => {
  const item = {
    ...goal,
    status: "blocked",
    handoff: 1,
    handoff_note: "Which rollout should we use?",
    handoff_options: '["Staging","Production"]',
    agent_name: "Release agent",
    hidden: visibility === "hidden" ? (1 as const) : (0 as const),
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  const card = { name: `Question about ${item.title}` };
  const row = { name: `Answer ${item.title}` };
  if (visibility === "hidden") {
    // A hidden item's question shows only on its card.
    expect(screen.queryByRole("group", row)).toBeNull();
    await sendCommand("hidden items");
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Hidden items" })).getByRole(
        "button",
        { name: item.title },
      ),
    );
  }
  const question = within(
    visibility === "hidden"
      ? screen.getByRole("group", card)
      : screen.getByRole("region", { name: "Needs you" }),
  );
  expect(question.getByText(/Release agent asks/)).toBeTruthy();
  expect(question.getByText(/Which rollout should we use\?/)).toBeTruthy();
  const text = method === "suggestion" ? "Staging" : "Use a canary first";
  if (method === "suggestion") {
    await answerAfterDelay(() =>
      fireEvent.click(question.getByRole("button", { name: text })),
    );
  } else {
    fireEvent.click(question.getByRole("button", { name: "Reply…" }));
    expect(commandInput().placeholder).toBe("Reply to Release agent…");
    expect(document.activeElement).toBe(commandInput());
    // The line names the question: who asked it, the project and the item.
    const context = document.querySelector(".command-reply-context")!;
    expect(context.textContent).toMatch(/^Replying to Release agent · /);
    expect(context.querySelector(".attention-project-badge")).toBeTruthy();
    expect(context.querySelector(".command-reply-title")!.textContent).toBe(
      item.title,
    );
    // The question being answered is outlined until it is sent.
    const replying = () =>
      document.querySelector(
        visibility === "hidden"
          ? ".item-card-question[data-replying]"
          : `[data-attention-item="${item.id}"][data-replying]`,
      );
    expect(replying()).toBeTruthy();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await sendCommand(text);
      expect(replying()).toBeNull();
      expect(document.querySelector(".command-reply-context")).toBeNull();
      expect(
        toastRegion().getByText(`Sending “${text}” to Release agent`),
      ).toBeTruthy();
      expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
      expect(question.queryByText(/Sending/)).toBeNull();
      expect(question.getByText("Queued")).toBeTruthy();
      expect(question.getByText(`“${text}”`)).toBeTruthy();
      expect(question.queryByRole("button", { name: "Reply…" })).toBeNull();
      expect(TestSocket.current.send).not.toHaveBeenCalled();
      await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    } finally {
      vi.useRealTimers();
    }
  }
  expect(question.queryByText("Queued")).toBeNull();
  expect(question.getByText("Awaiting confirmation")).toBeTruthy();
  expect(question.getByText(`“${text}”`)).toBeTruthy();
  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "ANSWER_HANDOFF",
    input: { item_id: item.id, text },
  });
  socket.receive({
    type: "ITEM_UPSERT",
    seq: 2,
    item: { ...item, status: "active", handoff: 0, handoff_answer: text },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 3,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(screen.queryByRole("group", card)).toBeNull();
  expect(screen.queryByRole("group", row)).toBeNull();
});

it("keeps the only handoff Undo when dismissing a previous command", async () => {
  const item = {
    ...goal,
    handoff: 1,
    agent_name: "ChatGPT",
    handoff_note: "Which repo?",
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  await sendCommand("what is blocked?");
  expect(chatCard()).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reply…" }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await sendCommand("The other repo");
    closeChat();
    expect(chatCard()).toBeNull();
    fireEvent.click(toastRegion().getByRole("button", { name: "Undo" }));
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(TestSocket.current.send).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("does not offer or silently consume another reply to a pending handoff", async () => {
  const item = {
    ...goal,
    handoff: 1,
    agent_name: "ChatGPT",
    handoff_note: "Which repo?",
    handoff_options: '["First repo"]',
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  const prompt = () =>
    screen.queryByRole("button", { name: "reply to ChatGPT" });
  expect(prompt()).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reply…" }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(screen.getByRole("button", { name: "First repo" }));
    expect(prompt()).toBeNull();
    await sendCommand("The other repo");
    expect(commandInput().value).toBe("The other repo");
    expect(chatCard()).toBeNull();
    fireEvent.click(toastRegion().getByRole("button", { name: "Undo" }));
    await sendCommand("The other repo");
    expect(prompt()).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(prompt()).toBeNull();
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "ANSWER_HANDOFF",
      input: { text: "The other repo" },
    });
  } finally {
    vi.useRealTimers();
  }
});

it("disambiguates the same short handoff title across projects on ACK", async () => {
  await openWorkspace(undefined, live041Snapshot);
  const item = live041Items.find(({ id }) => id === "handoff-goforex")!;
  const row = within(
    screen.getByRole("group", { name: `Answer ${item.title}` }),
  );
  fireEvent.click(row.getByRole("button", { name: "Reply…" }));
  expect(document.querySelector(".command-reply-title")?.textContent).toBe(
    "Client repo & builds",
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await sendCommand("Grant access");
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    const socket = TestSocket.current;
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...item, handoff: 0, handoff_answer: "Grant access" },
    });
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: 3,
        requestId: socket.latestRequest().requestId,
      }),
    );
    expect(
      toastRegion().getByText("Answered “Client repo & builds” (Goforex)."),
    ).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it("clears acknowledged answers without folding them into the next chat", async () => {
  const item = {
    ...goal,
    short_title: "  Client repo & builds  ",
    handoff: 1,
    agent_name: "Release agent",
    handoff_note: "Which rollout?",
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  fireEvent.click(screen.getByRole("button", { name: "Reply…" }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await sendCommand("Use a canary");
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    const socket = TestSocket.current;
    expect(socket.latestRequest()).toMatchObject({
      type: "ANSWER_HANDOFF",
      input: { text: "Use a canary" },
    });
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...item, handoff: 0, handoff_answer: "Use a canary" },
    });
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: 3,
        requestId: socket.latestRequest().requestId,
      }),
    );
    expect(
      toastRegion().getByText("Answered “Client repo & builds”."),
    ).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(toastRegion().queryByText(/^Answered/)).toBeNull();
    await sendCommand("what is blocked?");
    fireEvent.focus(commandInput());
    expect(screen.queryByText(/Use a canary/)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("takes a typed Needs you reply back from its single toast before it is sent", async () => {
  const item = {
    ...goal,
    status: "blocked",
    handoff: 1,
    handoff_note: "Which repo?",
    agent_name: "ChatGPT",
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  const needs = within(screen.getByRole("region", { name: "Needs you" }));
  fireEvent.click(needs.getByRole("button", { name: "Reply…" }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await sendCommand("The client one");
    expect(needs.getByText("Queued")).toBeTruthy();
    expect(needs.getByText("“The client one”")).toBeTruthy();
    fireEvent.click(toastRegion().getByRole("button", { name: "Undo" }));
    expect(needs.queryByText("Queued")).toBeNull();
    expect(needs.queryByText(/The client one/)).toBeNull();
    expect(toastRegion().queryByText(/Sending “The client one”/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
  } finally {
    vi.useRealTimers();
  }
  expect(TestSocket.current.send).not.toHaveBeenCalled();
  expect(needs.getByRole("button", { name: "Reply…" })).toBeTruthy();
});

it("keeps one selected question as visibility changes and removes it when terminal", async () => {
  const item = {
    ...goal,
    hidden: 1,
    handoff: 1,
    handoff_note: "Which rollout should we use?",
  } as const;
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  await sendCommand("hidden items");
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Hidden items" })).getByRole(
      "button",
      { name: item.title },
    ),
  );
  const question = { name: `Question about ${item.title}` };
  const socket = TestSocket.current;
  socket.receive({ type: "ITEM_UPSERT", seq: 2, item: { ...item, hidden: 0 } });
  expect(screen.getAllByRole("group", question)).toHaveLength(1);
  fireEvent.click(
    within(screen.getByRole("group", question)).getByRole("button", {
      name: "Reply…",
    }),
  );
  fireEvent.change(commandInput(), { target: { value: "Friday" } });
  socket.receive({
    type: "ITEM_UPSERT",
    seq: 3,
    item: { ...item, status: "cancelled" },
  });
  expect(screen.queryByRole("group", question)).toBeNull();
  expect(commandInput().value).toBe("");
  expect(socket.send).not.toHaveBeenCalled();
});

it("keeps the Add item prefix unsent until a title is entered, then confirms its date", async () => {
  await openWorkspace();
  fireEvent.click(menuAction("Add item…"));
  const input = commandInput();
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
  const socket = TestSocket.current;
  expect(input.value).toBe("add ");
  expect(send.disabled).toBe(true);
  fireEvent.change(input, { target: { value: "  ADD   " } });
  expect(send.disabled).toBe(true);
  await act(async () => {
    fireEvent.submit(input.form!);
  });
  expect(input.value).toBe("  ADD   ");
  expect(socket.send).not.toHaveBeenCalled();

  fireEvent.change(input, {
    target: { value: "add Check billing logs tomorrow" },
  });
  expect(send.disabled).toBe(false);
  await act(async () => {
    fireEvent.click(send);
  });
  expect(socket.latestRequest()).toMatchObject({
    type: "ADD_ITEM",
    input: {
      title: "Check billing logs",
      project: "inbox",
      scheduled_on: "2024-04-04",
    },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(
    await screen.findByText(
      "Added “Check billing logs” to Inbox for tomorrow (Thu).",
    ),
  ).toBeTruthy();
});

it("starts item creation without answering the open handoff in reply mode", async () => {
  const item = { ...goal, handoff: 1, agent_name: "Release agent" } as const;
  await openWorkspace(undefined, { ...snapshot, items: [item] });
  const question = screen.getByRole("group", {
    name: `Answer ${item.title}`,
  });
  fireEvent.click(within(question).getByRole("button", { name: "Reply…" }));
  expect(commandInput().placeholder).toBe("Reply to Release agent…");

  fireEvent.click(menuAction("Add item…"));
  expect(screen.queryByRole("button", { name: "Exit reply" })).toBeNull();
  expect(commandInput().value).toBe("add ");
  expect(document.activeElement).toBe(commandInput());
  await sendCommand("add Check billing logs");

  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "ADD_ITEM",
    input: { title: "Check billing logs" },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(question.isConnected).toBe(true);
});

it("names a typed move in plain words and undoes it with the old day", async () => {
  await openWorkspace();
  const socket = TestSocket.current;
  await sendCommand(`move ${goal.title} to tomorrow`);
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  const chat = await screen.findByRole("region", {
    name: "Command conversation",
  });
  expect(
    within(chat).getByText(
      /^Moved “Payment reliability” to tomorrow \((Sun|Mon|Tue|Wed|Thu|Fri|Sat)\)\.$/,
    ),
  ).toBeTruthy();
  fireEvent.click(within(chat).getByRole("button", { name: "Undo" }));
  expect(socket.latestRequest()).toMatchObject({
    type: "UPDATE_ITEM",
    input: { item_id: goal.id, scheduled_on: goal.scheduled_on },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 3,
      requestId: socket.latestRequest().requestId,
    }),
  );
  await screen.findByText("Command undone.");
});

it("offers the finish Undo after a typed done", async () => {
  await openWorkspace();
  const socket = TestSocket.current;
  await sendCommand(`done ${goal.title}`);
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  const chat = await screen.findByRole("region", {
    name: "Command conversation",
  });
  expect(
    within(chat).getByText("Marked “Payment reliability” done."),
  ).toBeTruthy();
  fireEvent.click(within(chat).getByRole("button", { name: "Undo" }));
  expect(socket.latestRequest()).toMatchObject({
    type: "UNDO_FINISH",
    input: { item_id: goal.id },
  });
});

it("applies built-in commands before handing unknown input to the host", async () => {
  const freeText = vi.fn(async () => ({ text: "Host reply" }));
  fetchSession.mockImplementation(async (path: string) =>
    path === "/api/me"
      ? Response.json({
          workspaceId: "default",
          user: { id: "user-1", email: "person@example.test", name: null },
          capabilities: { command: true },
        })
      : Response.json([]),
  );
  mountHost({ freeText });
  const socket = await openedSocket();
  socket.receive(snapshot);
  const svg = screen
    .getByRole("region", { name: "Attention field" })
    .querySelector("svg.radar-svg")!;
  fireEvent.keyDown(window, { key: "+" });
  expect(zoomTransform(svg).k).toBeGreaterThan(1);
  await sendCommand("zoom into backlog");
  expect(screen.getByText("Backlog in focus.")).toBeTruthy();
  expect(zoomTransform(svg).k).toBe(1);
  expect(freeText).not.toHaveBeenCalled();
  await sendCommand("fit");
  expect(screen.getByText("Today in focus.")).toBeTruthy();
  await sendCommand("add Check billing logs");
  expect(socket.latestRequest()).toMatchObject({
    type: "ADD_ITEM",
    input: {
      title: "Check billing logs",
      project: "inbox",
      scheduled_on: "2024-04-03",
    },
  });
  const created = { ...goal, id: "billing-logs", title: "Check billing logs" };
  socket.receive({ type: "ITEM_UPSERT", seq: 2, item: created });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 3,
      requestId: socket.latestRequest().requestId,
      item_id: created.id,
    }),
  );
  const conversation = within(
    screen.getByRole("region", { name: "Command conversation" }),
  );
  expect(
    conversation.getByRole("button", { name: created.title }),
  ).toBeTruthy();
  await sendCommand("Please summarize last quarter");
  expect(freeText).toHaveBeenCalledWith(
    "Please summarize last quarter",
    expect.objectContaining({
      timezone: "UTC",
      items: expect.arrayContaining([goal]),
    }),
  );
  expect(screen.getByText("Host reply")).toBeTruthy();
  expect(fetchSession.mock.calls.map(([path]) => path)).not.toContain(
    "/api/command",
  );
});

it("creates a report token with one field and discards its secret when closed", async () => {
  await openWorkspace();
  await sendCommand("new token");
  const label = within(screen.getByRole("dialog", { name: "New API token" }));
  fireEvent.change(label.getByRole("textbox", { name: "Token label" }), {
    target: { value: "Build agent" },
  });
  fireEvent.click(label.getByRole("button", { name: "Create token" }));
  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "CREATE_TOKEN",
    input: { label: "Build agent", scope: "report" },
  });
  const createdToken = {
    id: "token",
    label: "Build agent",
    scope: "report",
    default_project_id: null,
    created_at: goal.created_at,
    last_used_at: null,
    add_policy: null,
    token: "example-once-only-secret",
  } as const;
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
      createdToken,
    }),
  );
  const secret = within(screen.getByRole("dialog", { name: "Token created" }));
  expect(secret.getByDisplayValue(createdToken.token)).toBeTruthy();
  expect(secret.getByText("Build agent").parentElement?.textContent).toBe(
    "Name: Build agent · Access: Report only",
  );
  expect(
    secret.getByText("CI / HTTP setup").parentElement?.querySelector("pre")
      ?.textContent,
  ).toBe(
    `${window.location.origin}/mcp\nAuthorization: Bearer ${createdToken.token}`,
  );
  expect(secret.getByRole("button", { name: "Copy token" })).toBeTruthy();
  fireEvent.click(secret.getByRole("button", { name: "Close" }));
  expect(screen.queryByDisplayValue(createdToken.token)).toBeNull();
  expect(document.querySelector("select")).toBeNull();
});

it.each([true, false])(
  "creates a steering token for a named project (label in command: %s)",
  async (inlineLabel) => {
    const release = { ...project, id: "release", name: "Release Operations" };
    const label = "Release agent";
    await openWorkspace(undefined, {
      ...snapshot,
      projects: [project, release],
    });
    await sendCommand(
      `new steer token in Release Operations${inlineLabel ? ` for ${label}` : ""}`,
    );
    if (!inlineLabel) {
      const dialog = within(
        screen.getByRole("dialog", { name: "New API token" }),
      );
      expect(
        dialog.getByText("Scope steer · Default project Release Operations"),
      ).toBeTruthy();
      fireEvent.change(dialog.getByRole("textbox", { name: "Token label" }), {
        target: { value: label },
      });
      fireEvent.click(dialog.getByRole("button", { name: "Create token" }));
    }
    const socket = TestSocket.current;
    expect(socket.latestRequest()).toMatchObject({
      type: "CREATE_TOKEN",
      input: { label, scope: "steer", default_project_id: release.id },
    });
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: 2,
        requestId: socket.latestRequest().requestId,
        createdToken: {
          id: "token",
          label,
          scope: "steer",
          default_project_id: release.id,
          created_at: goal.created_at,
          last_used_at: null,
          add_policy: null,
          token: "example-once-only-secret",
        },
      }),
    );
    expect(
      screen.getByRole("dialog", { name: "Token created" }).textContent,
    ).toContain("Name: Release agent · Access: Steer");
  },
);

it("requires a separate typed confirmation for workspace reset", async () => {
  await openWorkspace();
  const socket = TestSocket.current;
  await sendCommand(RESET_WORKSPACE_CONFIRMATION);
  const confirm = within(
    screen.getByRole("dialog", { name: "Reset workspace" }),
  );
  const input = confirm.getByRole("textbox", {
    name: `Type ${RESET_WORKSPACE_CONFIRMATION} to confirm`,
  });
  const button = confirm.getByRole<HTMLButtonElement>("button", {
    name: "Confirm",
  });
  expect(socket.send).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "reset workspace" } });
  expect(button.disabled).toBe(true);
  fireEvent.change(input, { target: { value: RESET_WORKSPACE_CONFIRMATION } });
  fireEvent.click(button);
  expect(socket.latestRequest()).toMatchObject({
    type: "RESET_WORKSPACE",
    input: { confirmation: RESET_WORKSPACE_CONFIRMATION },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

const digvin = {
  ...project,
  id: "digvin",
  name: "dig.vin",
  color: "violet",
  sort: 1,
};
const zupaflow = { ...project, id: "zupaflow", name: "Zupaflow", sort: 2 };
const notes = {
  ...goal,
  id: "notes",
  title: "Ship release notes",
  project_id: zupaflow.id,
  progress: { done: 0, total: 0 },
};

/** Opens the radar with three projects; returns helpers for empty clicks. */
/** A mouse double-click as a browser reports it: two clicks, then dblclick. */
function doubleClickAt(
  target: Element,
  at: { clientX: number; clientY: number },
) {
  fireEvent.click(target, { ...at, detail: 1 });
  fireEvent.click(target, { ...at, detail: 2 });
  fireEvent.doubleClick(target, { ...at, detail: 2 });
}

async function openStartRadar(
  commands: Response[] = [],
  items: Extract<SocketMessage, { type: "SNAPSHOT" }>["items"] = [
    goal,
    child,
    tomorrow,
    notes,
  ],
  projects = [project, digvin, zupaflow],
) {
  const bodies: { text: string; selected_item_id?: string }[] = [];
  keepEmptySlices(...projects.map(({ id }) => id));
  fetchSession.mockImplementation(
    async (path: string, options?: RequestInit) => {
      if (path === "/api/me")
        return Response.json({
          workspaceId: "default",
          user: { id: "user-1", email: "person@example.test", name: null },
          capabilities: { command: true, transcription: false },
        });
      if (path === "/api/command") {
        bodies.push(JSON.parse(String(options?.body)));
        return (
          commands.shift() ?? Response.json({ summary: "Added.", changes: [] })
        );
      }
      return Response.json([]);
    },
  );
  const previousSocket = TestSocket.current;
  const { container } = render(<App />);
  await waitFor(() => expect(TestSocket.current).not.toBe(previousSocket));
  TestSocket.current.receive({
    ...snapshot,
    projects,
    items,
  });
  const svg = container.querySelector<SVGSVGElement>(".radar-svg")!;
  Object.defineProperty(svg.querySelector(":scope > g"), "getScreenCTM", {
    configurable: true,
    value: () => null,
  });
  const draft = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Workspace command",
  });
  const radar = within(screen.getByRole("region", { name: "Attention field" }));
  // The slices as the radar weighs them: by Today load, and thin for a
  // project with nothing in the overview.
  const weights = projects.map(({ id }) => {
    const roots = items.filter(
      (item) => item.project_id === id && item.parent_id === null,
    );
    return roots.length
      ? sliceWeight(
          roots.filter(
            ({ scheduled_on }) =>
              scheduled_on !== null && scheduled_on <= "2024-04-03",
          ).length,
        )
      : EMPTY_SLICE_WEIGHT;
  });
  const cellAt = (sector: number, band: Cell["band"], angle = 0.5) => {
    const { x, y } = cellPoint(
      { band, sector, sectors: projects.length, weights },
      { angle, radius: 0.5 },
    );
    return { clientX: x, clientY: y };
  };
  /** Clicks empty space in a cell once. */
  const clickCell = (sector: number, band: Cell["band"], angle = 0.5) =>
    fireEvent.click(svg, { ...cellAt(sector, band, angle), detail: 1 });
  /** Double-clicks empty space in a cell, which starts an item there. */
  const doubleClickCell = (sector: number, band: Cell["band"], angle = 0.5) =>
    doubleClickAt(svg, cellAt(sector, band, angle));
  return {
    svg,
    draft,
    radar,
    clickCell,
    doubleClickCell,
    cellAt,
    bodies,
    container,
    weights,
  };
}

it("starts a new item in the text line from an empty radar cell", async () => {
  const { draft, radar, doubleClickCell, svg, container } =
    await openStartRadar();
  doubleClickCell(1, "backlog");
  expect(draft.value).toBe("dig.vin backlog: ");
  expect(document.activeElement).toBe(draft);
  expect(draft.selectionStart).toBe("dig.vin backlog: ".length);
  expect(
    screen.queryByRole("region", { name: "Command conversation" }),
  ).toBeNull();
  expect(container.querySelector(".radar-start-bubble")).not.toBeNull();

  // Another empty spot replaces the untouched prefix.
  doubleClickCell(2, "today", 0.3);
  expect(draft.value).toBe("Zupaflow today: ");
  doubleClickCell(0, "this-week");
  expect(draft.value).toBe("Inbox this week: ");
  doubleClickCell(0, "later");
  expect(draft.value).toBe("Inbox later: ");

  // Outside the outermost ring counts as nothing.
  fireEvent.click(svg, { clientX: CENTER.x, clientY: CENTER.y - 340 });
  expect(draft.value).toBe("");
  expect(container.querySelector(".radar-start-bubble")).toBeNull();

  // Clicking a bubble removes an untouched prefix.
  doubleClickCell(1, "backlog");
  expect(draft.value).toBe("dig.vin backlog: ");
  fireEvent.click(radar.getByRole("button", { name: notes.title }));
  expect(draft.value).toBe("");
});

it("keeps the card compact on radar prefill even with session history", async () => {
  const { draft, doubleClickCell } = await openStartRadar();
  doubleClickCell(1, "backlog");
  fireEvent.change(draft, {
    target: { value: "dig.vin backlog: Draft notes" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const socket = TestSocket.current;
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  await screen.findByText("Added “Draft notes” to dig.vin backlog.");
  const thread = document.querySelector<HTMLDivElement>(".chat-thread")!;
  expect(thread.dataset.open).toBe("false");

  // The radar can prefill even when the input already has focus.
  expect(document.activeElement).toBe(draft);
  doubleClickCell(1, "backlog");
  expect(draft.value).toBe("dig.vin backlog: ");
  expect(thread.dataset.open).toBe("false");
});

it("adds to a clicked backlog when the project name contains a band delimiter", async () => {
  const support = { ...digvin, name: "Ops today: Support" };
  const { draft, doubleClickCell, bodies } = await openStartRadar(
    [],
    undefined,
    [project, support, zupaflow],
  );
  doubleClickCell(1, "backlog");
  expect(draft.value).toBe("Ops today: Support backlog: ");
  fireEvent.change(draft, { target: { value: draft.value + "Review" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));

  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "ADD_ITEM",
    input: { title: "Review", project: support.id, scheduled_on: null },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(bodies).toEqual([]);
});

it("highlights a new prefill and a moved prefill without restarting while typing", async () => {
  const { draft, doubleClickCell } = await openStartRadar();
  const highlight = () =>
    draft.form!.querySelector(".command-prefill-highlight");
  const hint = () => draft.form!.querySelector(".command-prefill-hint");
  expect(highlight()).toBeNull();
  doubleClickCell(1, "backlog");
  const first = highlight();
  expect(first).not.toBeNull();
  expect(hint()?.textContent).toBe("dig.vin backlog: type a title…");
  doubleClickCell(1, "backlog", 0.2);
  const moved = highlight();
  expect(moved).not.toBeNull();
  expect(moved).not.toBe(first);
  expect(draft.selectionStart).toBe(draft.value.length);
  fireEvent.change(draft, { target: { value: draft.value + "F" } });
  expect(highlight()).toBe(moved);
  expect(hint()).toBeNull();
});

it("only deselects and blurs on a single empty click; a double-click starts an item", async () => {
  const { draft, radar, clickCell, doubleClickCell } = await openStartRadar(
    [],
    [{ ...goal, progress: { done: 0, total: 0 } }],
  );
  const bubble = radar.getByRole("button", { name: goal.title });
  fireEvent.click(bubble);
  expect(bubble.getAttribute("aria-pressed")).toBe("true");
  clickCell(2, "backlog");
  expect(draft.value).toBe("");
  expect(bubble.getAttribute("aria-pressed")).toBe("false");
  // Nothing is selected now, and a single click still leaves the line alone.
  act(() => draft.focus());
  clickCell(2, "backlog");
  expect(draft.value).toBe("");
  expect(document.activeElement).not.toBe(draft);
  expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
    "disabled",
    true,
  );
  expect(document.querySelector(".radar-start-bubble")).toBeNull();

  doubleClickCell(2, "backlog");
  expect(draft.value).toBe("Zupaflow backlog: ");
  expect(document.activeElement).toBe(draft);
});

it("closes the workspace menu on a pointerdown on the radar without acting on the radar", async () => {
  const { draft, svg, cellAt } = await openStartRadar();
  const reached = vi.fn();
  svg.addEventListener("pointerdown", reached);
  svg.addEventListener("click", reached);
  openMenu();
  const at = cellAt(1, "backlog");
  fireEvent.pointerDown(svg, { ...at, pointerId: 1, button: 0 });
  fireEvent.click(svg, { ...at, detail: 1 });
  expect(screen.queryByRole("menu", { name: "Workspace" })).toBeNull();
  expect(reached).not.toHaveBeenCalled();
  expect(draft.value).toBe("");
  expect(document.querySelector(".radar-start-bubble")).toBeNull();
  // Escape from the menu goes back to the trigger.
  openMenu();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("menu", { name: "Workspace" })).toBeNull();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Heed workspace menu" }),
  );
});

it("clears an untouched prefix on Escape and other clicks, and switching lens", async () => {
  const { draft, doubleClickCell } = await openStartRadar();
  doubleClickCell(1, "later");
  fireEvent.keyDown(draft, { key: "Escape" });
  expect(draft.value).toBe("");

  doubleClickCell(1, "later");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(draft.value).toBe("");

  doubleClickCell(1, "later");
  fireEvent.click(draft);
  expect(draft.value).toBe("dig.vin later: ");
  fireEvent.click(menuAction("Hidden items"));
  expect(draft.value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));

  doubleClickCell(1, "later");
  expect(draft.value).toBe("dig.vin later: ");
  act(() => {
    draft.blur();
  });
  fireEvent.keyDown(window, { key: "2" });
  expect(draft.value).toBe("");
});

it("never replaces or clears a prefix the person has typed on", async () => {
  const { draft, radar, doubleClickCell, bodies } = await openStartRadar();
  doubleClickCell(1, "backlog");
  fireEvent.change(draft, { target: { value: "dig.vin backlog: Fix menu" } });
  doubleClickCell(2, "today");
  expect(draft.value).toBe("dig.vin backlog: Fix menu");
  fireEvent.click(radar.getByRole("button", { name: notes.title }));
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.click(menuAction("Hidden items"));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(draft.value).toBe("dig.vin backlog: Fix menu");

  // The prefix carries its own context, not the item selected since.
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "ADD_ITEM",
    input: { title: "Fix menu", project: digvin.id, scheduled_on: null },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  await waitFor(() => expect(draft.value).toBe(""));
  expect(bodies).toEqual([]);
  // Escape above closed the item card, so the cell prefills at once.
  doubleClickCell(2, "today");
  expect(draft.value).toBe("Zupaflow today: ");
});

it("keeps a prefix the person typed on after they delete back to it", async () => {
  const { draft, radar, doubleClickCell, container } = await openStartRadar();
  const placeholder = () => container.querySelector(".radar-start-bubble");
  doubleClickCell(1, "backlog");
  fireEvent.change(draft, { target: { value: "dig.vin backlog: F" } });
  fireEvent.change(draft, { target: { value: "dig.vin backlog: " } });
  fireEvent.keyDown(document.body, { key: "Escape" });
  fireEvent.click(radar.getByRole("button", { name: notes.title }));
  fireEvent.click(radar.getByRole("button", { name: notes.title }));
  doubleClickCell(2, "today");
  fireEvent.click(menuAction("Hidden items"));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(draft.value).toBe("dig.vin backlog: ");
  expect(placeholder()).not.toBeNull();

  // Emptying the line ends it; the next prefix is untouched again.
  fireEvent.change(draft, { target: { value: "" } });
  expect(placeholder()).toBeNull();
  doubleClickCell(2, "today");
  expect(draft.value).toBe("Zupaflow today: ");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(draft.value).toBe("");
});

it("prefills a band on the turned globe and sends a goal as context inside it", async () => {
  // Later holds an item, so it has a Time bands control.
  const { draft, radar, svg, bodies } = await openStartRadar(undefined, [
    goal,
    child,
    tomorrow,
    notes,
    {
      ...goal,
      id: "later-item",
      title: "Later work",
      project_id: zupaflow.id,
      progress: { done: 0, total: 0 },
      scheduled_on: "2024-05-20",
    },
  ]);
  fireEvent.click(radar.getByRole("button", { name: "Later" }));
  const point = cellPoint(
    { band: "this-week", sector: 0, sectors: 3 },
    { angle: 0.5, radius: 0.5 },
    2,
  );
  doubleClickAt(svg, { clientX: point.x, clientY: point.y });
  expect(draft.value).toBe("Inbox this week: ");
  fireEvent.keyDown(document.body, { key: "Escape" });

  // Inside an item: the first click deselects the opened item.
  fireEvent.click(radar.getByRole("button", { name: goal.title }));
  expect(
    radar.getByRole("navigation", { name: "Goal breadcrumb" }),
  ).toBeTruthy();
  fireEvent.click(svg, { clientX: CENTER.x + 200, clientY: CENTER.y });
  expect(draft.value).toBe("");
  doubleClickAt(svg, { clientX: CENTER.x + 200, clientY: CENTER.y });
  expect(draft.value).toBe(`${goal.title} › today: `);
  fireEvent.change(draft, {
    target: { value: `${goal.title} › today: Add retries` },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]).toEqual({
    text: `${goal.title} › today: Add retries`,
    selected_item_id: goal.id,
  });
});

it("does not prefill while the line is busy or the workspace is offline", async () => {
  const { draft, doubleClickCell } = await openStartRadar([
    Response.json({
      summary: "Which project?",
      needsClarification: true,
      changes: [],
    }),
  ]);
  fireEvent.change(draft, { target: { value: "menu" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("Which project?");
  doubleClickCell(1, "backlog");
  expect(draft.value).toBe("");
  // The radar click dismisses the floating card, not the pending question;
  // returning to the line brings the clarification back.
  expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  fireEvent.focus(draft);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

  act(() => TestSocket.current.close(1006));
  doubleClickCell(1, "backlog");
  expect(draft.value).toBe("");
});

it("draws a placeholder bubble where the new item will go until it is sent or dropped", async () => {
  const { draft, radar, doubleClickCell, container, weights } =
    await openStartRadar();
  const placeholder = () =>
    container.querySelector<SVGGElement>(".radar-start-bubble");
  const centre = () => {
    const marker = placeholder()!;
    const [x, y] = marker
      .getAttribute("transform")!
      .slice(10, -1)
      .split(",")
      .map(Number);
    return {
      x,
      y,
      r: Number(marker.querySelector("circle")!.getAttribute("r")),
    };
  };
  /** Checks the placeholder is a default-size bubble at a backlog spot. */
  const expectAt = (angle: number) => {
    const point = cellPoint(
      { band: "backlog", sector: 1, sectors: 3, weights },
      { angle, radius: 0.5 },
    );
    const { x, y, r } = centre();
    expect(x).toBeCloseTo(point.x);
    expect(y).toBeCloseTo(point.y);
    const cell = targetCell(point, 3, radarEdges(0), weights)!;
    expect(r).toBeCloseTo(snapStart(point, cell).radius);
  };
  const bubbleCount = () => container.querySelectorAll(".radar-node").length;
  const layout = () =>
    [...container.querySelectorAll(".radar-node")].map((node) =>
      node.getAttribute("transform"),
    );
  const before = layout();

  // A dashed, decorative bubble in the project's colour at the clicked spot.
  doubleClickCell(1, "backlog");
  expect(placeholder()?.getAttribute("aria-hidden")).toBe("true");
  const arm = centre().r * 0.4;
  expect(placeholder()?.querySelector("path")?.getAttribute("d")).toBe(
    `M ${-arm} 0 H ${arm} M 0 ${-arm} V ${arm}`,
  );
  expect(placeholder()?.getAttribute("data-project")).toBe("violet");
  expect(placeholder()?.closest("[role='button']")).toBeNull();
  expectAt(0.5);
  expect(layout()).toEqual(before);
  expect(bubbleCount()).toBe(before.length);

  // Another click in the same cell moves it; a click at the cell's edge is
  // snapped inside, so the bubble stays within the ring.
  doubleClickCell(1, "backlog", 0.2);
  expectAt(0.2);
  const edge = cellPoint(
    { band: "backlog", sector: 1, sectors: 3, weights },
    { angle: 0.5, radius: 0.99 },
  );
  doubleClickAt(container.querySelector(".radar-svg")!, {
    clientX: edge.x,
    clientY: edge.y,
  });
  expect(draft.value).toBe("dig.vin backlog: ");
  const snapped = centre();
  expect(Math.hypot(snapped.x - CENTER.x, snapped.y - CENTER.y)).toBeCloseTo(
    RADAR_RADIUS - snapped.r,
  );
  // Inbox has no project colour.
  doubleClickCell(0, "later");
  expect(placeholder()?.hasAttribute("data-project")).toBe(false);

  // Typing a title keeps it; editing the prefix away removes it.
  doubleClickCell(1, "backlog");
  fireEvent.change(draft, { target: { value: "dig.vin backlog: Fix menu" } });
  expectAt(0.5);
  fireEvent.click(radar.getByRole("button", { name: notes.title }));
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(placeholder()).not.toBeNull();
  fireEvent.change(draft, { target: { value: "dig.vin backlg: Fix menu" } });
  expect(placeholder()).toBeNull();
  // Restoring the prefix by hand does not bring it back.
  fireEvent.change(draft, { target: { value: "dig.vin backlog: Fix menu" } });
  expect(placeholder()).toBeNull();
  fireEvent.change(draft, { target: { value: "" } });

  // Emptying the line removes it.
  doubleClickCell(1, "backlog");
  fireEvent.change(draft, { target: { value: "dig.vin backlog: F" } });
  fireEvent.change(draft, { target: { value: "" } });
  expect(placeholder()).toBeNull();

  // Escape, a click elsewhere and a bubble click remove an untouched one.
  doubleClickCell(1, "backlog");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(placeholder()).toBeNull();
  doubleClickCell(1, "backlog");
  fireEvent.click(menuAction("Hidden items"));
  expect(placeholder()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  doubleClickCell(1, "backlog");
  fireEvent.click(radar.getByRole("button", { name: notes.title }));
  expect(placeholder()).toBeNull();
  fireEvent.click(radar.getByRole("button", { name: notes.title }));

  // Submitting removes it.
  doubleClickCell(2, "this-week");
  doubleClickCell(2, "this-week");
  expect(placeholder()).not.toBeNull();
  expect(draft.value).toBe("Zupaflow this week: ");
  fireEvent.change(draft, { target: { value: draft.value + "Plan" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const socket = TestSocket.current;
  expect(socket.latestRequest()).toMatchObject({
    type: "ADD_ITEM",
    input: { title: "Plan", project: zupaflow.id, scheduled_on: "2024-04-05" },
  });
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  expect(
    await screen.findByText("Added “Plan” to Zupaflow for this week."),
  ).toBeTruthy();
  await waitFor(() => expect(draft.value).toBe(""));
  expect(placeholder()).toBeNull();
});

it("removes the placeholder bubble as soon as the draft is sent", async () => {
  const { draft, doubleClickCell, container } = await openStartRadar();
  const placeholder = () => container.querySelector(".radar-start-bubble");
  const socket = TestSocket.current;

  doubleClickCell(1, "backlog");
  fireEvent.change(draft, { target: { value: "dig.vin backlog: Fix menu" } });
  expect(placeholder()).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(placeholder()).toBeNull();
  expect(draft.value).toBe("");
  const request = socket.latestRequest();
  expect(request).toMatchObject({
    type: "ADD_ITEM",
    input: { title: "Fix menu", project: digvin.id, scheduled_on: null },
  });

  // The failed exchange stays in the conversation for a retry.
  await act(async () => {
    socket.receive({
      type: "ERROR",
      seq: 2,
      requestId: request.requestId,
      error: { code: "invalid_input", message: "Unavailable" },
    });
  });
  const retry = await screen.findByRole("button", { name: "Retry" });
  expect(draft.value).toBe("");
  expect(placeholder()).toBeNull();

  // The retry keeps the prefix's top-level context.
  fireEvent.click(retry);
  await waitFor(() =>
    expect(socket.latestRequest().requestId).not.toBe(request.requestId),
  );
  expect(socket.latestRequest()).toMatchObject({
    type: request.type,
    input: request.input,
  });
  expect(placeholder()).toBeNull();
  await act(async () => {
    socket.receive({
      type: "ACK",
      seq: 3,
      requestId: socket.latestRequest().requestId,
    });
  });
  await waitFor(() => expect(draft.value).toBe(""));
  expect(placeholder()).toBeNull();
});

it("removes the placeholder bubble when the lens changes", async () => {
  const { draft, doubleClickCell, container } = await openStartRadar();
  doubleClickCell(1, "later");
  expect(container.querySelector(".radar-start-bubble")).not.toBeNull();
  act(() => {
    draft.blur();
  });
  fireEvent.keyDown(window, { key: "2" });
  fireEvent.keyDown(window, { key: "1" });
  expect(draft.value).toBe("");
  expect(container.querySelector(".radar-start-bubble")).toBeNull();
});

const agentTokens = [
  {
    id: "token-ci",
    label: "CI bot",
    scope: "report",
    default_project_id: null,
    last_used_at: null,
    created_at: "2024-04-01 09:00:00",
  },
  {
    id: "token-nightly",
    label: "Nightly",
    scope: "steer",
    default_project_id: null,
    last_used_at: "2024-04-03 10:00:00",
    created_at: "2024-04-01 09:00:00",
  },
];
const agentApps = [
  {
    id: "grant-docs",
    label: "Docs",
    client_name: "Cursor",
    scope: "steer",
    last_used_at: "2024-04-01 12:00:00",
  },
  {
    id: "grant-build",
    label: "build agent",
    client_name: "Claude Code",
    scope: "report",
    last_used_at: "2024-04-03 11:30:00",
  },
];

function agentsApi(path: string) {
  if (path === "/api/tokens") return Response.json(agentTokens);
  if (path === "/api/connected-apps") return Response.json(agentApps);
  return Response.json([]);
}

async function openAgents(agents_connected: number | undefined = 3) {
  await openWorkspace(
    undefined,
    {
      ...snapshot,
      settings: { ...snapshot.settings, agents_connected },
      items: [
        {
          ...goal,
          status: "active",
          agent_name: "Build agent",
          last_heartbeat_at: "2024-04-03T11:59:30Z",
        },
        child,
        tomorrow,
      ],
    },
    agentsApi,
  );
  const header = screen.getByRole("banner");
  fireEvent.click(within(header).getByRole("button", { name: /agent/i }));
  const status = within(screen.getByRole("dialog", { name: "Agent status" }));
  fireEvent.click(status.getByRole("button", { name: "Manage agents" }));
  return within(screen.getByRole("dialog", { name: "Agents" }));
}

it("opens the Agents panel from the header's agent status pill", async () => {
  const panel = await openAgents(3);
  expect(
    screen.getByRole("button", {
      name: `Build agent working on ${goal.title}, 3 agents`,
    }),
  ).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Agent status" })).toBeNull();
  expect(panel.getByRole("heading", { name: "Agents" })).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Agents" })).toBeNull();
});

describe("first run", () => {
  const empty = {
    ...snapshot,
    items: [],
    settings: { ...snapshot.settings, agents_connected: 0 },
  };
  const app = () => document.querySelector<HTMLElement>(".attention-app")!;
  const startCard = () => screen.queryByRole("region", { name: "Get started" });

  it("gives a new workspace an agent-first start instead of a bare radar", async () => {
    await openWorkspace(undefined, empty);
    expect(
      screen.getByRole("heading", {
        name: "Tell Heed what you're working on.",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Nothing needs you." }),
    ).toBeNull();
    const card = within(startCard()!);
    expect(
      card.getByRole("heading", { name: "Connect your agents." }),
    ).toBeTruthy();
    expect(
      card.getByText(
        "Connected agents report progress, add work, and ask you here when they're stuck.",
      ),
    ).toBeTruthy();
    expect(
      card.getByText("Claude Code, Codex, ChatGPT or any MCP client"),
    ).toBeTruthy();
    expect(card.getByRole("heading", { name: "Or just say it." })).toBeTruthy();
    // Open-ended prefixes with a trailing →, never "…" blanks to find.
    const prompts = card
      .getAllByRole("listitem")
      .map((row) => within(row).getByRole("button"));
    expect(prompts.map((button) => button.textContent)).toEqual([
      "Today I'm working on→",
      "Sort this list into projects:→",
      "Never interrupt me before 10am→",
    ]);
    for (const button of prompts) {
      expect(button.textContent).not.toContain("…");
      expect(
        button
          .querySelector(".first-run-prompt-arrow")
          ?.getAttribute("aria-hidden"),
      ).toBe("true");
    }
    expect(app().dataset.firstRun).toBe("true");
    // The placeholder no longer repeats the headline.
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Workspace command",
      }).placeholder,
    ).toBe("Type or speak…");
    // Nothing the card already offers shows twice: no header "Connect an
    // agent" link and no "edit guidance" prompt.
    expect(
      within(screen.getByRole("banner")).queryByRole("button", {
        name: "Connect an agent",
      }),
    ).toBeNull();
    expect(screen.getAllByRole("button", { name: "Connect an agent" })).toEqual(
      [card.getByRole("button", { name: "Connect an agent" })],
    );
    expect(screen.queryByRole("button", { name: "edit guidance" })).toBeNull();
    // The radar stays, with one quiet line inside Today.
    const field = screen.getByRole("region", { name: "Attention field" });
    const hint = field.querySelector(".radar-empty-hint");
    expect(
      [...(hint?.querySelectorAll("tspan") ?? [])]
        .map(({ textContent }) => textContent)
        .join(" "),
    ).toBe("Items land here as you or your agents add them.");
  });

  it("opens the connect-agent flow from the card, as the header does", async () => {
    await openWorkspace(undefined, empty);
    fireEvent.click(
      within(startCard()!).getByRole("button", { name: "Connect an agent" }),
    );
    expect(screen.getByRole("dialog", { name: "Agents" })).toBeTruthy();
  });

  it("puts a starter prompt in the line with the caret at its end, unsent", async () => {
    await openWorkspace(undefined, empty);
    const line = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Workspace command",
    });
    const card = within(startCard()!);
    fireEvent.click(card.getByRole("button", { name: "Today I'm working on" }));
    expect(line.value).toBe("Today I'm working on ");
    expect(document.activeElement).toBe(line);
    expect([line.selectionStart, line.selectionEnd]).toEqual([21, 21]);
    fireEvent.click(
      card.getByRole("button", { name: "Sort this list into projects:" }),
    );
    expect(line.value).toBe("Sort this list into projects: ");
    expect(line.selectionStart).toBe(line.value.length);
    fireEvent.click(
      card.getByRole("button", { name: "Never interrupt me before 10am" }),
    );
    expect(line.value).toBe("Never interrupt me before 10am");
    expect(line.selectionStart).toBe(line.value.length);
    expect(fetchSession).not.toHaveBeenCalledWith(
      "/api/command",
      expect.anything(),
    );
  });

  it.each([
    ["has items but no agents", { ...empty, items: snapshot.items }],
    [
      "has agents but no items",
      { ...empty, settings: { ...snapshot.settings, agents_connected: 1 } },
    ],
  ])("shows only the normal UI once the workspace %s", async (_, state) => {
    await openWorkspace(undefined, state);
    expect(startCard()).toBeNull();
    expect(app().dataset.firstRun).toBeUndefined();
    expect(
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Workspace command",
      }).placeholder,
    ).toBe("Tell Heed what to change…");
    expect(
      screen
        .getByRole("region", { name: "Attention field" })
        .querySelector(".radar-empty-hint"),
    ).toBeNull();
    if (!state.items.length)
      expect(
        screen.getByRole("heading", { name: "Nothing needs you." }),
      ).toBeTruthy();
    // The header's agent control and "edit guidance" are back.
    expect(
      within(screen.getByRole("banner")).getByRole("button", {
        name: /agent/,
      }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "edit guidance" })).toBeTruthy();
  });

  it("removes the start as soon as the first item arrives", async () => {
    await openWorkspace(undefined, empty);
    expect(startCard()).toBeTruthy();
    TestSocket.current.receive({
      ...snapshot,
      seq: 2,
      settings: empty.settings,
    });
    expect(startCard()).toBeNull();
  });
});

it("opens the Agents panel straight from Connect an agent", async () => {
  await openWorkspace(undefined, {
    ...snapshot,
    settings: { ...snapshot.settings, agents_connected: 0 },
  });
  const header = within(screen.getByRole("banner"));
  fireEvent.click(header.getByRole("button", { name: "Connect an agent" }));
  expect(screen.getByRole("dialog", { name: "Agents" })).toBeTruthy();
});

it.each([
  [undefined, /^\d+ agents? · idle$/],
  [3, /^3 agents · idle$/],
])(
  "shows an idle pill for %s connected agents and opens the popover",
  async (agents_connected, text) => {
    await openWorkspace(undefined, {
      ...snapshot,
      settings: { ...snapshot.settings, agents_connected },
    });
    const header = within(screen.getByRole("banner"));
    const pill = header.getByRole("button", { name: text });
    expect(
      pill.querySelector(".agent-pill-dot")?.hasAttribute("data-live"),
    ).toBe(false);
    fireEvent.click(pill);
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Agent status" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Agent status" })).toBeNull();
    expect(pill.getAttribute("aria-expanded")).toBe("false");
  },
);

it("says how many agents are stalled in the pill, in the menu's amber", async () => {
  // Live 0.4.45: the pill read "1 agent · idle" while its menu showed the
  // agent as "Stalled · last seen 3h ago".
  const quiet = {
    ...goal,
    progress: { done: 0, total: 0 },
    id: "quiet",
    title: "Migrate the billing tables",
    status: "active",
    agent_name: "Codex",
    created_by: "agent",
    last_heartbeat_at: "2024-04-03T09:00:00Z",
  } as const;
  await openWorkspace(undefined, {
    ...snapshot,
    items: [quiet],
    settings: { ...snapshot.settings, agents_connected: 1 },
  });
  const header = within(screen.getByRole("banner"));
  const pill = header.getByRole("button", { name: "1 agent, 1 stalled" });
  expect(pill.textContent).not.toMatch(/idle/);
  // Live 0.4.48: it read "2 agents · , 1 stalled", a stray separator.
  expect(pill.getAttribute("aria-label")).toBe("1 agent, 1 stalled");
  expect(pill.textContent).toBe("1 agent, 1 stalled▾");
  const stalled = pill.querySelector(".agent-pill-stalled");
  expect(stalled?.textContent).toBe("1 stalled");
  expect(
    pill.querySelector(".agent-pill-dot")?.hasAttribute("data-stalled"),
  ).toBe(true);
  fireEvent.click(pill);
  const menu = within(screen.getByRole("dialog", { name: "Agent status" }));
  expect(menu.getByText("Stalled · last seen 3h ago")).toBeTruthy();
});

it("merges tokens and connected apps with working agents first", async () => {
  const panel = await openAgents();
  expect(
    await panel.findByRole("heading", { name: "Connected · 3" }),
  ).toBeTruthy();
  expect(
    panel.getByRole("heading", { name: "Unused tokens · 1" }),
  ).toBeTruthy();
  const rows = panel
    .getAllByRole("listitem")
    .filter((row) => row.classList.contains("agent-row"));
  expect(rows.map((row) => row.querySelector("strong")?.textContent)).toEqual([
    "build agent",
    "Nightly",
    "Docs",
    "CI bot",
  ]);
  expect(rows.map((row) => row.dataset.state)).toEqual([
    "working",
    "idle",
    "idle",
    "idle",
  ]);
  const line = (row: HTMLElement, name: string) =>
    row.querySelector(`.${name}`)?.textContent;
  expect(line(rows[0], "agent-activity")).toBe(`${goal.title} · working now`);
  expect(line(rows[0], "agent-row-meta")).toBe("Signed in · Claude Code");
  expect(rows[0].textContent).toContain("Report");
  expect(rows[0].querySelector(".agent-scope")?.hasAttribute("title")).toBe(
    false,
  );
  expect(line(rows[1], "agent-activity")).toBe("Idle · last seen 2h ago");
  expect(line(rows[1], "agent-row-meta")).toBe("Token");
  // Steer explains itself, as a tooltip and to a screen reader.
  const steer = rows[1].querySelector<HTMLElement>(".agent-scope")!;
  expect(steer.dataset.scope).toBe("steer");
  expect(steer.title).toBe("Steer: can also change projects and guidance");
  expect(steer.textContent).toBe(
    "Steer: can also change projects and guidance",
  );
  expect(steer.querySelector(".sr-only")?.textContent).toBe(
    ": can also change projects and guidance",
  );
  expect(line(rows[2], "agent-activity")).toBe("Idle · last seen 2d ago");
  expect(line(rows[3], "agent-activity")).toBe("Idle · not seen yet");
  // Disconnect is a quiet button on the name row, never in the meta line.
  for (const row of rows) {
    const title = row.querySelector(".agent-row-title")!;
    expect(
      within(title as HTMLElement).getByRole("button", {
        name: /^Disconnect /,
      }),
    ).toBeTruthy();
    expect(line(row, "agent-row-meta")).not.toMatch(/Disconnect/);
  }
});

it("shows the same state and last-seen time as the agent menu", async () => {
  // Live 0.4.52: the menu read "ChatGPT: Stalled · last seen 22h ago" and
  // "Claude Code (heed): Idle · not seen yet", while Manage agents showed
  // ChatGPT "Working on <full title>" and Claude Code "Last seen 18 h ago".
  const project = { ...snapshot.projects[0], id: "goforex", name: "Goforex" };
  const quiet = {
    ...goal,
    progress: { done: 0, total: 0 },
    id: "quiet",
    project_id: "goforex",
    title: "Hand off Goforex repo access and automated builds to clients",
    short_title: "Client repo & builds",
    status: "active",
    agent_name: "ChatGPT",
    created_by: "agent",
    last_heartbeat_at: "2024-04-02T14:00:00Z",
  } as const;
  await openWorkspace(
    undefined,
    {
      ...snapshot,
      projects: [...snapshot.projects, project],
      items: [quiet],
      settings: { ...snapshot.settings, agents_connected: 2 },
    },
    (path) =>
      path === "/api/connected-apps"
        ? Response.json([
            {
              id: "grant-chatgpt",
              label: "ChatGPT",
              client_name: "ChatGPT",
              scope: "report",
              last_used_at: "2024-04-02 14:00:00",
            },
            {
              id: "grant-heed",
              label: "Claude Code (heed)",
              client_name: "Claude Code",
              scope: "steer",
              last_used_at: "2024-04-02 18:00:00",
            },
          ])
        : Response.json([]),
  );
  const header = within(screen.getByRole("banner"));
  fireEvent.click(header.getByRole("button", { name: /agent/i }));
  const menu = within(screen.getByRole("dialog", { name: "Agent status" }));
  await menu.findByText("Claude Code (heed)");
  const menuRows = Array.from(
    document.querySelectorAll<HTMLElement>(".agent-popover-row"),
    (row) => [
      row.dataset.state,
      row.querySelector(".agent-popover-name")?.textContent,
      row.querySelector(".agent-popover-what")?.textContent,
    ],
  );
  expect(menuRows).toEqual([
    ["stalled", "ChatGPT", "Stalled · last seen 22h ago"],
    ["idle", "Claude Code (heed)", "Idle · last seen 18h ago"],
  ]);
  fireEvent.click(menu.getByRole("button", { name: "Manage agents" }));
  const panel = within(screen.getByRole("dialog", { name: "Agents" }));
  await panel.findByRole("heading", { name: "Connected · 2" });
  const panelRows = Array.from(
    document.querySelectorAll<HTMLElement>(".agent-row"),
    (row) => [
      row.dataset.state,
      row.querySelector("strong")?.textContent,
      row.querySelector(".agent-activity")?.textContent,
    ],
  );
  expect(panelRows).toEqual(menuRows);
  // Live 0.4.53: "Signed in · ChatGPT" under ChatGPT repeated its name.
  expect(
    Array.from(
      document.querySelectorAll(".agent-row-meta"),
      (meta) => meta.textContent,
    ),
  ).toEqual(["Signed in", "Signed in · Claude Code"]);
  expect(
    document
      .querySelector(".agent-row .agent-status")
      ?.getAttribute("data-state"),
  ).toBe("stalled");
});

it("names a working agent's item by its short title and project", async () => {
  const project = { ...snapshot.projects[0], id: "goforex", name: "Goforex" };
  await openWorkspace(
    undefined,
    {
      ...snapshot,
      projects: [...snapshot.projects, project],
      items: [
        {
          ...goal,
          project_id: "goforex",
          title: "Hand off Goforex repo access and automated builds to clients",
          short_title: "Client repo & builds",
          status: "active",
          agent_name: "ChatGPT",
          last_heartbeat_at: "2024-04-03T11:59:30Z",
        },
      ],
      settings: { ...snapshot.settings, agents_connected: 1 },
    },
    (path) =>
      path === "/api/connected-apps"
        ? Response.json([
            {
              id: "grant-chatgpt",
              label: "ChatGPT",
              client_name: "ChatGPT",
              scope: "report",
              last_used_at: "2024-04-03 11:59:00",
            },
          ])
        : Response.json([]),
  );
  const header = within(screen.getByRole("banner"));
  fireEvent.click(header.getByRole("button", { name: /ChatGPT working on/ }));
  const menu = within(screen.getByRole("dialog", { name: "Agent status" }));
  expect(
    menu.getByText("Client repo & builds (Goforex) · working now"),
  ).toBeTruthy();
  fireEvent.click(menu.getByRole("button", { name: "Manage agents" }));
  const panel = within(screen.getByRole("dialog", { name: "Agents" }));
  expect(
    await panel.findByText("Client repo & builds (Goforex) · working now"),
  ).toBeTruthy();
});

it("counts an agent with no connection of its own in the pill, the menu and the dialog", async () => {
  // One signed-in app, ChatGPT (`agents_connected` 1), while Codex works
  // under a name no connection carries: the menu and the dialog list both,
  // so the pill must not say "1 agent".
  await openWorkspace(
    undefined,
    {
      ...snapshot,
      items: [
        {
          ...goal,
          status: "active",
          agent_name: "Codex",
          last_heartbeat_at: "2024-04-03T11:59:30Z",
        },
        // An idle claude-code, named only on an old finished item, is no
        // connected agent anywhere.
        {
          ...child,
          status: "done",
          agent_name: "claude-code",
          last_heartbeat_at: "2024-03-20T10:00:00Z",
        },
      ],
      settings: { ...snapshot.settings, agents_connected: 1 },
    },
    (path) =>
      path === "/api/connected-apps"
        ? Response.json([
            {
              id: "grant-chatgpt",
              label: "ChatGPT",
              client_name: "ChatGPT",
              scope: "report",
              last_used_at: "2024-04-03 11:00:00",
            },
          ])
        : Response.json([]),
  );
  const header = within(screen.getByRole("banner"));
  const pill = await header.findByRole("button", {
    name: `Codex working on ${goal.title}, 2 agents`,
  });
  fireEvent.click(pill);
  const menu = within(screen.getByRole("dialog", { name: "Agent status" }));
  expect(
    Array.from(
      document.querySelectorAll(".agent-popover-name"),
      (name) => name.textContent,
    ),
  ).toEqual(["Codex", "ChatGPT"]);
  fireEvent.click(menu.getByRole("button", { name: "Manage agents" }));
  const panel = within(screen.getByRole("dialog", { name: "Agents" }));
  expect(
    await panel.findByRole("heading", { name: "Connected · 2" }),
  ).toBeTruthy();
});

it.each([
  ["CI bot", { type: "REVOKE_TOKEN", input: { token_id: "token-ci" } }],
  ["Nightly", { type: "REVOKE_TOKEN", input: { token_id: "token-nightly" } }],
  ["Docs", { type: "REVOKE_CONNECTED_APP", input: { grant_id: "grant-docs" } }],
])("asks inline before disconnecting %s", async (label, mutation) => {
  const panel = await openAgents();
  fireEvent.click(
    await panel.findByRole("button", { name: `Disconnect ${label}` }),
  );
  expect(panel.getByText(`Disconnect ${label}?`)).toBeTruthy();
  fireEvent.click(panel.getByRole("button", { name: "No" }));
  expect(panel.queryByText(`Disconnect ${label}?`)).toBeNull();
  const socket = TestSocket.current;
  const sent = socket.send.mock.calls.length;
  fireEvent.click(panel.getByRole("button", { name: `Disconnect ${label}` }));
  expect(socket.send.mock.calls.length).toBe(sent);
  const fetches = fetchSession.mock.calls.length;
  fireEvent.click(panel.getByRole("button", { name: "Yes" }));
  expect(socket.latestRequest()).toMatchObject(mutation);
  await act(async () =>
    socket.receive({
      type: "ACK",
      seq: 2,
      requestId: socket.latestRequest().requestId,
    }),
  );
  await waitFor(() =>
    expect(
      fetchSession.mock.calls.slice(fetches).map(([path]) => path),
    ).toEqual(expect.arrayContaining(["/api/tokens", "/api/connected-apps"])),
  );
});

it("fills this workspace's MCP address into each client's setup tab", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const url = `${window.location.origin}/mcp`;
  let panel = await openAgents();
  const snippets = () =>
    Array.from(
      panel.getByRole("tabpanel").querySelectorAll("pre"),
      (pre) => pre.textContent,
    );
  expect(
    panel.getByRole("tab", { name: "Claude Code", selected: true }),
  ).toBeTruthy();
  expect(snippets()).toEqual([`claude mcp add --transport http heed ${url}`]);
  fireEvent.click(panel.getByRole("button", { name: "Copy" }));
  expect(writeText).toHaveBeenCalledWith(
    `claude mcp add --transport http heed ${url}`,
  );
  expect(await panel.findByRole("button", { name: "Copied" })).toBeTruthy();

  fireEvent.click(panel.getByRole("tab", { name: "Cursor" }));
  expect(JSON.parse(snippets()[0]!)).toEqual({
    mcpServers: { heed: { url } },
  });
  fireEvent.click(panel.getByRole("tab", { name: "Other" }));
  expect(snippets()).toEqual([url]);
  expect(panel.getByRole("tabpanel").textContent).toContain(
    "ask for a token below",
  );
  fireEvent.click(panel.getByRole("tab", { name: "ChatGPT" }));
  expect(snippets()).toEqual([url]);
  expect(panel.getByRole("tabpanel").textContent).toMatch(
    /Developer mode.*Create.*MCP server URL.*OAuth.*Sign in to Heed/,
  );
  fireEvent.click(panel.getByRole("tab", { name: "Codex" }));
  expect(snippets()).toEqual([`[mcp_servers.heed]\nurl = "${url}"`]);

  fireEvent.click(panel.getByRole("button", { name: "Close" }));
  fireEvent.click(
    within(screen.getByRole("banner")).getByRole("button", { name: /agent/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage agents" }));
  panel = within(screen.getByRole("dialog", { name: "Agents" }));
  expect(
    panel.getByRole("tab", { name: "Codex", selected: true }),
  ).toBeTruthy();
  expect(
    panel.getByRole("button", { name: "create a token for my CI bot" }),
  ).toBeTruthy();
});

it("lists ChatGPT among the connect tabs, between Codex and Other", async () => {
  const panel = await openAgents();
  expect(
    panel.getAllByRole("tab").map(({ textContent }) => textContent),
  ).toEqual(["Claude Code", "Cursor", "Codex", "ChatGPT", "Other"]);
  const codex = panel.getByRole("tab", { name: "Codex" });
  fireEvent.click(codex);
  fireEvent.keyDown(codex, { key: "ArrowRight" });
  expect(
    panel.getByRole("tab", { name: "ChatGPT", selected: true }),
  ).toBeTruthy();
});

it("fills the text line from Or ask without sending, and closes the panel", async () => {
  // Live 0.4.53: "› create a token for my CI bot" read as a static quote.
  const panel = await openAgents();
  const ask = panel.getByRole("button", {
    name: "create a token for my CI bot",
  });
  expect(ask.textContent).toBe("›create a token for my CI bot→");
  const sent = TestSocket.current.send.mock.calls.length;
  fireEvent.click(ask);
  expect(screen.queryByRole("dialog", { name: "Agents" })).toBeNull();
  const line = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Workspace command",
  });
  expect(line.value).toBe("create a token for my CI bot");
  expect(document.activeElement).toBe(line);
  expect(line.selectionStart).toBe(line.value.length);
  expect(TestSocket.current.send.mock.calls.length).toBe(sent);
  expect(fetchSession).not.toHaveBeenCalledWith(
    "/api/command",
    expect.anything(),
  );
});

it("shows only connection instructions when the host hides tokens", async () => {
  fetchSession.mockImplementation(async (path: string) =>
    path === "/api/me"
      ? Response.json({
          user: { id: "user-1", email: "user@example.test", name: null },
          workspaceId: "default",
        })
      : agentsApi(path),
  );
  mountHost({ hideScreens: ["tokens"] });
  (await openedSocket()).receive({
    ...snapshot,
    settings: { ...snapshot.settings, agents_connected: 2 },
  });
  fireEvent.click(screen.getByRole("button", { name: "2 agents · idle" }));
  fireEvent.click(screen.getByRole("button", { name: "Manage agents" }));
  const panel = within(screen.getByRole("dialog", { name: "Agents" }));
  expect(panel.getByRole("heading", { name: "Connect an agent" })).toBeTruthy();
  expect(panel.queryByRole("heading", { name: /Connected/ })).toBeNull();
  expect(panel.queryByRole("heading", { name: "Or ask" })).toBeNull();
  expect(panel.queryByText(/appears in the list above/)).toBeNull();
  expect(fetchSession.mock.calls.map(([path]) => path)).toEqual(["/api/me"]);
});

it.each([
  { source: "bubble", next: tomorrow, action: "a different row selection" },
  { source: "label", next: goal, action: "a repeat row selection" },
  { source: "bubble", next: null, action: "no further selection" },
  { source: "touch", next: null, action: "no further selection" },
])(
  "opens a goal from its $source only if its selection is still current ($action)",
  async ({ source, next }) => {
    const standalone = { ...tomorrow, parent_id: null, depth: 1 };
    const { container } = await openWorkspace(undefined, {
      ...snapshot,
      items: [goal, child, standalone],
    });
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const target =
      source === "label"
        ? container.querySelector(
            `[data-label-for="${goal.id}"] .radar-item-title`,
          )!
        : radar.getByRole("button", { name: goal.title });
    const breadcrumb = () =>
      radar.queryByRole("navigation", { name: "Goal breadcrumb" });
    fireEvent(
      target,
      new PointerEvent("click", {
        bubbles: true,
        detail: 1,
        pointerType: source === "touch" ? "touch" : "mouse",
      }),
    );
    expect(breadcrumb()).toBeNull();
    if (next) selectItem(next.title);

    act(() => vi.advanceTimersByTime(ITEM_DOUBLE_TAP_MS));
    if (source !== "touch") {
      expect(breadcrumb()).toBeNull();
      act(() => vi.advanceTimersByTime(1000 - ITEM_DOUBLE_TAP_MS));
    }

    if (next) expect(breadcrumb()).toBeNull();
    else expect(breadcrumb()).toBeTruthy();
    const selected = within(screen.getByRole("region", selectedRegion));
    expect(
      selected.getByRole("button", { name: `Rename ${(next ?? goal).title}` }),
    ).toBeTruthy();
  },
);

it.each(["bubble", "label"] as const)(
  "double-clicks an item through its %s with 750 ms between presses to edit its title",
  async (source) => {
    const { container } = await openWorkspace();
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const field = screen.getByRole("region", { name: "Attention field" });
    const radar = within(field);
    const target =
      source === "bubble"
        ? radar.getByRole("button", { name: goal.title })
        : container.querySelector(
            `[data-label-for="${goal.id}"] .radar-item-title`,
          )!;
    const press = (detail: number) => {
      const pointer = { pointerType: "mouse", pointerId: 1, isPrimary: true };
      fireEvent.pointerDown(target, pointer);
      fireEvent.pointerUp(target, pointer);
      fireEvent.click(target, { detail });
    };
    press(1);
    const card = within(screen.getByRole("region", { name: "Selected item" }));
    expect(card.queryByRole("textbox", { name: "Item title" })).toBeNull();
    act(() => vi.advanceTimersByTime(750));
    expect(target.isConnected).toBe(true);
    press(2);
    fireEvent.doubleClick(target, { detail: 2 });
    act(() => vi.advanceTimersByTime(1000));

    const input = card.getByRole<HTMLInputElement>("textbox", {
      name: "Item title",
    });
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(goal.title.length);
    expect(
      radar.queryByRole("navigation", { name: "Goal breadcrumb" }),
    ).toBeNull();
    expect(field.querySelector("svg > g")?.hasAttribute("transform")).toBe(
      false,
    );
    expect(field.querySelector(".radar-origin")).toBeNull();
    fireEvent.change(input, { target: { value: "Cancelled edit" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(
      card.getByRole("button", { name: `Rename ${goal.title}` }),
    ).toBeTruthy();
    // jsdom does not focus on click; a browser focuses the bubble.
    const bubble = radar.getByRole("button", { name: goal.title });
    bubble.focus();
    fireEvent.doubleClick(target);
    const next = card.getByRole("textbox", { name: "Item title" });
    expect(document.activeElement).toBe(next);
    const sent = TestSocket.current.send.mock.calls.length;
    fireEvent.change(next, { target: { value: "New goal title" } });
    fireEvent.keyDown(next, { key: "Enter" });
    fireEvent.blur(next);
    expect(TestSocket.current.send).toHaveBeenCalledTimes(sent + 1);
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: goal.id, title: "New goal title" },
    });
    expect(card.queryByRole("textbox", { name: "Item title" })).toBeNull();
    // Focus goes back to the bubble that opened the editor.
    expect(document.activeElement).toBe(bubble);
    // Without an opener, focus falls back to the card.
    bubble.blur();
    fireEvent.doubleClick(target);
    const last = card.getByRole("textbox", { name: "Item title" });
    fireEvent.keyDown(last, { key: "Escape" });
    expect(card.queryByRole("textbox", { name: "Item title" })).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("region", { name: "Selected item" }),
    );
  },
);

it("double-taps an item on the radar to edit its title", async () => {
  await openWorkspace();
  const area = screen.getByRole("region", { name: "Attention field" });
  const item = within(area).getByRole("button", { name: goal.title });
  const tap = () =>
    fireEvent(
      item,
      new PointerEvent("click", {
        bubbles: true,
        detail: 1,
        pointerType: "touch",
      }),
    );
  tap();
  expect(screen.queryByRole("textbox", { name: "Item title" })).toBeNull();
  tap();
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Item title" }),
  );
});

it("opens the item card from an attention row, whose title is one click from editing", async () => {
  await openWorkspace();
  const stream = within(
    screen.getByRole("complementary", { name: "Day stream" }),
  );
  fireEvent.click(stream.getByRole("button", { name: goal.title }));
  fireEvent.click(stream.getByRole("button", { name: `Rename ${goal.title}` }));
  expect(document.activeElement).toBe(
    stream.getByRole("textbox", { name: "Item title" }),
  );
});

function rotationPointer(pointerType: string, degrees: number) {
  const angle = (degrees * Math.PI) / 180;
  return {
    pointerType,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    clientX: CENTER.x + 200 * Math.cos(angle),
    clientY: CENTER.y + 200 * Math.sin(angle),
  };
}

function rotationEvent(
  svg: Element,
  name: "pointerDown" | "pointerMove" | "pointerUp",
  pointerType: string,
  degrees: number,
  time: number,
) {
  const event = createEvent[name](svg, rotationPointer(pointerType, degrees));
  Object.defineProperty(event, "timeStamp", { value: time });
  fireEvent(svg, event);
}

/** Each slice's share of the turn, read from the radar's divider lines. */
function radarWeights() {
  const turn = 2 * Math.PI;
  const starts = [
    ...document.querySelectorAll<SVGLineElement>(".radar-sector-line"),
  ].map((line) =>
    Math.atan2(
      Number(line.getAttribute("y2")) - CENTER.y,
      Number(line.getAttribute("x2")) - CENTER.x,
    ),
  );
  if (starts.length < 2) return [1];
  return starts.map(
    (start, index) =>
      (((starts[(index + 1) % starts.length] - start) % turn) + turn) % turn,
  );
}

/** The globe's resting angles for the slices on screen. */
const radarGrid = () => rotationGrid(radarWeights());

/**
 * A pointer over a slice, `fraction` of the way across it clockwise, with the
 * globe at rest `steps` turns from the start.
 */
function slicePointer(
  pointerType: string,
  sector: number,
  fraction = 0.5,
  steps = 0,
) {
  const weights = radarWeights();
  const edges = sliceEdges(weights.length, weights);
  const angle =
    edges[sector] +
    fraction * (edges[sector + 1] - edges[sector]) +
    (radarGrid().angleOf(steps) * Math.PI) / 180;
  return rotationPointer(pointerType, (angle * 180) / Math.PI);
}

/** The snapshot with nothing in Today, so every slice is as wide. */
const evenSnapshot = {
  ...snapshot,
  items: [
    ...snapshot.items.map((item) =>
      item.id === goal.id
        ? { ...item, scheduled_on: tomorrow.scheduled_on }
        : item,
    ),
    // One Backlog item each, so no project has the thin slice of an empty one.
    ...["delivery", "design", "operations"].map((project_id): CanvasItem => ({
      ...goal,
      id: `even-${project_id}`,
      project_id,
      title: `Backlog for ${project_id}`,
      scheduled_on: null,
      status: "queued" as const,
      handoff: 0,
      progress: { done: 0, total: 0 },
    })),
  ],
};

const rotationProjects = [
  project,
  { ...project, id: "delivery", name: "Delivery", sort: 1 },
  { ...project, id: "design", name: "Design", sort: 2 },
  { ...project, id: "operations", name: "Operations", sort: 3 },
];

describe("project order on the radar rim", () => {
  async function openRim(projects = rotationProjects) {
    keepEmptySlices(...projects.map(({ id }) => id));
    const view = await openWorkspace(undefined, { ...evenSnapshot, projects });
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const svg = view.container.querySelector(".radar-svg")!;
    return {
      ...view,
      radar,
      label: (name: string) =>
        radar.getByRole("button", { name: `Edit ${name}` }),
      // Labels by the sector they are drawn in, including a drag's preview.
      order: () =>
        [
          ...view.container.querySelectorAll<SVGElement>(
            ".radar-project-rim[data-sector]",
          ),
        ]
          .sort((a, b) => Number(a.dataset.sector) - Number(b.dataset.sector))
          .map(
            (element) =>
              element.querySelector<SVGElement>("[data-project-label]")!.dataset
                .projectLabel,
          ),
      lifted: () => view.container.querySelector("[data-lifted]"),
      rotation: () =>
        parseFloat(
          svg.parentElement!.style.getPropertyValue("--radar-rotation"),
        ),
      sent: () => TestSocket.current.send.mock.calls.length,
    };
  }

  it("lifts a label after a touch hold and drops it into a new sector with one move", async () => {
    const rim = await openRim();
    const label = rim.label("Operations");
    const before = rim.sent();
    const over = slicePointer("touch", 1, 0.67);
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(label, slicePointer("touch", 3));
      expect(rim.lifted()).toBeNull();
      act(() => vi.advanceTimersByTime(450));
      expect(rim.lifted()?.contains(label)).toBe(true);
      expect(
        rim.container.querySelector(".radar-sector-lifted"),
      ).not.toBeNull();
      fireEvent.pointerMove(label, over);
      // The preview opens a gap: Operations takes Delivery's sector.
      expect(rim.order()).toEqual([
        "inbox",
        "operations",
        "delivery",
        "design",
      ]);
      fireEvent.pointerUp(label, over);
    } finally {
      vi.useRealTimers();
    }
    expect(rim.sent()).toBe(before + 1);
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "MOVE_PROJECT",
      input: { project_id: "operations", before: "delivery" },
    });
    // Applied at once, before the server answers, without turning the globe.
    expect(rim.order()).toEqual(["inbox", "operations", "delivery", "design"]);
    expect(rim.lifted()).toBeNull();
    expect(rim.rotation()).toBe(0);
    expect(
      rim.radar.getByText("Moved Operations to position 1 of 3."),
    ).toBeDefined();
    fireEvent.click(label, { detail: 1 });
    expect(
      rim.radar.queryByRole("textbox", { name: "Project name" }),
    ).toBeNull();
  });

  it("starts a mouse drag past six pixels, keeps a click for the popover, and cancels on Escape", async () => {
    const rim = await openRim();
    const label = rim.label("Delivery");
    const before = rim.sent();
    const press = slicePointer("mouse", 1);
    const far = slicePointer("mouse", 3, 0.22);
    const home = slicePointer("mouse", 1, 0.55);
    const inboxStart = slicePointer("mouse", 0, 0.33);
    const inboxEnd = slicePointer("mouse", 0, 0.78);
    fireEvent.pointerDown(label, press);
    fireEvent.pointerMove(label, { ...press, clientX: press.clientX + 3 });
    expect(rim.lifted()).toBeNull();
    fireEvent.pointerUp(label, press);
    fireEvent.click(label, { detail: 1 });
    expect(
      rim.radar.getByRole("textbox", { name: "Project name" }),
    ).toBeDefined();
    fireEvent.keyDown(
      rim.radar.getByRole("textbox", { name: "Project name" }),
      { key: "Escape" },
    );

    fireEvent.pointerDown(label, press);
    fireEvent.pointerMove(label, far);
    expect(rim.lifted()).not.toBeNull();
    expect(rim.order()).toEqual(["inbox", "design", "operations", "delivery"]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(rim.lifted()).toBeNull();
    expect(rim.order()).toEqual(["inbox", "delivery", "design", "operations"]);
    fireEvent.pointerUp(label, far);
    expect(rim.sent()).toBe(before);

    // Back over its own sector, a drop sends nothing.
    fireEvent.pointerDown(label, press);
    fireEvent.pointerMove(label, far);
    fireEvent.pointerMove(label, home);
    fireEvent.pointerUp(label, home);
    expect(rim.sent()).toBe(before);
    // Inbox is not a drop target: over it, the nearer neighbour wins.
    fireEvent.pointerDown(label, press);
    fireEvent.pointerMove(label, inboxStart);
    expect(rim.order()).toEqual(["inbox", "design", "operations", "delivery"]);
    fireEvent.pointerMove(label, inboxEnd);
    expect(rim.order()).toEqual(["inbox", "delivery", "design", "operations"]);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(label, inboxEnd);
    expect(rim.sent()).toBe(before);
  });

  it("moves a focused label one place with Alt+Arrow and keeps the top project at the top", async () => {
    localStorage.setItem("heed.radarRotationSteps", "1");
    const rim = await openRim();
    // One step clockwise puts Operations, the last sector, at the top.
    expect(rim.rotation()).toBe(90);
    const label = rim.label("Delivery");
    label.focus();
    fireEvent.keyDown(label, { key: "ArrowRight", altKey: true });
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "MOVE_PROJECT",
      input: { project_id: "delivery", after: "design" },
    });
    expect(rim.order()).toEqual(["inbox", "design", "delivery", "operations"]);
    expect(document.activeElement).toBe(rim.label("Delivery"));
    expect(
      rim.radar.getByText("Moved Delivery to position 2 of 3."),
    ).toBeDefined();
    expect(rim.rotation()).toBe(90);

    // At the first sector, Alt+ArrowLeft passes Inbox around the wrap to the
    // last sector. Operations moves away from the top; the globe turns so it
    // stays there.
    fireEvent.keyDown(rim.label("Design"), { key: "ArrowLeft", altKey: true });
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "MOVE_PROJECT",
      input: { project_id: "design", after: "operations" },
    });
    expect(rim.order()).toEqual(["inbox", "delivery", "operations", "design"]);
    expect(
      rim.radar.getByText("Moved Design to position 3 of 3."),
    ).toBeDefined();
    expect(rim.rotation()).toBe(180);
    expect(localStorage.getItem("heed.radarRotationSteps")).toBe("2");
  });

  it("drops across the wrap without moving an untouched project past Inbox", async () => {
    // The seeded workspace: Inbox sits in the middle of seven sectors.
    const names = [
      "Clients",
      "Goforex",
      "Heed",
      "Inbox",
      "Mcptest",
      "Propr",
      "Zupaflow",
    ];
    const rim = await openRim(
      names.map((name, sort) =>
        name === "Inbox"
          ? { ...project, sort }
          : { ...project, id: name.toLowerCase(), name, sort },
      ),
    );
    const label = rim.label("Propr");
    const before = rim.sent();
    const release = slicePointer("mouse", 0, 0.69);
    // Seven equal sectors run clockwise from the one centred at the top;
    // Propr is the sixth. Drag it clockwise past Zupaflow and release just
    // past the wrap, over Clients' sector.
    fireEvent.pointerDown(label, slicePointer("mouse", 5));
    fireEvent.pointerMove(label, slicePointer("mouse", 5, 0.83));
    fireEvent.pointerMove(label, slicePointer("mouse", 6));
    const previewed = rim.order();
    expect(previewed).toEqual([
      "clients",
      "goforex",
      "heed",
      "inbox",
      "mcptest",
      "zupaflow",
      "propr",
    ]);
    fireEvent.pointerMove(label, release);
    expect(rim.order()).toEqual(previewed);
    fireEvent.pointerUp(label, release);
    expect(rim.sent()).toBe(before + 1);
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "MOVE_PROJECT",
      input: { project_id: "propr", after: "zupaflow" },
    });
    // Heed keeps Goforex and Inbox as neighbours, and the globe doesn't turn.
    expect(rim.order()).toEqual(previewed);
    expect(rim.rotation()).toBe(0);
    expect(
      rim.radar.getByText("Moved Propr to position 6 of 6."),
    ).toBeDefined();
  });

  it("steps around the wrap with Alt+Arrow without moving Inbox's neighbours", async () => {
    const names = ["Clients", "Inbox", "Goforex", "Heed", "Zupaflow"];
    const rim = await openRim(
      names.map((name, sort) =>
        name === "Inbox"
          ? { ...project, sort }
          : { ...project, id: name.toLowerCase(), name, sort },
      ),
    );
    // One sector back from Goforex passes Inbox into the wrap gap before
    // Clients. Placing it last keeps Clients beside Inbox.
    fireEvent.keyDown(rim.label("Goforex"), { key: "ArrowLeft", altKey: true });
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "MOVE_PROJECT",
      input: { project_id: "goforex", after: "zupaflow" },
    });
    expect(rim.order()).toEqual([
      "clients",
      "inbox",
      "heed",
      "zupaflow",
      "goforex",
    ]);
    expect(document.activeElement).toBe(rim.label("Goforex"));
    expect(
      rim.radar.getByText("Moved Goforex to position 4 of 4."),
    ).toBeDefined();
    expect(rim.rotation()).toBe(0);

    // From the last sector, Alt+ArrowRight crosses the wrap and Inbox back.
    fireEvent.keyDown(rim.label("Goforex"), {
      key: "ArrowRight",
      altKey: true,
    });
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "MOVE_PROJECT",
      input: { project_id: "goforex", after: "clients" },
    });
    expect(rim.order()).toEqual([
      "clients",
      "inbox",
      "goforex",
      "heed",
      "zupaflow",
    ]);
    expect(rim.rotation()).toBe(0);
  });

  it("disables label dragging while magnified", async () => {
    const rim = await openRim();
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const label = rim.label("Delivery");
    fireEvent.pointerDown(label, rotationPointer("mouse", 45));
    fireEvent.pointerMove(label, rotationPointer("mouse", 200));
    expect(rim.lifted()).toBeNull();
    fireEvent.pointerUp(label, rotationPointer("mouse", 200));
  });
});

it.each(["mouse", "touch"])(
  "snaps a %s drag, stores steps across a project count change, and cancels or resets",
  async (pointerType) => {
    mockViewport(true, true);
    localStorage.setItem("heed.radarRotationSteps", "1");
    const { container } = await openWorkspace(undefined, {
      ...evenSnapshot,
      projects: rotationProjects,
    });
    const svg = container.querySelector(".radar-svg")!;
    const chart = svg.parentElement!;
    const rotation = () =>
      parseFloat(chart.style.getPropertyValue("--radar-rotation"));
    const steps = () => localStorage.getItem("heed.radarRotationSteps");
    expect(rotation()).toBe(90);
    expect(steps()).toBe("1");

    rotationEvent(svg, "pointerDown", pointerType, 0, 0);
    rotationEvent(svg, "pointerMove", pointerType, 8, 120);
    expect(chart.dataset.rotating).toBe("true");
    rotationEvent(svg, "pointerUp", pointerType, 8, 250);
    expect(chart.dataset.rotating).toBeUndefined();
    expect(rotation()).toBe(180);
    expect(steps()).toBe("2");
    fireEvent.click(svg, { detail: 1 });
    expect(container.querySelector(".radar-start-bubble")).toBeNull();

    if (pointerType === "touch") {
      fireEvent.pointerDown(svg, rotationPointer(pointerType, 0));
      fireEvent.pointerMove(svg, rotationPointer(pointerType, 90));
      fireEvent.pointerDown(svg, {
        ...rotationPointer(pointerType, 90),
        pointerId: 2,
        isPrimary: false,
      });
      expect(rotation()).toBe(180);
      expect(chart.dataset.rotating).toBeUndefined();
    }

    fireEvent.pointerDown(svg, rotationPointer(pointerType, 0));
    fireEvent.pointerMove(svg, rotationPointer(pointerType, 90));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(svg, rotationPointer(pointerType, 90));
    expect(rotation()).toBe(180);
    expect(steps()).toBe("2");

    TestSocket.current.receive({
      type: "PROJECT_UPSERT",
      seq: 2,
      project: { ...rotationProjects[3], hidden: 1 },
    });
    expect(rotation()).toBe(240);
    expect(steps()).toBe("2");
    fireEvent.keyDown(window, { key: "Home" });
    expect(rotation()).toBe(0);
    expect(steps()).toBe("0");
  },
);

it.each([
  ["mouse", 41, 300, -2],
  ["touch", 40, 380, -1],
] as const)(
  "settles a reversed %s drag in its turning direction",
  async (pointerType, releaseAngle, releaseTime, expectedSteps) => {
    mockViewport(true, true);
    const { container } = await openWorkspace(undefined, {
      ...evenSnapshot,
      projects: rotationProjects,
    });
    const svg = container.querySelector(".radar-svg")!;

    rotationEvent(svg, "pointerDown", pointerType, 0, 0);
    rotationEvent(svg, "pointerMove", pointerType, 110, 200);
    rotationEvent(svg, "pointerMove", pointerType, 40, 260);
    rotationEvent(svg, "pointerUp", pointerType, releaseAngle, releaseTime);

    expect(svg.parentElement!.style.getPropertyValue("--radar-rotation")).toBe(
      `${expectedSteps * 90}deg`,
    );
    expect(localStorage.getItem("heed.radarRotationSteps")).toBe(
      String(expectedSteps),
    );
  },
);

it("coasts after a fast touch release and interrupts motion at the current angle", async () => {
  const { container } = await openWorkspace(undefined, {
    ...evenSnapshot,
    projects: rotationProjects,
  });
  const svg = container.querySelector(".radar-svg")!;
  const chart = svg.parentElement!;
  const rotation = () =>
    parseFloat(chart.style.getPropertyValue("--radar-rotation"));
  const steps = () => localStorage.getItem("heed.radarRotationSteps");
  let time = 0;
  let id = 0;
  const frames = new Map<number, FrameRequestCallback>();
  vi.spyOn(performance, "now").mockImplementation(() => time);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  function advance(to: number) {
    time = to;
    const pending = [...frames.values()];
    frames.clear();
    act(() => pending.forEach((frame) => frame(time)));
  }
  function flick() {
    rotationEvent(svg, "pointerDown", "touch", 0, time);
    rotationEvent(svg, "pointerMove", "touch", 20, time + 20);
    rotationEvent(svg, "pointerUp", "touch", 40, time + 40);
  }

  flick();
  expect(rotation()).toBeCloseTo(40);
  advance(70);
  const midCoast = rotation();
  expect(midCoast).toBeGreaterThan(40);
  expect(midCoast).toBeLessThan(180);
  fireEvent.pointerDown(svg, rotationPointer("touch", 0));
  advance(1000);
  expect(rotation()).toBe(midCoast);

  fireEvent.pointerMove(svg, rotationPointer("touch", 20));
  advance(1020);
  expect(rotation()).toBeCloseTo(midCoast + 20);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(rotation()).toBe(midCoast);
  expect(steps()).toBeNull();

  fireEvent.keyDown(window, { key: "Home" });
  expect(rotation()).toBe(midCoast);
  advance(1600);
  expect(rotation()).toBe(0);
  flick();
  advance(2300);
  expect(rotation()).toBe(270);
  expect(steps()).toBe("3");
});

function loadStyles(file: string) {
  // jsdom does not hit-test SVG. Load the real stylesheet to check whether
  // the browser can target each label before dispatching pointer events.
  const style = document.createElement("style");
  style.textContent = readFileSync(`${import.meta.dirname}/${file}`, "utf8");
  document.head.append(style);
  onTestFinished(() => style.remove());
}

it("marks each item's state with one corner badge and dims the rest while one is selected", async () => {
  loadStyles("radar.css");
  mockRadarSize(800, 655);
  const base = { ...goal, progress: { done: 0, total: 0 } };
  const items = [
    {
      ...base,
      id: "needs",
      title: "Approve copy",
      handoff: 1 as const,
      handoff_note: "Which headline?",
    },
    {
      ...base,
      id: "working",
      title: "Chart analyser",
      status: "active" as const,
      last_heartbeat_at: "2024-04-03T11:58:00Z",
    },
    {
      ...base,
      id: "blocked",
      title: "Article visual",
      status: "blocked" as const,
    },
    { ...base, id: "idle", title: "Tweet notes" },
  ];
  const { container } = await openWorkspace(undefined, { ...snapshot, items });
  const svg = container.querySelector(".radar-svg")!;
  const chart = svg.parentElement!;
  const bubble = (id: string) =>
    svg.querySelector<SVGGElement>(`[data-radar-bubble="${id}"]`)!;
  const badges = (id: string) =>
    [...bubble(id).querySelectorAll<SVGGElement>(".radar-state-badge")].map(
      (badge) => badge.dataset.state,
    );
  expect(badges("needs")).toEqual(["needs"]);
  expect(badges("working")).toEqual(["working"]);
  expect(badges("blocked")).toEqual(["blocked"]);
  expect(badges("idle")).toEqual([]);
  // Each carries a glyph, so it reads without its colour.
  expect(
    bubble("needs").querySelector(".radar-state-badge text")?.textContent,
  ).toBe("!");
  expect(
    bubble("working").querySelector(".radar-state-badge path"),
  ).toBeTruthy();
  expect(bubble("working").querySelector(".radar-badge-pulse")).toBeTruthy();
  expect(
    bubble("blocked").querySelector(".radar-state-badge .radar-badge-shackle"),
  ).toBeTruthy();
  // No other state strokes: no dashed, double or orbiting rings.
  expect(
    svg.querySelector(".radar-state, .radar-rollup, .radar-pulse"),
  ).toBeNull();
  expect(svg.querySelector(".radar-selection")).toBeNull();
  expect(chart.hasAttribute("data-selecting")).toBe(false);
  fireEvent.click(bubble("idle"));
  expect(chart.hasAttribute("data-selecting")).toBe(true);
  const node = (id: string) => bubble(id).closest(".radar-node")!;
  const label = (id: string) => svg.querySelector(`[data-label-for="${id}"]`)!;
  expect(node("idle").querySelectorAll(".radar-selection")).toHaveLength(1);
  expect(node("idle").querySelectorAll(".radar-selection-gap")).toHaveLength(1);
  expect(label("idle").getAttribute("data-kind")).toBe("selected");
  expect(getComputedStyle(node("idle")).filter).not.toContain("opacity");
  expect(getComputedStyle(label("idle")).filter).not.toContain("opacity");
  for (const id of ["needs", "working", "blocked"]) {
    expect(getComputedStyle(node(id)).filter).toBe("opacity(0.5)");
    expect(getComputedStyle(label(id)).filter).toBe("opacity(0.5)");
  }
  fireEvent.click(svg);
  expect(chart.hasAttribute("data-selecting")).toBe(false);
});

const reviewDimmed: ReadonlySet<string> = new Set(["needs", "blocked"]);

it("dims the host's dimmed items and rings its highlighted one", async () => {
  loadStyles("radar.css");
  mockRadarSize(800, 655);
  // A host in review mode passes these to the radar lens.
  const radar = lensRegistry[0];
  const Radar = radar.component;
  const reviewing: Lens = {
    ...radar,
    component: (props) => (
      <Radar {...props} dimmedIds={reviewDimmed} highlightedId="idle" />
    ),
  };
  const base = { ...goal, progress: { done: 0, total: 0 } };
  const items = [
    { ...base, id: "needs", title: "Approve copy" },
    { ...base, id: "blocked", title: "Article visual" },
    { ...base, id: "idle", title: "Tweet notes" },
    { ...base, id: "other", title: "Chart analyser" },
  ];
  const { container } = await openWorkspace([reviewing], {
    ...snapshot,
    items,
  });
  const svg = container.querySelector(".radar-svg")!;
  const node = (id: string) =>
    svg.querySelector(`[data-radar-bubble="${id}"]`)!.closest(".radar-node")!;
  const label = (id: string) => svg.querySelector(`[data-label-for="${id}"]`)!;
  for (const id of ["needs", "blocked"]) {
    expect(getComputedStyle(node(id)).filter).toBe("opacity(0.5)");
    expect(getComputedStyle(label(id)).filter).toBe("opacity(0.5)");
  }
  for (const id of ["idle", "other"]) {
    expect(getComputedStyle(node(id)).filter).not.toContain("opacity");
    expect(getComputedStyle(label(id)).filter).not.toContain("opacity");
  }
  // The highlighted item carries the selection ring without being selected.
  expect(node("idle").querySelectorAll(".radar-selection")).toHaveLength(1);
  expect(svg.querySelectorAll(".radar-selection")).toHaveLength(1);
  expect(
    svg
      .querySelector('[data-radar-bubble="idle"]')!
      .getAttribute("aria-pressed"),
  ).toBe("false");
  // Selecting another item rings both; the highlighted one does not dim.
  fireEvent.click(svg.querySelector('[data-radar-bubble="other"]')!);
  expect(svg.querySelectorAll(".radar-selection")).toHaveLength(2);
  expect(getComputedStyle(node("idle")).filter).not.toContain("opacity");
  expect(getComputedStyle(node("needs")).filter).toBe("opacity(0.5)");
});

it("labels outer items whose line would cut their title to a stub", async () => {
  mockRadarSize(800, 655);
  const radar = lensRegistry[0];
  const Radar = radar.component;
  const reviewing: Lens = {
    ...radar,
    component: (props) => <Radar {...props} highlightedId="stub" />,
  };
  const base = {
    ...goal,
    progress: { done: 0, total: 0 },
    short_title: null,
    scheduled_on: null,
  };
  const title = "Add reconciliation checks";
  const { container } = await openWorkspace([reviewing], {
    ...snapshot,
    items: [
      { ...base, id: "stub", title },
      { ...base, id: "plain", title },
    ],
  });
  const svg = container.querySelector(".radar-svg")!;
  // Both sit unscheduled in Backlog, where the line's cut would be a stub
  // like "Add…": each shows its shortest readable cut instead, highlighted
  // or not, and no "+N" stands in for a label.
  for (const id of ["stub", "plain"]) {
    const label = svg.querySelector(`[data-label-for="${id}"]`);
    expect(label?.getAttribute("data-kind")).toBe("outer");
    const text = [...label!.querySelectorAll(".radar-item-title tspan")]
      .map((line) => line.textContent)
      .join(" ");
    expect(text).toBe("Add reconciliation…");
  }
  expect(svg.querySelector("[data-radar-more]")).toBeNull();
});

it("keeps an outer label compact when its bubble is too small for the token", async () => {
  mockRadarSize(390, 365);
  // Progress and a set time: progress would be the token, and the time stays
  // on a Today sub-line, but an unfocused outer band has no sub-line.
  const outer = {
    ...goal,
    id: "outer-timed",
    title: "Reconcile the quarterly supplier invoices with the ledger",
    short_title: null,
    priority: 1,
    scheduled_on: "2024-06-12",
    time_type: "fixed" as const,
    time_at: "2024-06-12T14:00:00Z",
    progress: { done: 1, total: 3 },
  };
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    items: [outer, tomorrow],
  });
  const svg = container.querySelector(".radar-svg")!;
  const bubble = svg.querySelector('[data-radar-bubble="outer-timed"]')!;
  expect(bubble.querySelector(".radar-bubble-token")).toBeNull();
  const label = svg.querySelector('[data-label-for="outer-timed"]')!;
  expect(label.getAttribute("data-kind")).toBe("outer");
  expect(label.querySelector(".radar-item-sub")).toBeNull();
  expect(label.querySelectorAll(".radar-item-title tspan")).toHaveLength(1);
});

it("rolls a blocked or working descendant's badge up past a reopened one", async () => {
  mockRadarSize(800, 655);
  const parent = (id: string) => ({
    ...goal,
    id,
    title: `Parent ${id}`,
    progress: { done: 0, total: 2 },
  });
  const under = (parentId: string, id: string, extra: Partial<CanvasItem>) => ({
    ...goal,
    id,
    title: `Child ${id}`,
    parent_id: parentId,
    depth: 2,
    progress: { done: 0, total: 0 },
    ...extra,
  });
  const reopened = { reopen_count: 1 };
  const items = [
    parent("p-blocked"),
    under("p-blocked", "b1", reopened),
    under("p-blocked", "b2", { status: "blocked" }),
    parent("p-working"),
    under("p-working", "w1", reopened),
    under("p-working", "w2", {
      status: "active",
      last_heartbeat_at: "2024-04-03T11:58:00Z",
    }),
    parent("p-reopened"),
    under("p-reopened", "r1", reopened),
  ];
  const { container } = await openWorkspace(undefined, { ...snapshot, items });
  const badges = (id: string) =>
    [
      ...container.querySelectorAll<SVGGElement>(
        `[data-radar-bubble="${id}"] .radar-state-badge`,
      ),
    ].map((badge) => badge.dataset.state);
  expect(badges("p-blocked")).toEqual(["blocked"]);
  expect(badges("p-working")).toEqual(["working"]);
  // Reopened has no badge of its own, so it rolls up to none.
  expect(badges("p-reopened")).toEqual([]);
  // The description still names the roll-up ring.
  expect(
    container
      .querySelector(`[data-radar-bubble="p-blocked"]`)
      ?.getAttribute("aria-description"),
  ).toContain("Descendants: Reopened");
});

it("labels projects outside the circle as badge, name and count, Inbox with IN", async () => {
  const zupaflow = {
    ...project,
    id: "zupaflow",
    name: "Zupaflow",
    color: "green" as const,
    sort: 1,
  };
  const design = { ...project, id: "design", name: "Design", sort: 2 };
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, zupaflow, design],
    items: [
      goal,
      { ...goal, id: "z1", title: "Plan it", project_id: zupaflow.id },
      { ...goal, id: "z2", title: "Ship it", project_id: zupaflow.id },
    ],
  });
  const svg = container.querySelector(".radar-svg")!;
  const rims = [...svg.querySelectorAll<SVGGElement>(".radar-project-rim")];
  const read = (rim: Element) => ({
    badge: rim.querySelector(".radar-project-badge")!.textContent,
    name: rim.querySelector(".radar-project-name")!.textContent,
    count: rim.querySelector(".radar-project-count")!.textContent,
  });
  const byName = new Map(rims.map((rim) => [read(rim).name, rim]));
  expect(read(byName.get("Inbox")!)).toEqual({
    badge: "IN",
    name: "Inbox",
    count: "· 1",
  });
  expect(read(byName.get("Zupaflow")!)).toEqual({
    badge: "ZU",
    name: "Zupaflow",
    count: "· 2",
  });
  // Design has nothing on the radar: no slice and no rim label.
  expect(byName.has("Design")).toBe(false);
  // The same format on every side, the leader in the project's colour.
  const zupa = byName.get("Zupaflow")!;
  expect(zupa.dataset.project).toBe("green");
  expect(zupa.querySelector(".radar-project-leader")).toBeTruthy();
  expect(
    byName
      .get("Inbox")!
      .querySelector(".radar-project-badge")!
      .hasAttribute("data-project"),
  ).toBe(false);
  // Zupaflow has two Today items, so its slice is the wider.
  const spans = radarWeights();
  expect(spans).toHaveLength(2);
  expect(spans[1]).toBeGreaterThan(spans[0]);
  // Hovering a label tints its whole slice.
  fireEvent.pointerEnter(zupa);
  const slice = (sector: number) =>
    svg.querySelector(`.radar-slice[data-sector="${sector}"]`)!;
  expect(slice(1).hasAttribute("data-hover")).toBe(true);
  expect(slice(0).hasAttribute("data-hover")).toBe(false);
  fireEvent.pointerLeave(zupa);
  expect(slice(1).hasAttribute("data-hover")).toBe(false);
});

it("leaves empty projects off the radar without counting them as hidden", async () => {
  mockViewport(true, true);
  mockRadarSize(800, 655);
  const zupaflow = { ...project, id: "zupaflow", name: "Zupaflow", sort: 1 };
  const acme = { ...project, id: "acme", name: "Acme", sort: 2 };
  const design = { ...project, id: "design", name: "Design", sort: 3 };
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, zupaflow, acme, design],
    items: [
      { ...goal, id: "z1", title: "Plan it", project_id: zupaflow.id },
      { ...goal, id: "z2", title: "Ship it", project_id: zupaflow.id },
      {
        ...goal,
        id: "d1",
        title: "Sketch it",
        project_id: design.id,
        scheduled_on: null,
      },
    ],
  });
  const svg = container.querySelector(".radar-svg")!;
  const rimNames = () =>
    [...svg.querySelectorAll(".radar-project-rim .radar-project-name")].map(
      (name) => name.textContent,
    );
  // Inbox and Acme have nothing drawn: no slice, no rim label, no leader.
  expect(rimNames()).toEqual(["Zupaflow", "Design"]);
  expect(radarWeights()).toHaveLength(2);
  const weights = [sliceWeight(2), sliceWeight(0)];
  const total = weights[0] + weights[1];
  for (const [index, span] of radarWeights().entries())
    expect(span).toBeCloseTo((2 * Math.PI * weights[index]) / total);

  // Rotation snaps to the boundaries that remain.
  const chart = svg.parentElement!;
  const angle = () =>
    parseFloat(chart.style.getPropertyValue("--radar-rotation"));
  rotationEvent(svg, "pointerDown", "mouse", 0, 0);
  rotationEvent(svg, "pointerMove", "mouse", 30, 200);
  rotationEvent(svg, "pointerUp", "mouse", 30, 350);
  const grid = rotationGrid(weights);
  expect(angle()).toBeCloseTo(grid.angleOf(1));
  expect(angle()).not.toBeCloseTo(
    rotationGrid([EMPTY_SLICE_WEIGHT, ...weights, EMPTY_SLICE_WEIGHT]).angleOf(
      1,
    ),
  );

  // Nothing is hidden: the header has no "N hidden", and the Hidden items
  // panel says so instead of listing the empty projects as hidden.
  expect(screen.queryByRole("button", { name: /hidden/ })).toBeNull();
  expect(document.querySelector(".day-counts")?.textContent).not.toMatch(
    /hidden/,
  );
  await sendCommand("hidden items");
  const panel = within(screen.getByRole("dialog", { name: "Hidden items" }));
  expect(panel.getByText("Nothing is hidden.")).toBeTruthy();
  expect(panel.queryByText(/\(empty\)/)).toBeNull();
  fireEvent.click(panel.getByRole("button", { name: "Close" }));

  // Once something is hidden, its popover offers the empty ones' slices back.
  act(() =>
    TestSocket.current.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: {
        ...goal,
        id: "z2",
        title: "Ship it",
        project_id: zupaflow.id,
        hidden: 1,
      },
    } as SocketMessage),
  );
  fireEvent.click(screen.getByRole("button", { name: "1 hidden" }));
  const popover = within(screen.getByRole("dialog", { name: "Hidden" }));
  fireEvent.click(popover.getByRole("button", { name: "Show Inbox (empty)" }));
  // Shown on this device: Inbox takes a thin slice and its "· 0" label again.
  expect(rimNames()).toEqual(["Inbox", "Zupaflow", "Design"]);
  expect(radarWeights()).toHaveLength(3);
  expect(JSON.parse(localStorage.getItem("heed.shownEmptyProjects")!)).toEqual([
    "inbox",
  ]);
});

it("frames the radar with its key and zoom group, and counts hidden projects in the header", async () => {
  const hidden = {
    ...project,
    id: "old",
    name: "Old",
    sort: 1,
    hidden: 1 as const,
  };
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    projects: [project, hidden],
  });
  const frame = container.querySelector(".radar-frame")!;
  const footer = within(frame.querySelector<HTMLElement>(".radar-footer")!);
  const key = within(footer.getByRole("list", { name: "Key" }));
  expect(key.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "!needs you",
    "agent working",
    "blocked",
    "waiting",
  ]);
  const zoom = footer.getByRole("group", { name: "Radar zoom" });
  expect(
    within(zoom)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Today", "−", "Reset", "+"]);
  // The hidden count sits in the header's count line.
  const count = screen.getByRole("button", { name: "1 hidden" });
  expect(count.closest(".day-counts")).toBeTruthy();
  expect(frame.contains(count)).toBe(false);
  fireEvent.click(count);
  expect(screen.getByRole("button", { name: "Show Old" })).toBeTruthy();
});

it("lets pointer events through the globe shading", async () => {
  loadStyles("radar.css");
  const { container } = await openWorkspace();
  const shade = container.querySelector(".radar-sphere-shade")!;
  expect(getComputedStyle(shade).pointerEvents).toBe("none");
});

it.each([false, true])(
  "shows project badges only inside mixed-project goals (mixed: %s)",
  async (mixed) => {
    mockRadarSize(800, 655);
    const delivery = rotationProjects[1];
    const design = rotationProjects[2];
    keepEmptySlices(project.id, design.id);
    const { container } = await openWorkspace(undefined, {
      ...snapshot,
      projects: [project, delivery, design],
      items: [
        { ...goal, project_id: delivery.id, priority: 10 },
        { ...child, project_id: delivery.id, priority: 10 },
        {
          ...tomorrow,
          project_id: mixed ? design.id : delivery.id,
          priority: 10,
        },
      ],
    });
    const radar = container.querySelector(".radar-svg")!;
    const parent = radar.querySelector(`[data-radar-bubble="${goal.id}"]`)!;
    expect(
      parent.querySelector(".radar-disc")?.hasAttribute("data-project"),
    ).toBe(true);
    expect(parent.querySelector(".radar-project-badge")).toBeNull();
    // Every project label has its badge; Inbox's reads IN.
    expect(
      radar.querySelectorAll(".radar-project-labels .radar-project-badge"),
    ).toHaveLength(3);

    fireEvent.click(parent);
    expect(
      container.querySelectorAll(".radar-bubble .radar-project-badge"),
    ).toHaveLength(mixed ? 2 : 0);
  },
);

it("counter-rotates the bubble, badges and title after a two-step drag", async () => {
  mockViewport(true, true);
  mockRadarSize(800, 655);
  loadStyles("radar.css");
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    projects: [
      ...rotationProjects,
      { ...project, id: "ops", name: "Ops", sort: 4 },
    ],
    settings: { ...snapshot.settings, tag_shapes: { ops: "hexagon" } },
    items: [
      {
        ...goal,
        project_id: "delivery",
        priority: 10,
        tags: '["ops"]',
        time_type: "fixed",
        time_at: "2024-04-03T14:00:00Z",
      },
      { ...child, project_id: "delivery" },
      // A Backlog item each, so no slice is an empty project's thin one.
      ...["inbox", "design", "operations", "ops"].map(
        (project_id): CanvasItem => ({
          ...goal,
          id: `filler-${project_id}`,
          project_id,
          title: `Backlog for ${project_id}`,
          scheduled_on: null,
          progress: { done: 0, total: 0 },
        }),
      ),
    ],
  });
  const svg = container.querySelector(".radar-svg")!;
  const chart = svg.parentElement!;
  const scene = svg.querySelector<SVGGElement>(".radar-scene")!;
  const bubble = svg.querySelector(`[data-radar-bubble="${goal.id}"]`)!;
  const title = svg.querySelector(`[data-label-for="${goal.id}"]`)!;
  const node = bubble.closest(".radar-node")!;
  const position = node.getAttribute("transform");

  rotationEvent(svg, "pointerDown", "mouse", 0, 0);
  rotationEvent(svg, "pointerMove", "mouse", 100, 300);
  rotationEvent(svg, "pointerUp", "mouse", 100, 450);

  expect(localStorage.getItem("heed.radarRotationSteps")).toBe("2");
  const turn = chart.style.getPropertyValue("--radar-rotation");
  expect(parseFloat(turn)).toBeCloseTo(radarGrid().angleOf(2));
  expect(scene.style.transform).toContain("rotate(var(--radar-rotation))");
  expect(node.getAttribute("transform")).toBe(position);
  expect(bubble.querySelector("path.radar-disc")).toBeTruthy();
  // Progress goes inside the bubble and the fixed time reads under the title,
  // which stays upright.
  expect(bubble.querySelector(".radar-bubble-token")?.textContent).toBe("0/2");
  expect(title.querySelector(".radar-item-sub")?.textContent).toBe("14:00");
  const counterTurn = (element: Element) =>
    Number(
      getComputedStyle(element).transform.match(/rotate\((-?[\d.]+)deg\)/)![1],
    );
  expect(counterTurn(node)).toBeCloseTo(-parseFloat(turn), 2);
  expect(counterTurn(title)).toBeCloseTo(-parseFloat(turn), 2);
});

it("keeps project labels and logos inside the viewBox at every resting angle", async () => {
  mockViewport(true, true);
  mockRadarSize(800, 655);
  const { container } = await openWorkspace(undefined, {
    ...evenSnapshot,
    projects: rotationProjects.map((entry) => ({
      ...entry,
      logo: entry.id === "inbox" ? undefined : "data:image/png;base64,AA==",
    })),
  });
  const svg = container.querySelector(".radar-svg")!;
  function expectRimInside() {
    const [left, top, sceneWidth, sceneHeight] = svg
      .getAttribute("viewBox")!
      .split(" ")
      .map(Number);
    const scale = 800 / sceneWidth;
    for (const rim of svg.querySelectorAll(".radar-project-rim")) {
      const [x, y] = rim
        .querySelector(":scope > g")!
        .getAttribute("transform")!
        .slice("translate(".length, -1)
        .split(",")
        .map(Number);
      const text = rim.querySelector(".radar-project-label")!;
      const name = text.querySelector(".radar-project-name")!.textContent;
      const count = text.querySelector(".radar-project-count")!.textContent;
      // The label's right end: the name and count after the badge.
      const right =
        x +
        Number(text.getAttribute("x")) +
        (labelWidth(name, 14.5) + 6 + count.length * 12 * 0.6) / scale;
      expect(x).toBeGreaterThanOrEqual(left);
      expect(right).toBeLessThanOrEqual(left + sceneWidth + 1e-6);
      expect(y - 9 / scale).toBeGreaterThanOrEqual(top);
      expect(y + 9 / scale).toBeLessThanOrEqual(top + sceneHeight);
    }
  }

  expectRimInside();
  for (let step = 1; step <= rotationProjects.length; step++) {
    rotationEvent(svg, "pointerDown", "mouse", 0, 0);
    rotationEvent(svg, "pointerMove", "mouse", 45, 300);
    rotationEvent(svg, "pointerUp", "mouse", 45, 450);
    expect(localStorage.getItem("heed.radarRotationSteps")).toBe(String(step));
    expectRimInside();
  }
});

it("keeps project labels horizontal outside the circle during a drag and band labels on the top spoke", async () => {
  mockViewport(true, true);
  const { container } = await openWorkspace(undefined, {
    ...evenSnapshot,
    projects: [
      project,
      {
        ...project,
        id: "delivery",
        name: "Delivery",
        sort: 1,
        logo: "data:image/png;base64,AA==",
      },
      { ...project, id: "design", name: "Design", sort: 2 },
    ],
  });
  const svg = container.querySelector(".radar-svg")!;
  const chart = svg.parentElement!;
  const projectLabels = svg.querySelector<SVGGElement>(
    ".radar-project-labels",
  )!;
  expect(projectLabels.parentElement).toBe(svg);
  const bands = [...svg.querySelectorAll(".radar-band-label")];
  const bandPositions = () =>
    bands.map((band) =>
      band.getAttribute("transform")!.slice("translate(".length, -1),
    );
  const positions = bandPositions();
  expect(positions.length).toBeGreaterThan(0);
  for (const position of positions) {
    const [x, y] = position.split(",").map(Number);
    expect(x).toBe(CENTER.x);
    expect(y).toBeLessThanOrEqual(CENTER.y);
  }
  expect(bands.every((band) => !band.closest(".radar-scene"))).toBe(true);
  const placement = () =>
    [...projectLabels.querySelectorAll(".radar-project-rim")].map((rim) => {
      // Nothing in a label turns: it reads horizontally on every side.
      expect(rim.innerHTML).not.toContain("rotate(");
      const leader = rim
        .querySelector(".radar-project-leader")!
        .getAttribute("points")!
        .split(" ")
        .map((point) => point.split(",").map(Number));
      const [startX, startY] = leader[0];
      // The leader starts just outside the circle and ends level.
      expect(Math.hypot(startX - CENTER.x, startY - CENTER.y)).toBeGreaterThan(
        RADAR_RADIUS,
      );
      expect(leader[1][1]).toBeCloseTo(leader[2][1]);
      const [x, y] = rim
        .querySelector(":scope > g")!
        .getAttribute("transform")!
        .slice("translate(".length, -1)
        .split(",")
        .map(Number);
      // The label starts beyond the leader's end, outside the circle.
      expect(Math.hypot(x - CENTER.x, y - CENTER.y)).toBeGreaterThan(
        RADAR_RADIUS,
      );
      return `${x},${y}`;
    });
  const before = placement();
  expect(before).toHaveLength(3);
  const logo = svg
    .querySelector('[aria-label="Edit Delivery"]')!
    .parentElement!.querySelector("image")!;
  expect(logo.closest(".radar-project-badge")?.hasAttribute("data-rim")).toBe(
    true,
  );

  const animationFrame = vi
    .spyOn(window, "requestAnimationFrame")
    .mockReturnValue(1);
  rotationEvent(svg, "pointerDown", "mouse", 0, 0);
  rotationEvent(svg, "pointerMove", "mouse", 100, 150);
  rotationEvent(svg, "pointerMove", "mouse", 180, 400);
  act(() => animationFrame.mock.lastCall![0](400));
  expect(chart.style.getPropertyValue("--radar-rotation")).toBe("180deg");
  expect(placement()).not.toEqual(before);
  expect(bandPositions()).toEqual(positions);
  rotationEvent(svg, "pointerUp", "mouse", 180, 550);
  expect(chart.style.getPropertyValue("--radar-rotation")).toBe("240deg");
  // At rest the frame refits the labels, and the band labels stay on the spoke.
  for (const position of bandPositions()) {
    const [x, y] = position.split(",").map(Number);
    expect(x).toBe(CENTER.x);
    expect(y).toBeLessThanOrEqual(CENTER.y);
  }

  const week = svg.querySelector<SVGGElement>(
    '.radar-band-label[data-band="this-week"]',
  )!;
  const rested = bandPositions();
  fireEvent.click(week);
  expect(week.getAttribute("aria-pressed")).toBe("true");
  expect(
    svg
      .querySelector('.radar-band[data-band="this-week"]')
      ?.getAttribute("data-focused"),
  ).toBe("true");
  expect(bandPositions()).not.toEqual(rested);
});

it.each(["mouse", "touch"])(
  "does not rotate or save the overview on a %s drag from an item label or its badge",
  async (pointerType) => {
    loadStyles("radar.css");
    mockRadarSize(800, 655);
    localStorage.setItem("heed.radarRotationSteps", "1");
    const delivery = { ...project, id: "delivery", name: "Delivery", sort: 1 };
    const { container } = await openWorkspace(undefined, {
      ...snapshot,
      projects: [project, delivery],
      items: [
        {
          ...goal,
          project_id: delivery.id,
          priority: 10,
          time_type: "fixed",
          time_at: "2024-04-03T14:00:00Z",
        },
        { ...child, project_id: delivery.id },
        {
          ...goal,
          id: "waiting",
          priority: 10,
          title: "Review vendor notes",
          scheduled_on: "2024-04-18",
          progress: { done: 0, total: 0 },
        },
        {
          ...goal,
          id: "prerequisite",
          status: "cancelled",
          updated_at: "2024-04-03T10:00:00Z",
        },
      ],
      dependencies: [
        { item_id: goal.id, blocked_by_id: "prerequisite" },
        { item_id: "waiting", blocked_by_id: goal.id },
      ],
    });
    const svg = container.querySelector(".radar-svg")!;
    const chart = svg.parentElement!;
    const sent = TestSocket.current.send.mock.calls.length;
    const down = {
      pointerType,
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: CENTER.x + 200,
      clientY: CENTER.y,
    };
    const up = { ...down, clientX: CENTER.x, clientY: CENTER.y + 200 };
    expect(svg.querySelector(".radar-bubble .radar-project-badge")).toBeNull();
    // The overview's bubbles carry their progress and time in the label;
    // the waiting mark is what remains on the bubble itself.
    for (const selector of [".radar-waiting-mark"]) {
      const label = svg.querySelector(`.radar-bubble ${selector}`)!;
      expect(label, selector).toBeTruthy();
      const bubble = label.closest(".radar-bubble")!;
      const targets = label.matches("text") ? [label] : label.children;
      for (const target of targets) {
        expect(getComputedStyle(target).pointerEvents, selector).toBe("auto");
        const capture = vi.fn();
        Object.defineProperty(target, "setPointerCapture", { value: capture });
        fireEvent.pointerDown(target, down);
        expect(capture).toHaveBeenCalledWith(down.pointerId);
        fireEvent.pointerMove(svg, up);
        expect(chart.dataset.rotating).toBeUndefined();
        expect(svg.querySelector(".radar-origin")).toBeNull();
        fireEvent.pointerUp(svg, up);
        fireEvent.click(target, { detail: 1 });
        fireEvent.doubleClick(target, { detail: 2 });
        expect(bubble.getAttribute("aria-pressed")).toBe("false");
        expect(
          screen.queryByRole("textbox", { name: "Item title" }),
        ).toBeNull();
        expect(svg.querySelector(".radar-start-bubble")).toBeNull();
        expect(chart.style.getPropertyValue("--radar-rotation")).toBe("180deg");
        expect(localStorage.getItem("heed.radarRotationSteps")).toBe("1");
      }
    }
    expect(TestSocket.current.send).toHaveBeenCalledTimes(sent);
  },
);

describe("not-wanted rules", () => {
  const unwantedRule = {
    id: "rule",
    text: "Vehicle research write-ups",
    example_title: null,
    external_key: null,
    created_at: "2024-04-03T10:00:00Z",
    blocked_count: 3,
    last_blocked_at: "2024-04-03T11:00:00Z",
    last_blocked_agent: "Codex",
  };

  async function acknowledge(seq: number, extra: object = {}) {
    const socket = TestSocket.current;
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq,
        requestId: socket.latestRequest().requestId,
        ...extra,
      }),
    );
  }

  it("deletes an item and saves an edited rule proposed from it", async () => {
    const item = {
      ...goal,
      title: "Fahrzeugrecherche dokumentieren",
      note: "Modelle vergleichen",
      external_key: "codex#vehicles",
      agent_name: "Codex",
      created_by: "agent" as const,
    };
    const proposals: unknown[] = [];
    let propose!: (response: Response) => void;
    await openWorkspace(undefined, { ...snapshot, items: [item] }, (path) => {
      if (path !== "/api/unwanted-rules/propose") return Response.json([]);
      return new Promise<Response>((resolve) => (propose = resolve));
    });
    fetchSession.mockImplementation(
      async (path: string, options?: RequestInit) => {
        if (path === "/api/unwanted-rules/propose") {
          proposals.push(JSON.parse(String(options?.body)));
          return new Promise<Response>((resolve) => (propose = resolve));
        }
        return Response.json([]);
      },
    );
    const summary = selectItem(item.title);
    const socket = TestSocket.current;
    fireEvent.click(summary.getByRole("button", { name: /^More actions/ }));
    fireEvent.click(
      summary.getByRole("menuitem", {
        name: "Delete · don’t add things like this",
      }),
    );
    expect(socket.latestRequest()).toMatchObject({
      type: "DELETE_ITEM",
      input: { item_id: item.id },
    });
    await acknowledge(2);
    socket.receive({ type: "ITEM_REMOVE", seq: 3, item_id: item.id });

    const card = within(
      await screen.findByRole("region", {
        name: "Don't add things like this",
      }),
    );
    expect(
      card.getByText(/Deleted “Fahrzeugrecherche dokumentieren”/),
    ).toBeTruthy();
    const field = card.getByRole<HTMLInputElement>("textbox", { name: "Rule" });
    expect(field.disabled).toBe(true);
    expect(proposals).toEqual([
      {
        title: "Fahrzeugrecherche dokumentieren",
        note: "Modelle vergleichen",
        project: null,
      },
    ]);
    await act(async () =>
      propose(
        Response.json({
          text: "Vehicle research (Fahrzeugrecherche)",
          source: "model",
        }),
      ),
    );
    await waitFor(() =>
      expect(field.value).toBe("Vehicle research (Fahrzeugrecherche)"),
    );
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, {
      target: { value: "Vehicle research write-ups" },
    });
    fireEvent.click(card.getByRole("button", { name: "Save" }));
    expect(socket.latestRequest()).toMatchObject({
      type: "ADD_UNWANTED_RULE",
      input: {
        text: "Vehicle research write-ups",
        example_title: "Fahrzeugrecherche dokumentieren",
        external_key: "codex#vehicles",
      },
    });
    await acknowledge(4, { rule_id: "rule" });
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Don't add things like this" }),
      ).toBeNull(),
    );
    expect(
      toastRegion().getByText(
        "Agents won’t add items like “Vehicle research write-ups”.",
      ),
    ).toBeTruthy();
  });

  it("cancels a proposal and falls back to the title without a model", async () => {
    await openWorkspace(undefined, { ...snapshot, items: [goal] }, () =>
      Response.json({ error: { message: "nope" } }, { status: 503 }),
    );
    const summary = selectItem(goal.title);
    fireEvent.click(summary.getByRole("button", { name: /^More actions/ }));
    fireEvent.click(
      summary.getByRole("menuitem", {
        name: "Delete · don’t add things like this",
      }),
    );
    await acknowledge(2);
    const card = within(
      await screen.findByRole("region", { name: "Don't add things like this" }),
    );
    const field = card.getByRole<HTMLInputElement>("textbox", { name: "Rule" });
    await waitFor(() => expect(field.value).toBe(goal.title));
    fireEvent.click(card.getByRole("button", { name: "Cancel" }));
    expect(
      screen.queryByRole("region", { name: "Don't add things like this" }),
    ).toBeNull();
    expect(TestSocket.current.latestRequest().type).toBe("DELETE_ITEM");
  });

  it("lists rules under the guidance with removal and in-place edits", async () => {
    await openWorkspace();
    await sendCommand("edit guidance");
    let editor = within(screen.getByRole("dialog", { name: "Guidance" }));
    expect(editor.queryByRole("heading", { name: "Not wanted" })).toBeNull();
    const socket = TestSocket.current;
    socket.receive({
      type: "SETTINGS_UPDATE",
      seq: 2,
      settings: {
        ...snapshot.settings,
        unwanted_rules: [
          unwantedRule,
          {
            ...unwantedRule,
            id: "spam",
            text: "Spam",
            blocked_count: 0,
            last_blocked_agent: null,
          },
        ],
      },
    });
    editor = within(screen.getByRole("dialog", { name: "Guidance" }));
    expect(editor.getByRole("heading", { name: "Not wanted" })).toBeTruthy();
    expect(editor.getByText("Codex · 3 blocked")).toBeTruthy();
    expect(editor.getByText("0 blocked")).toBeTruthy();

    fireEvent.click(
      editor.getByRole("button", { name: "Remove the rule “Spam”" }),
    );
    expect(socket.latestRequest()).toMatchObject({
      type: "REMOVE_UNWANTED_RULE",
      input: { rule_id: "spam" },
    });
    expect(editor.queryByText("Spam")).toBeNull();
    await acknowledge(3);

    fireEvent.click(
      editor.getByRole("button", {
        name: "Edit the rule “Vehicle research write-ups”",
      }),
    );
    const input = editor.getByRole<HTMLInputElement>("textbox", {
      name: "Rule text",
    });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "Vehicle research" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_UNWANTED_RULE",
      input: { rule_id: "rule", text: "Vehicle research" },
    });
    expect(
      editor.getByRole("button", { name: "Edit the rule “Vehicle research”" }),
    ).toBeTruthy();
  });

  it("shows a possibly unwanted item's marker and keeps it", async () => {
    const marked = {
      ...goal,
      agent_name: "Codex",
      created_by: "agent" as const,
      unwanted_mark: JSON.stringify({
        rule_id: "rule",
        text: "Vehicle research write-ups",
      }),
    };
    await openWorkspace(undefined, { ...snapshot, items: [marked] });
    const stream = within(
      screen.getByRole("complementary", { name: "Day stream" }),
    );
    expect(stream.getByText(/might be unwanted/)).toBeTruthy();
    const summary = selectItem(marked.title);
    expect(
      summary.getByText("might be unwanted: Vehicle research write-ups"),
    ).toBeTruthy();
    expect(
      summary.getByRole("button", { name: "Delete · not wanted" }),
    ).toBeTruthy();
    fireEvent.click(summary.getByRole("button", { name: "Keep" }));
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "KEEP_ITEM",
      input: { item_id: marked.id },
    });
    expect(summary.queryByText(/might be unwanted/)).toBeNull();
  });

  it("deletes a marked item as not wanted", async () => {
    const marked = {
      ...goal,
      unwanted_mark: JSON.stringify({ rule_id: "rule", text: "Spam" }),
    };
    await openWorkspace(undefined, { ...snapshot, items: [marked] });
    const summary = selectItem(marked.title);
    fireEvent.click(
      summary.getByRole("button", { name: "Delete · not wanted" }),
    );
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "DELETE_UNWANTED_ITEM",
      input: { item_id: marked.id },
    });
  });

  it("answers the text line's not-wanted phrases", async () => {
    await openWorkspace(undefined, {
      ...snapshot,
      settings: { ...snapshot.settings, unwanted_rules: [unwantedRule] },
    });
    await sendCommand("don't add newsletter drafts again");
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "ADD_UNWANTED_RULE",
      input: { text: "Newsletter drafts" },
    });
    await acknowledge(2, { rule_id: "new" });
    await sendCommand("show not-wanted rules");
    expect(
      await screen.findByText("Not wanted · Vehicle research write-ups"),
    ).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Guidance" })).toBeTruthy();
  });
});

describe("right column", () => {
  const today = "2024-04-03";
  const task = { ...goal, progress: { done: 0, total: 0 } };
  const research = {
    ...task,
    id: "research",
    title: "Vehicle research write-up",
    scheduled_on: "2024-03-27",
    status: "blocked",
    handoff: 1,
    handoff_note: "Which format should the write-up use?",
    handoff_options: '["Markdown in the repo","Notion page","Skip it"]',
    agent_name: "Codex",
    created_by: "agent",
  } as const;
  const call = {
    ...task,
    id: "call",
    title: "Client call",
    scheduled_on: today,
    handoff: 1,
    handoff_note: "Can you join the client call at 14:00?",
    handoff_options: '["Yes, I\'ll join","No, go without me"]',
    agent_name: "claude-code",
    created_by: "agent",
  } as const;
  const analytics = {
    ...task,
    id: "analytics",
    title: "Add Google Analytics",
    scheduled_on: "2024-03-28",
    sort_key: 1,
  };
  const twitter = {
    ...task,
    id: "twitter",
    title: "Publish release notes",
    scheduled_on: "2024-03-27",
    sort_key: 2,
  };
  const chart = {
    ...task,
    id: "chart",
    title: "Chart analyser",
    scheduled_on: "2024-04-02",
    sort_key: 3,
    status: "active",
    agent_name: "Codex",
    last_heartbeat_at: "2024-04-03T11:59:00Z",
  } as const;
  const tucked = {
    ...task,
    id: "tucked",
    title: "Tucked away",
    hidden: 1 as const,
  };
  const day = {
    ...snapshot,
    items: [research, call, analytics, twitter, chart, tucked],
  };
  const stream = () =>
    within(screen.getByRole("complementary", { name: "Day stream" }));
  const region = (name: string) =>
    within(stream().getByRole("region", { name }));
  const rowItem = (title: string) =>
    stream().getByRole("button", { name: title }).closest("li")!;
  const ageTag = (title: string) =>
    rowItem(title).querySelector(":scope > div > .attention-age")
      ?.textContent ?? null;
  const sent = (type: string) =>
    TestSocket.current.send.mock.calls
      .map(([data]) => JSON.parse(data as string))
      .filter((request) => request.type === type);

  it("counts the day in one line that adds up, with hidden and rolled over", async () => {
    await openWorkspace(undefined, day);
    expect(document.querySelector(".day-counts")?.textContent).toBe(
      "5 left today (2 need you) · 1 hidden · 3 rolled over",
    );
    expect(region("Needs you").getByRole("heading").textContent).toBe(
      "Needs you · 2",
    );
    expect(region("Up next today").getByRole("heading").textContent).toBe(
      "Up next today · 3",
    );
    // The age tags use the same predicate as the count: 3+ days in Today.
    expect(ageTag(research.title)).toBe("7d");
    expect(ageTag(analytics.title)).toBe("6d");
    expect(ageTag(twitter.title)).toBe("7d");
    expect(ageTag(chart.title)).toBeNull();
    expect(stream().getAllByText(/^\d+d$/).length).toBe(3);
    // The hidden count opens a popover listing the hidden items.
    fireEvent.click(screen.getByRole("button", { name: "1 hidden" }));
    expect(
      within(screen.getByRole("dialog", { name: "Hidden" })).getByRole(
        "button",
        { name: tucked.title },
      ),
    ).toBeTruthy();
  });

  it("omits rolled over from the count line when nothing is rolled over", async () => {
    await openWorkspace(undefined, { ...snapshot, items: [call] });
    expect(document.querySelector(".day-counts")?.textContent).toBe(
      "1 left today (1 needs you)",
    );
    expect(screen.queryByText(/rolled over/)).toBeNull();
  });

  it("shows each question with its own options and the agent state on Up next rows", async () => {
    await openWorkspace(undefined, day);
    const needs = region("Needs you");
    expect(
      needs.getByText(
        "claude-code asks: Can you join the client call at 14:00?",
      ),
    ).toBeTruthy();
    const options = (title: string) =>
      within(screen.getByRole("group", { name: `Answer ${title}` }))
        .getAllByRole("button")
        .map(({ textContent }) => textContent);
    expect(options(call.title)).toEqual([
      "Yes, I'll join",
      "No, go without me",
      "Reply…",
    ]);
    expect(options(research.title)).toEqual([
      "Markdown in the repo",
      "Notion page",
      "Skip it",
      "Reply…",
    ]);
    const working = region("Up next today").getByText("Codex · working now");
    expect(working.closest("[data-live]")).toBeTruthy();
  });

  it("sends an answer only after five seconds, and Undo cancels it", async () => {
    await openWorkspace(undefined, day);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const option = () =>
      region("Needs you").getByRole("button", { name: "Yes, I'll join" });
    fireEvent.click(option());
    const toast = within(toastRegion().getByRole("status"));
    expect(
      toast.getByText("Sending “Yes, I'll join” to claude-code"),
    ).toBeTruthy();
    expect(
      document.querySelector(".toast-countdown")?.getAttribute("style"),
    ).toContain("5000ms");
    expect(region("Needs you").queryByText(/Sending/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS - 1));
    expect(sent("ANSWER_HANDOFF")).toEqual([]);
    fireEvent.click(toast.getByRole("button", { name: "Undo" }));
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toEqual([]);
    expect(toastRegion().queryByRole("status")).toBeNull();

    fireEvent.click(option());
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toMatchObject([
      { input: { item_id: call.id, text: "Yes, I'll join" } },
    ]);
  });

  it("drops a waiting answer when its question is replaced or closed", async () => {
    await openWorkspace(undefined, day);
    const socket = TestSocket.current;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const replaced = {
      ...call,
      handoff_note: "Should we cancel the contract?",
      handoff_options: '["Cancel it","Keep it"]',
    };
    fireEvent.click(
      region("Needs you").getByRole("button", { name: "Yes, I'll join" }),
    );
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    socket.receive({ type: "ITEM_UPSERT", seq: 2, item: replaced });
    // The answer was picked for the old question: it is dropped, and says so.
    expect(
      within(toastRegion().getByRole("status")).getByText(
        "The question changed, so “Yes, I'll join” wasn’t sent.",
      ),
    ).toBeTruthy();
    expect(region("Needs you").queryByText(/^Sending/)).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toEqual([]);

    // A heartbeat that leaves the question as it was doesn't drop the answer.
    fireEvent.click(
      region("Needs you").getByRole("button", { name: "Keep it" }),
    );
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 3,
      item: { ...replaced, last_heartbeat_at: "2024-04-03T11:59:00Z" },
    });
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toMatchObject([
      { input: { item_id: call.id, text: "Keep it" } },
    ]);

    // Closed elsewhere during the wait: nothing is sent.
    fireEvent.click(
      region("Needs you").getByRole("button", { name: "Markdown in the repo" }),
    );
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 4,
      item: { ...research, handoff: 0 },
    });
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toHaveLength(1);
  });

  it("checks the question again when the answer's wait ends", async () => {
    await openWorkspace(undefined, day);
    const socket = TestSocket.current;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    fireEvent.click(
      region("Needs you").getByRole("button", { name: "Yes, I'll join" }),
    );
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS - 1));
    // The replacement reaches the connection, and the wait ends before React
    // renders it.
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({
          type: "ITEM_UPSERT",
          seq: 2,
          item: {
            ...call,
            handoff_note: "Should we cancel the contract?",
            handoff_options: '["Cancel it","Keep it"]',
          },
        }),
      }),
    );
    vi.advanceTimersByTime(1);
    expect(sent("ANSWER_HANDOFF")).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toEqual([]);
    expect(
      region("Needs you").getByRole("button", { name: "Cancel it" }),
    ).toBeTruthy();
  });

  it("reviews rolled-over rows with triage buttons and exits at zero", async () => {
    await openWorkspace(undefined, day);
    const socket = TestSocket.current;
    let seq = 2;
    const upsert = (item: object) =>
      socket.receive({
        type: "ITEM_UPSERT",
        seq: seq++,
        item,
      } as SocketMessage);
    expect(
      region("Up next today").getByText("3 rolled over").parentElement
        ?.textContent,
    ).toBe("3 rolled over: in Today for 3+ days");
    expect(
      stream().getAllByRole("button", { name: /^Drag to reorder/ }),
    ).toHaveLength(3);
    fireEvent.click(
      stream().getByRole("button", { name: "Review 3 rolled over" }),
    );

    const bar = () => stream().queryByRole("status")?.firstElementChild ?? null;
    expect(bar()?.textContent).toBe("↻ Reviewing rolled over · 3 left");
    expect(stream().queryByText("3 rolled over")).toBeNull();
    expect(
      stream().queryAllByRole("button", { name: /^Drag to reorder/ }),
    ).toEqual([]);
    // Rolled-over rows in both lists get the triage row, and only them.
    for (const title of [research.title, analytics.title, twitter.title]) {
      expect(rowItem(title).hasAttribute("data-review")).toBe(true);
      expect(
        within(screen.getByRole("group", { name: `Review ${title}` }))
          .getAllByRole("button")
          .map(({ textContent }) => textContent),
      ).toEqual(["Keep today", "This week", "Drop"]);
    }
    // Only the rows under review are listed; the rest wait for the review.
    expect(stream().queryByRole("button", { name: chart.title })).toBeNull();
    expect(stream().queryByRole("button", { name: call.title })).toBeNull();
    // Needs you keeps its reviewed row, and the others fold to one line.
    expect(
      stream().getByRole("region", { name: "1 more needs you" }).textContent,
    ).toBe("1 more needs you · after the review");
    // A question under review can't be answered by mistake.
    expect(
      within(rowItem(research.title)).getByText(
        "Question from Codex waiting · answer it after the review",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("group", { name: `Answer ${research.title}` }),
    ).toBeNull();
    expect(
      within(rowItem(research.title)).queryByRole("button", {
        name: "Markdown in the repo",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("group", { name: `Answer ${call.title}` }),
    ).toBeNull();

    const triage = (title: string, name: string) =>
      fireEvent.click(
        within(
          screen.getByRole("group", { name: `Review ${title}` }),
        ).getByRole("button", { name }),
      );
    triage(analytics.title, "Keep today");
    // One write: the keep day. The schedule, and so the age, stay as they were.
    expect(socket.latestRequest()).toMatchObject({ type: "UPDATE_ITEM" });
    expect(socket.latestRequest().input).toEqual({
      item_id: analytics.id,
      kept_on: today,
    });
    expect(bar()?.textContent).toBe("↻ Reviewing rolled over · 2 left");
    upsert({ ...analytics, kept_on: today });
    expect(bar()?.textContent).toBe("↻ Reviewing rolled over · 2 left");
    // Kept, it is no longer rolled over, so it leaves the review list.
    expect(
      stream().queryByRole("button", { name: analytics.title }),
    ).toBeNull();

    triage(twitter.title, "This week");
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: twitter.id, scheduled_on: "2024-04-05" },
    });
    upsert({ ...twitter, scheduled_on: "2024-04-05" });
    expect(bar()?.textContent).toBe("↻ Reviewing rolled over · 1 left");

    triage(research.title, "Drop");
    expect(socket.latestRequest()).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: research.id, status: "cancelled" },
    });
    upsert({ ...research, status: "cancelled" });
    // Nothing left: review mode ends by itself, and every list is back.
    expect(bar()).toBeNull();
    expect(ageTag(analytics.title)).toBeNull();
    expect(rowItem(chart.title).hasAttribute("data-review")).toBe(false);
    expect(
      screen.getByRole("group", { name: `Answer ${call.title}` }),
    ).toBeTruthy();
    expect(document.querySelector(".day-counts")?.textContent).toBe(
      "3 left today (1 needs you) · 1 hidden",
    );
  });

  it("leaves review mode with Done reviewing or Escape", async () => {
    await openWorkspace(undefined, day);
    const review = () =>
      fireEvent.click(
        stream().getByRole("button", { name: "Review 3 rolled over" }),
      );
    review();
    fireEvent.click(stream().getByRole("button", { name: "Done reviewing" }));
    expect(stream().queryByRole("status")).toBeNull();
    review();
    expect(stream().getByRole("status")).toBeTruthy();
    const escape = createEvent.keyDown(document.body, { key: "Escape" });
    fireEvent(document.body, escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(stream().queryByRole("status")).toBeNull();
    expect(
      screen.getByRole("group", { name: `Answer ${research.title}` }),
    ).toBeTruthy();
  });

  it("tags and reviews an old sub-item under a fresh parent", async () => {
    const parent = {
      ...task,
      id: "fresh",
      title: "Fresh parent",
      scheduled_on: today,
    };
    const old = {
      ...task,
      id: "old-kid",
      title: "Old sub-item",
      parent_id: parent.id,
      depth: 2,
      scheduled_on: "2024-03-30",
    };
    await openWorkspace(undefined, { ...snapshot, items: [parent, old] });
    // The sub-item is one of Today's, so the rolled-over count never exceeds it.
    expect(document.querySelector(".day-counts")?.textContent).toBe(
      "2 left today · 1 rolled over",
    );
    expect(region("Up next today").getByRole("heading").textContent).toBe(
      "Up next today · 2",
    );
    expect(ageTag(parent.title)).toBeNull();
    expect(ageTag(old.title)).toBe("4d");
    // Collapsed or not, review mode shows the sub-item's triage buttons.
    fireEvent.click(
      stream().getByRole("button", { name: `Collapse ${parent.title}` }),
    );
    expect(stream().queryByRole("button", { name: old.title })).toBeNull();
    fireEvent.click(
      stream().getByRole("button", { name: "Review 1 rolled over" }),
    );
    expect(stream().getByRole("status").firstElementChild?.textContent).toBe(
      "↻ Reviewing rolled over · 1 left",
    );
    expect(rowItem(old.title).hasAttribute("data-review")).toBe(true);
    expect(rowItem(parent.title).hasAttribute("data-review")).toBe(false);
    fireEvent.click(
      within(
        screen.getByRole("group", { name: `Review ${old.title}` }),
      ).getByRole("button", { name: "Keep today" }),
    );
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: old.id, kept_on: today },
    });
    TestSocket.current.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...old, kept_on: today },
    } as SocketMessage);
    expect(stream().queryByRole("status")).toBeNull();
  });

  const overdueDeadline = {
    ...task,
    id: "deadline",
    title: "Renew certificate",
    scheduled_on: null,
    time_type: "deadline",
    time_at: "2024-03-30T09:00:00Z",
  } as const;
  const deferred = {
    scheduled_on: "2024-04-05",
    time_at: "2024-04-05T09:00:00.000Z",
  };

  it("moves an overdue time along when This week defers a rolled-over item", async () => {
    await openWorkspace(undefined, {
      ...snapshot,
      items: [overdueDeadline, analytics],
    });
    expect(ageTag(overdueDeadline.title)).toBe("4d");
    fireEvent.click(
      stream().getByRole("button", { name: "Review 2 rolled over" }),
    );
    fireEvent.click(
      within(
        screen.getByRole("group", { name: `Review ${overdueDeadline.title}` }),
      ).getByRole("button", { name: "This week" }),
    );
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: overdueDeadline.id, ...deferred },
    });
    TestSocket.current.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...overdueDeadline, ...deferred },
    } as SocketMessage);
    // Out of Today, so the remaining count drops.
    expect(
      region("Up next today").queryByRole("button", {
        name: overdueDeadline.title,
      }),
    ).toBeNull();
    // This week waits for the review to end, as every row not under review.
    expect(
      stream().queryByRole("button", { name: overdueDeadline.title }),
    ).toBeNull();
    expect(stream().getByRole("status").firstElementChild?.textContent).toBe(
      "↻ Reviewing rolled over · 1 left",
    );
    fireEvent.click(stream().getByRole("button", { name: "Done reviewing" }));
    expect(ageTag(overdueDeadline.title)).toBeNull();
  });

  it.each(["fixed", "deadline"] as const)(
    "moves only the schedule to Later without rewriting a future %s time",
    async (time_type) => {
      const item = {
        ...task,
        scheduled_on: today,
        time_type,
        time_at: "2024-04-04T13:00:00Z",
      };
      await openWorkspace(undefined, { ...snapshot, items: [item] });
      fireEvent.click(stream().getByRole("button", { name: item.title }));
      fireEvent.click(
        card().getByRole("button", { name: `More actions for ${item.title}` }),
      );
      expect(
        card().queryByRole("menuitem", { name: "Move to Backlog" }),
      ).toBeNull();
      fireEvent.click(card().getByRole("menuitem", { name: "Move to Later" }));
      const socket = TestSocket.current;
      const request = socket.latestRequest();
      expect(request).toMatchObject({ type: "UPDATE_ITEM" });
      expect(request).toHaveProperty("input", {
        item_id: item.id,
        scheduled_on: "2024-04-08",
      });
      socket.receive({
        type: "ITEM_UPSERT",
        seq: 2,
        item: { ...item, scheduled_on: "2024-04-08" },
      });
      socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      expect(socket.latestRequest()).toHaveProperty("input", {
        item_id: item.id,
        scheduled_on: today,
      });
    },
  );

  it("moves an overdue time along with the card's Move to This week", async () => {
    await openWorkspace(undefined, { ...snapshot, items: [overdueDeadline] });
    fireEvent.click(
      stream().getByRole("button", { name: overdueDeadline.title }),
    );
    fireEvent.click(
      within(screen.getByRole("region", selectedRegion)).getByRole("button", {
        name: `More actions for ${overdueDeadline.title}`,
      }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Move to Later" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: "Move to Backlog" }),
    ).toBeNull();
    expect(TestSocket.current.send).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Move to This week" }),
    );
    const socket = TestSocket.current;
    const request = socket.latestRequest();
    expect(request).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: overdueDeadline.id, ...deferred },
    });
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...overdueDeadline, ...deferred },
    });
    socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: {
        item_id: overdueDeadline.id,
        scheduled_on: null,
        time_at: overdueDeadline.time_at,
      },
    });
  });

  // An active item sits in Today whatever its schedule, so no new schedule
  // can move it to This week; deferring would only reset its age.
  it.each([
    ["live", "2024-04-03T11:59:00Z"],
    ["stale", "2024-04-02T09:00:00Z"],
  ])(
    "keeps a %s active rolled-over item out of This week",
    async (_, heartbeat) => {
      const busy = {
        ...task,
        id: "busy",
        title: "Long-running migration",
        scheduled_on: "2024-03-28",
        status: "active",
        agent_name: "Codex",
        last_heartbeat_at: heartbeat,
      } as const;
      await openWorkspace(undefined, { ...snapshot, items: [busy] });
      expect(ageTag(busy.title)).toBe("6d");
      fireEvent.click(
        stream().getByRole("button", { name: "Review 1 rolled over" }),
      );
      const week = within(
        screen.getByRole("group", { name: `Review ${busy.title}` }),
      ).getByRole("button", { name: "This week" }) as HTMLButtonElement;
      expect(week.disabled).toBe(true);
      const sent = TestSocket.current.send.mock.calls.length;
      fireEvent.click(week);
      expect(TestSocket.current.send.mock.calls.length).toBe(sent);
      fireEvent.click(stream().getByRole("button", { name: "Done reviewing" }));

      fireEvent.click(stream().getByRole("button", { name: busy.title }));
      fireEvent.click(
        within(screen.getByRole("region", selectedRegion)).getByRole("button", {
          name: `More actions for ${busy.title}`,
        }),
      );
      expect(
        screen.getAllByRole("menuitem").map(({ textContent }) => textContent),
      ).not.toContain("Move to This week");
    },
  );

  const trading = {
    ...task,
    id: "trading",
    title: "Trading game integration",
    scheduled_on: "2024-03-27",
    agent_name: "claude-code",
    created_by: "agent",
    last_heartbeat_at: "2024-04-03T10:00:00Z",
    note: "Wire the trading game into Zupaflow.",
    acceptance:
      '["A finished round appears on the timeline","Webhook rejects unsigned requests"]',
    progress: { done: 1, total: 3 },
  } as const;
  const kid = (id: string, title: string, patch: object = {}) => ({
    ...task,
    id,
    title,
    parent_id: trading.id,
    depth: 2,
    scheduled_on: null,
    ...patch,
  });
  const card = () => within(screen.getByRole("region", selectedRegion));
  const reports: Event[] = [1, 2, 3, 4].map((id) => ({
    id,
    item_id: trading.id,
    at: `2024-04-0${id}T09:00:00.000Z`.replace("04-04", "04-03"),
    actor: "claude-code",
    kind: "note",
    detail: JSON.stringify({ new: `Report ${id}` }),
  }));

  async function openCard() {
    await openWorkspace(
      undefined,
      {
        ...snapshot,
        items: [
          trading,
          kid("setup", "Cloudflare setup", {
            status: "done",
            completed_at: "2024-04-02T10:00:00Z",
          }),
          kid("hooks", "Webhooks", {
            agent_name: "claude-code",
            created_by: "agent",
            last_heartbeat_at: "2024-04-03T10:00:00Z",
          }),
          kid("docs", "Partner docs"),
          call,
          research,
        ],
      },
      (path) =>
        Response.json(
          path === `/api/items/${trading.id}/events`
            ? reports.toReversed()
            : [],
        ),
    );
    fireEvent.click(stream().getByRole("button", { name: trading.title }));
  }

  it("replaces the column with the item card: read first, then a pinned footer", async () => {
    loadStyles("attention.css");
    await openCard();
    expect(
      stream().queryByRole("region", { name: "Up next today" }),
    ).toBeNull();
    const section = screen.getByRole("region", selectedRegion);
    // Inbox's neutral "IN" badge leads the header, as on the radar rim.
    expect(section.querySelector(".item-card-meta")?.textContent).toBe(
      "INInbox ▾ · Today7d",
    );
    expect(card().getByRole("heading", { level: 2 }).textContent).toBe(
      trading.title,
    );
    expect(card().getByText("claude-code · last seen 2h ago")).toBeTruthy();
    expect(
      card().getByText("claude-code · last seen 2h ago").closest("[data-live]"),
    ).toBeNull();
    expect(card().getByText(trading.note)).toBeTruthy();

    // Sub-items: checkboxes, progress and who is on them.
    expect(
      card().getByRole("heading", { name: "Sub-items · 1 of 3 done" }),
    ).toBeTruthy();
    const boxes = card().getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes.map(({ checked }) => checked)).toEqual([true, false, false]);
    expect(card().getByText("assigned to claude-code · idle 2h")).toBeTruthy();
    fireEvent.click(boxes[2]);
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: "docs", status: "done" },
    });

    // The last three reports from the item's agent.
    const latest = await card().findByRole("heading", {
      name: "Latest from claude-code",
    });
    expect(
      within(latest.parentElement!)
        .getAllByRole("listitem")
        .map(
          (entry) => entry.querySelector(".item-card-report-text")?.textContent,
        ),
    ).toEqual(["Report 4", "Report 3", "Report 2"]);

    // Acceptance criteria are status marks, not checkboxes.
    const criteria = within(
      card().getByRole("list", { name: "Acceptance criteria" }),
    );
    expect(criteria.queryByRole("checkbox")).toBeNull();
    expect(
      criteria.getAllByRole("listitem").map(({ textContent }) => textContent),
    ).toEqual([
      "○A finished round appears on the timelineNo evidence yet",
      "○Webhook rejects unsigned requestsNo evidence yet",
    ]);

    expect(card().getByRole("heading", { name: "Dependencies" })).toBeTruthy();
    expect(card().getByRole("button", { name: "＋ Needs first" })).toBeTruthy();
    expect(card().getByRole("button", { name: "＋ Unblocks" })).toBeTruthy();
    const history = section.querySelector("details")!;
    expect(history.querySelector("summary")?.textContent).toBe("History");
    expect(history.open).toBe(false);

    // The body scrolls; the footer sits outside it and stays put.
    const body = section.querySelector<HTMLElement>(".item-card-body")!;
    const foot = section.querySelector<HTMLElement>(".item-card-foot")!;
    expect(body.contains(foot)).toBe(false);
    expect(getComputedStyle(body).overflow).toBe("auto");
    expect(getComputedStyle(foot).flexShrink).toBe("0");
    expect(getComputedStyle(section).maxHeight).toBe("100%");
    expect(
      within(foot)
        .getAllByRole("button")
        .map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        ),
    ).toEqual(["✓ Done", "Won't do", `More actions for ${trading.title}`]);
    fireEvent.click(within(foot).getByRole("button", { name: "✓ Done" }));
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: trading.id, status: "done" },
    });
    expect(screen.queryByRole("region", selectedRegion)).toBeNull();
    expect(
      toastRegion().getByText(
        `Marked ${trading.title} done. 2 sub-items are still open.`,
      ),
    ).toBeTruthy();
  });

  it.each([
    ["Today", "2024-04-04", today],
    ["This week", today, "2024-04-05"],
    ["Later", today, "2024-04-08"],
    ["Backlog", today, null],
  ] as const)(
    "moves the card to %s with acknowledged Undo",
    async (label, before, after) => {
      const item = { ...task, scheduled_on: before };
      await openWorkspace(undefined, { ...snapshot, items: [item] });
      const radar = within(
        screen.getByRole("region", { name: "Attention field" }),
      );
      fireEvent.click(radar.getByRole("button", { name: item.title }));
      fireEvent.click(
        card().getByRole("button", { name: `More actions for ${item.title}` }),
      );
      const current = before === today ? "Today" : "This week";
      expect(
        card().queryByRole("menuitem", { name: `Move to ${current}` }),
      ).toBeNull();
      fireEvent.click(
        card().getByRole("menuitem", { name: `Move to ${label}` }),
      );
      const socket = TestSocket.current;
      const request = socket.latestRequest();
      expect(request).toMatchObject({
        type: "UPDATE_ITEM",
        input: { item_id: item.id, scheduled_on: after },
      });
      expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
      socket.receive({
        type: "ITEM_UPSERT",
        seq: 2,
        item: { ...item, scheduled_on: after },
      });
      socket.receive({ type: "ACK", seq: 3, requestId: request.requestId });
      fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
      expect(socket.latestRequest()).toMatchObject({
        type: "UPDATE_ITEM",
        input: { item_id: item.id, scheduled_on: before },
      });
    },
  );

  it("renames in place and clears a request for input from the card", async () => {
    await openWorkspace(undefined, { ...snapshot, items: [call] });
    fireEvent.click(stream().getByRole("button", { name: call.title }));
    const more = card().getByRole("button", {
      name: `More actions for ${call.title}`,
    });
    fireEvent.click(more);
    fireEvent.click(card().getByRole("menuitem", { name: "Rename" }));
    const input = card().getByDisplayValue(call.title);
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.activeElement).toBe(more);
    fireEvent.click(more);
    fireEvent.click(
      card().getByRole("menuitem", { name: "Clear: no input needed" }),
    );
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "CLEAR_HANDOFF",
      input: { item_id: call.id },
    });
  });

  it("keeps the rarer actions in the ⋯ menu, with Delete in red last", async () => {
    await openCard();
    fireEvent.click(
      card().getByRole("button", { name: `More actions for ${trading.title}` }),
    );
    const menu = within(card().getByRole("menu"));
    const entries = menu.getAllByRole("menuitem");
    expect(entries.map(({ textContent }) => textContent)).toEqual([
      "Move to This week",
      "Move to Later",
      "Move to Backlog",
      "Rename",
      "Hide from radar",
      "Mark as needing my input",
      "Delete",
      "Delete · don’t add things like this",
    ]);
    expect(entries.map((entry) => entry.hasAttribute("data-danger"))).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
    expect(menu.getByRole("separator")).toBeTruthy();
    expect(document.activeElement).toBe(entries[0]);
    fireEvent.click(entries[0]);
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: trading.id, scheduled_on: "2024-04-05" },
    });
    expect(card().queryByRole("menu")).toBeNull();

    fireEvent.click(
      card().getByRole("button", { name: `More actions for ${trading.title}` }),
    );
    fireEvent.click(
      card().getByRole("menuitem", { name: "Mark as needing my input" }),
    );
    expect(commandInput().value).toBe("ask ");
    expect(document.activeElement).toBe(commandInput());
  });

  it("explains a block on the card and the row, and lets the person unblock it", async () => {
    loadStyles("attention.css");
    const prerequisite = {
      ...task,
      id: "vehicles",
      title: "Fahrzeugrecherche dokumentieren",
      scheduled_on: today,
    };
    const waiting = {
      ...task,
      id: "goforex",
      title: "Implement the Goforex chart analyser",
      scheduled_on: today,
      status: "blocked",
      agent_name: "OpenAI Dot",
      created_by: "agent",
      blocked_by_reason_id: prerequisite.id,
    } as const;
    const external = {
      ...task,
      id: "deploy",
      title: "Deploy the preview",
      scheduled_on: today,
      status: "blocked",
      note: "The staging cluster is down",
    } as const;
    await openWorkspace(
      undefined,
      { ...snapshot, items: [prerequisite, waiting, external] },
      (path) =>
        Response.json(
          path === `/api/items/${waiting.id}/events`
            ? [
                {
                  id: 1,
                  item_id: waiting.id,
                  at: "2024-04-03T11:00:00.000Z",
                  // The token's name; the card prefers the reported agent_name.
                  actor: "dot",
                  kind: "status",
                  detail: JSON.stringify({ old: "active", new: "blocked" }),
                },
              ]
            : [],
        ),
    );
    const sub = (title: string) =>
      rowItem(title).querySelector(".attention-agent")?.textContent;
    expect(sub(waiting.title)).toBe(
      "OpenAI Dot · Blocked: waiting for Fahrzeugrecherche dokumentieren",
    );
    expect(sub(external.title)).toBe("Blocked: The staging cluster is down");

    fireEvent.click(stream().getByRole("button", { name: waiting.title }));
    const box = () =>
      within(card().getByRole("group", { name: `Blocked: ${waiting.title}` }));
    expect(box().getByText("Blocked")).toBeTruthy();
    expect(box().getByText(/^Waiting for/).textContent).toBe(
      "Waiting for ‘Fahrzeugrecherche dokumentieren’",
    );
    expect(await box().findByText(/^Set by OpenAI Dot/)).toBeTruthy();
    fireEvent.click(box().getByRole("button", { name: "Unblock" }));
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "UNBLOCK_ITEM",
      input: { item_id: waiting.id },
    });

    fireEvent.click(
      card().getByRole("button", { name: `More actions for ${waiting.title}` }),
    );
    fireEvent.click(card().getByRole("menuitem", { name: "Unblock" }));
    expect(sent("UNBLOCK_ITEM")).toHaveLength(2);

    // The prerequisite link opens that item's card.
    fireEvent.click(box().getByRole("button", { name: prerequisite.title }));
    expect(card().getByRole("heading", { level: 2 }).textContent).toBe(
      prerequisite.title,
    );
    expect(card().queryByRole("button", { name: "Unblock" })).toBeNull();

    // A bare block shows the agent's note instead.
    fireEvent.click(card().getByRole("button", { name: "Clear selection" }));
    fireEvent.click(stream().getByRole("button", { name: external.title }));
    expect(
      within(
        card().getByRole("group", { name: `Blocked: ${external.title}` }),
      ).getByText("The staging cluster is down"),
    ).toBeTruthy();
  });

  it("lists the other questions under the card as a compact Needs you bar", async () => {
    await openCard();
    const strip = () => stream().getByRole("region", { name: /need/i });
    expect(strip().querySelector("h2")?.textContent).toBe("Needs you · 2");
    expect(within(strip()).getAllByRole("button").map(rowTitle)).toEqual([
      call.title,
      research.title,
    ]);
    // Plain rows like Up next: the project badge, the title, the full title
    // on hover, and no bordered lozenge.
    const row = within(strip()).getByRole("button", { name: call.title });
    expect(row.querySelector(".attention-project-badge")).toBeTruthy();
    expect(row.title).toBe(call.title);
    expect(getComputedStyle(row).borderTopWidth).toMatch(/^(0px|0)?$/);

    fireEvent.click(within(strip()).getByRole("button", { name: call.title }));
    expect(card().getByRole("heading", { level: 2 }).textContent).toBe(
      call.title,
    );
    // The open item is one of them: the label counts the rest.
    expect(strip().querySelector("h2")?.textContent).toBe("1 more needs you");
    expect(within(strip()).getAllByRole("button").map(rowTitle)).toEqual([
      research.title,
    ]);
    // The card's question box has the handoff's own options.
    expect(
      within(
        card().getByRole("group", { name: `Question about ${call.title}` }),
      )
        .getAllByRole("button")
        .map(({ textContent }) => textContent),
    ).toEqual(["Yes, I'll join", "No, go without me", "Reply…"]);
  });

  it("counts and lists a sub-item's question nested under its parent's", async () => {
    const parent = { ...call, id: "parent", title: "Launch plan" };
    const child = {
      ...call,
      id: "child",
      title: "Pick a launch date",
      parent_id: parent.id,
      depth: 2,
    };
    await openWorkspace(undefined, {
      ...snapshot,
      items: [parent, child, research],
    });
    const strip = () => stream().queryByRole("region", { name: /need/i });
    const chips = () => within(strip()!).getAllByRole("button").map(rowTitle);
    // The header, the section heading and the strip all count three questions.
    expect(document.querySelector(".day-counts")?.textContent).toBe(
      "3 left today (3 need you) · 1 rolled over",
    );
    expect(
      within(stream().getByRole("region", { name: "Needs you" })).getByRole(
        "heading",
        { level: 2 },
      ).textContent,
    ).toBe("Needs you · 3");
    // Opening the parent still lists its sub-item's question.
    fireEvent.click(stream().getByRole("button", { name: parent.title }));
    expect(strip()!.querySelector("h2")?.textContent).toBe("2 more need you");
    expect(chips()).toEqual([child.title, research.title]);
    // Opening the sub-item leaves it out of the count.
    fireEvent.click(
      within(strip()!).getByRole("button", { name: child.title }),
    );
    expect(strip()!.querySelector("h2")?.textContent).toBe("2 more need you");
    expect(chips()).toEqual([parent.title, research.title]);
    // An unrelated item: all three.
    fireEvent.click(
      within(strip()!).getByRole("button", { name: research.title }),
    );
    expect(chips()).toEqual([parent.title, child.title]);
  });

  it("shows at most five Needs you chips, then a chip that scrolls to the list", async () => {
    const questions = Array.from({ length: 13 }, (_, index) => ({
      ...call,
      id: `question-${index}`,
      title: `Question ${index + 1}`,
      sort_key: 12 - index,
    }));
    await openWorkspace(undefined, {
      ...snapshot,
      items: [trading, ...questions],
    });
    const needs = () => stream().getByRole("region", { name: "Needs you" });
    const listed = within(needs())
      .getAllByRole("button", { name: /^Question \d+$/ })
      .map(({ textContent }) => textContent!.match(/Question \d+/)![0]);
    expect(listed).toHaveLength(13);
    // The list's order, not the snapshot's.
    expect(listed[0]).toBe("Question 13");

    fireEvent.click(stream().getByRole("button", { name: trading.title }));
    const strip = stream().getByRole("region", { name: "Needs you · 13" });
    const chips = within(strip).getAllByRole("button");
    // Ordered as in the Needs you list, then the rest as one chip.
    expect(chips.map(rowTitle)).toEqual([...listed.slice(0, 5), "+8 more"]);
    const more = within(strip).getByRole("button", {
      name: "Show 8 more in Needs you",
    });
    expect(more).toBe(chips[5]);

    const scrolled = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrolled;
    try {
      fireEvent.click(more);
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
    // The card closes and the column scrolls to the Needs you list.
    expect(screen.queryByRole("region", selectedRegion)).toBeNull();
    expect(scrolled).toHaveBeenCalledWith({ block: "start" });
    expect(scrolled.mock.contexts[0]).toBe(needs());
    expect(document.activeElement).toBe(
      within(needs()).getByRole("button", { name: listed[0]! }),
    );
  });

  it("lists up to five Up next rows under the open card, then +N more", async () => {
    const queued = Array.from({ length: 8 }, (_, index) => ({
      ...task,
      id: `next-${index}`,
      title: `Next ${index + 1}`,
      scheduled_on: today,
      sort_key: index,
    }));
    await openWorkspace(undefined, {
      ...snapshot,
      items: [call, ...queued],
    });
    fireEvent.click(stream().getByRole("button", { name: "Next 1" }));
    expect(card().getByRole("heading", { level: 2 }).textContent).toBe(
      "Next 1",
    );
    // Eight in Up next, less the open one: five rows and "+2 more".
    const compact = stream().getByRole("region", { name: "Up next · 7" });
    const rows = within(compact)
      .getAllByRole("button")
      .filter((row) => row.querySelector(".attention-title"));
    expect(
      rows.map((row) => row.querySelector(".attention-title")?.textContent),
    ).toEqual(["Next 2", "Next 3", "Next 4", "Next 5", "Next 6"]);
    const more = within(compact).getByRole("button", {
      name: "Show 2 more in Up next today",
    });
    expect(more.textContent).toBe("+2 more");
    expect(within(compact).getByRole("heading").textContent).toBe(
      `Up next · ${rows.length + 2}`,
    );
    fireEvent.click(within(compact).getByRole("button", { name: "Next 3" }));
    expect(card().getByRole("heading", { level: 2 }).textContent).toBe(
      "Next 3",
    );

    const scrolled = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrolled;
    try {
      fireEvent.click(
        stream().getByRole("button", { name: "Show 2 more in Up next today" }),
      );
    } finally {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    }
    // The card closes and the column scrolls to the full Up next list.
    expect(screen.queryByRole("region", selectedRegion)).toBeNull();
    expect(scrolled.mock.contexts[0]).toBe(
      stream().getByRole("region", { name: "Up next today" }),
    );
  });

  it("shows the age tag by one rule in the full and compact Up next lists", async () => {
    // Analytics and Twitter are rolled over (6 and 7 days in Today); Chart
    // has been in Today one day, and a kept item is old but not rolled over.
    const kept = {
      ...task,
      id: "kept",
      title: "Kept for today",
      scheduled_on: "2024-03-25",
      kept_on: today,
      sort_key: 4,
    };
    await openWorkspace(undefined, {
      ...snapshot,
      items: [call, analytics, twitter, chart, kept],
    });
    const titles = [analytics.title, twitter.title, chart.title, kept.title];
    const fullTags = titles.map(ageTag);
    expect(fullTags).toEqual(["6d", "7d", null, null]);
    // Open Needs you's question, so all four Up next rows show compactly.
    fireEvent.click(stream().getByRole("button", { name: call.title }));
    const compact = stream().getByRole("region", { name: "Up next · 4" });
    const compactTag = (title: string) =>
      within(compact)
        .getByRole("button", { name: new RegExp(title) })
        .querySelector(".attention-age")?.textContent ?? null;
    expect(titles.map(compactTag)).toEqual(fullTags);
  });

  it("says why a Needs you row with no question needs the user", async () => {
    const quiet = {
      ...task,
      id: "quiet",
      title: "Migrate the billing tables",
      scheduled_on: today,
      status: "active",
      agent_name: "Codex",
      created_by: "agent",
      last_heartbeat_at: "2024-04-03T09:00:00Z",
    } as const;
    const silent = {
      ...task,
      id: "silent",
      title: "Draft the launch post",
      scheduled_on: today,
      handoff: 1,
      handoff_note: null,
      agent_name: "claude-code",
      created_by: "agent",
    } as const;
    await openWorkspace(undefined, { ...snapshot, items: [quiet, silent] });
    const needs = region("Needs you");
    const sub = (title: string) =>
      document.getElementById(
        needs
          .getByRole("button", { name: title })
          .getAttribute("aria-describedby")!,
      )?.textContent;
    expect(sub(quiet.title)).toBe("Codex went quiet 3h ago: check on it");
    expect(sub(silent.title)).toBe("claude-code is waiting for your review");
    const actions = needs.getByRole("group", { name: `Act on ${quiet.title}` });
    expect(
      within(actions)
        .getAllByRole("button")
        .map(({ textContent }) => textContent),
    ).toEqual(["Check", "Mark done"]);
    expect(
      within(
        needs.getByRole("group", { name: `Answer ${silent.title}` }),
      ).getByRole("button", { name: "Mark done" }),
    ).toBeTruthy();

    // The row itself opens the item, as Check does.
    fireEvent.click(within(actions).getByRole("button", { name: "Check" }));
    expect(card().getByRole("note").textContent).toBe(
      "Codex went quiet 3h ago: check on it",
    );
    fireEvent.click(card().getByRole("button", { name: "Clear selection" }));
    fireEvent.click(
      region("Needs you").getByRole("button", { name: quiet.title }),
    );
    expect(card().getByRole("note").textContent).toBe(
      "Codex went quiet 3h ago: check on it",
    );
    fireEvent.click(card().getByRole("button", { name: "Clear selection" }));

    fireEvent.click(
      within(
        region("Needs you").getByRole("group", {
          name: `Act on ${quiet.title}`,
        }),
      ).getByRole("button", { name: "Mark done" }),
    );
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "SET_STATUS",
      input: { item_id: quiet.id, status: "done" },
    });
  });

  it("says All N done when every sub-item is done, and asks to mark it done", async () => {
    const parent = {
      ...task,
      id: "parent",
      title: "Ship the webhook",
      scheduled_on: today,
      progress: { done: 2, total: 2 },
    };
    await openWorkspace(undefined, {
      ...snapshot,
      items: [
        parent,
        kid("one", "First half", {
          parent_id: parent.id,
          status: "done",
          completed_at: "2024-04-03T10:00:00Z",
        }),
        kid("two", "Second half", {
          parent_id: parent.id,
          status: "done",
          completed_at: "2024-04-03T11:00:00Z",
        }),
      ],
    });
    const row = stream().getByRole("button", { name: parent.title });
    const sub = document.getElementById(row.getAttribute("aria-describedby")!);
    expect(sub?.textContent).toBe("All 2 done ✓");
    expect(sub?.querySelector(".attention-all-done")).toBeTruthy();
    fireEvent.click(row);
    expect(
      card().getByRole("heading", { name: "Sub-items · All 2 done ✓" }),
    ).toBeTruthy();
    expect(card().getByText("Ready to mark done?")).toBeTruthy();
  });

  it("lists exactly what the hidden count counts in a popover", async () => {
    const parked = {
      ...snapshot.projects[0],
      id: "parked",
      name: "Parked",
      hidden: 1 as const,
    };
    const tucked = {
      ...task,
      id: "tucked",
      title: "Tucked away",
      hidden: 1 as const,
    };
    const inParked = {
      ...task,
      id: "in-parked",
      title: "Parked and tucked",
      project_id: parked.id,
      hidden: 1 as const,
    };
    const someday = {
      ...task,
      id: "someday",
      title: "Someday hidden",
      scheduled_on: null,
      hidden: 1 as const,
    };
    await openWorkspace(undefined, {
      ...snapshot,
      projects: [...snapshot.projects, parked],
      items: [
        { ...task, id: "open", title: "Visible" },
        tucked,
        inParked,
        someday,
      ],
    });
    const count = screen.getByRole("button", { name: "4 hidden" });
    expect(count.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(count);
    const popover = screen.getByRole("dialog", { name: "Hidden" });
    const shows = within(popover).getAllByRole("button", { name: /^Show / });
    expect(shows.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Show Parked",
      `Show ${inParked.title}`,
      `Show ${someday.title}`,
      `Show ${tucked.title}`,
    ]);
    expect(count.textContent).toBe(`${shows.length} hidden`);
    expect(
      within(popover).getByRole("button", { name: /^Parked and tucked/ })
        .textContent,
    ).toBe("Parked and tucked · in hidden Parked");

    fireEvent.click(shows[3]);
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: tucked.id, hidden: false },
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Hidden" })).toBeNull();
    expect(document.activeElement).toBe(count);
    fireEvent.click(count);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog", { name: "Hidden" })).toBeNull();
  });

  it("shows only the current agent's reports under Latest from", async () => {
    const taken = { ...trading, agent_name: "agent-b" };
    const history: Event[] = [
      ...[1, 2, 3].map((id) => ({
        id,
        item_id: trading.id,
        at: `2024-04-0${id}T09:00:00.000Z`,
        actor: "agent-a",
        kind: "note" as const,
        detail: JSON.stringify({ new: `A report ${id}` }),
      })),
      {
        id: 4,
        item_id: trading.id,
        at: "2024-04-03T10:00:00.000Z",
        actor: "agent-b",
        kind: "note",
        detail: JSON.stringify({ new: "B report" }),
      },
    ];
    await openWorkspace(
      undefined,
      { ...snapshot, items: [taken, call, research] },
      (path) =>
        Response.json(
          path === `/api/items/${trading.id}/events`
            ? history.toReversed()
            : [],
        ),
    );
    fireEvent.click(stream().getByRole("button", { name: trading.title }));
    const latest = await card().findByRole("heading", {
      name: "Latest from agent-b",
    });
    expect(
      within(latest.parentElement!)
        .getAllByRole("listitem")
        .map(
          (entry) => entry.querySelector(".item-card-report-text")?.textContent,
        ),
    ).toEqual(["B report"]);
  });

  it("leaves out Latest from when the agent hasn't reported yet", async () => {
    const taken = { ...trading, agent_name: "agent-b" };
    await openWorkspace(
      undefined,
      { ...snapshot, items: [taken, call, research] },
      (path) =>
        Response.json(
          path === `/api/items/${trading.id}/events`
            ? reports.toReversed()
            : [],
        ),
    );
    fireEvent.click(stream().getByRole("button", { name: trading.title }));
    await card().findByText("Updated note · Report 4");
    expect(card().queryByRole("heading", { name: /^Latest from/ })).toBeNull();
  });

  it("marks a criterion the shadow judge found met with ✓", async () => {
    const shipped = {
      ...task,
      id: "shipped",
      title: "Shipped webhook",
      acceptance:
        '["Rejects unsigned requests","Logs each delivery","Retries twice"]',
      status: "done",
      completed_at: "2024-04-03T11:15:00.000Z",
    } as const;
    const events: Event[] = [
      {
        id: 2,
        item_id: shipped.id,
        at: "2024-04-03T11:16:00.000Z",
        actor: "judge",
        kind: "judged",
        detail: JSON.stringify({
          status_event_id: 1,
          model: "test/judge",
          criteria: JSON.parse(shipped.acceptance),
          probabilities: [0.9, 0.4, 0.1],
          evidence_supplied: true,
        }),
      },
      {
        id: 1,
        item_id: shipped.id,
        at: shipped.completed_at,
        actor: "Build agent",
        kind: "status",
        detail: JSON.stringify({ new: "done" }),
      },
    ];
    await openWorkspace(undefined, { ...snapshot, items: [shipped] }, () =>
      Response.json(events),
    );
    fireEvent.click(stream().getByRole("button", { name: shipped.title }));
    const criteria = within(
      card().getByRole("list", { name: "Acceptance criteria" }),
    );
    await waitFor(() =>
      expect(
        criteria.getAllByRole("listitem").map(({ textContent }) => textContent),
      ).toEqual([
        "✓Rejects unsigned requestsMet",
        "○Logs each deliveryNo evidence yet",
        "✕Retries twiceNot met",
      ]),
    );
    expect(criteria.getAllByRole("listitem")[0].hasAttribute("data-met")).toBe(
      true,
    );
    // A finished item offers Reopen in place of the finish buttons.
    expect(card().getByRole("button", { name: "Reopen" })).toBeTruthy();
    expect(card().queryByRole("button", { name: "✓ Done" })).toBeNull();
  });

  it("keeps a kept item out of review across a reload, with its true age, until three more days pass", async () => {
    const kept = { ...analytics, kept_on: today };
    const view = await openWorkspace(undefined, {
      ...day,
      items: [research, call, kept, twitter, chart, tucked],
    });
    // A reload: the keep came back from the server, and the schedule is as it was.
    expect(document.querySelector(".day-counts")?.textContent).toBe(
      "5 left today (2 need you) · 1 hidden · 2 rolled over",
    );
    expect(ageTag(analytics.title)).toBeNull();
    expect(rowItem(analytics.title).hasAttribute("data-rolled-over")).toBe(
      false,
    );
    fireEvent.click(
      stream().getByRole("button", { name: "Review 2 rolled over" }),
    );
    // Kept, it is not under review, so the review list leaves it out.
    expect(
      stream().queryByRole("button", { name: analytics.title }),
    ).toBeNull();
    view.unmount();

    // Three days later it is back for review, nine days old.
    vi.mocked(Date.now).mockReturnValue(Date.parse("2024-04-06T12:00:00Z"));
    await openWorkspace(undefined, {
      ...day,
      items: [kept, tucked],
    });
    expect(document.querySelector(".day-counts")?.textContent).toBe(
      "1 left today · 1 hidden · 1 rolled over",
    );
    expect(ageTag(analytics.title)).toBe("9d");
    expect(rowItem(analytics.title).hasAttribute("data-rolled-over")).toBe(
      true,
    );
  });

  it("keeps a waiting answer and its Undo through a card, review mode and the row leaving", async () => {
    await openWorkspace(undefined, day);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const sending = "Sending “Yes, I'll join” to claude-code";
    fireEvent.click(
      region("Needs you").getByRole("button", { name: "Yes, I'll join" }),
    );
    // Open a card at once: the lists give way to it, the toast stays.
    fireEvent.click(stream().getByRole("button", { name: analytics.title }));
    expect(screen.getByRole("region", selectedRegion)).toBeTruthy();
    expect(toastRegion().getByText(sending)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    // Into review mode and out again.
    fireEvent.click(
      stream().getByRole("button", { name: "Review 3 rolled over" }),
    );
    fireEvent.click(stream().getByRole("button", { name: "Done reviewing" }));
    expect(toastRegion().getByText(sending)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS - 1));
    expect(sent("ANSWER_HANDOFF")).toEqual([]);
    fireEvent.click(
      within(toastRegion().getByRole("status")).getByRole("button", {
        name: "Undo",
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toEqual([]);

    // Answer, open a card at once, and Undo from there.
    fireEvent.click(
      region("Needs you").getByRole("button", { name: "Yes, I'll join" }),
    );
    fireEvent.click(stream().getByRole("button", { name: twitter.title }));
    fireEvent.click(
      within(toastRegion().getByRole("status")).getByRole("button", {
        name: "Undo",
      }),
    );
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));

    // The answered row leaving the lists (moved out of Today) doesn't cancel it.
    fireEvent.click(
      region("Needs you").getByRole("button", { name: "Yes, I'll join" }),
    );
    TestSocket.current.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...call, hidden: 1 },
    } as SocketMessage);
    expect(stream().queryByRole("button", { name: call.title })).toBeNull();
    expect(toastRegion().getByText(sending)).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(ANSWER_DELAY_MS));
    expect(sent("ANSWER_HANDOFF")).toMatchObject([
      { input: { item_id: call.id, text: "Yes, I'll join" } },
    ]);
  });

  it("links review rows and radar bubbles, and returns to the review from a bubble's card", async () => {
    await openWorkspace(undefined, day);
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const bubble = (title: string) =>
      radar.getByRole("button", { name: title });
    const emphasis = (title: string) =>
      bubble(title).closest<SVGElement>(".radar-node")!;
    // Outside review nothing is dimmed.
    expect(emphasis(chart.title).hasAttribute("data-dimmed")).toBe(false);
    fireEvent.click(
      stream().getByRole("button", { name: "Review 3 rolled over" }),
    );
    // While reviewing, bubbles not under review fade to half.
    expect(emphasis(chart.title).hasAttribute("data-dimmed")).toBe(true);
    expect(emphasis(call.title).hasAttribute("data-dimmed")).toBe(true);
    expect(emphasis(research.title).hasAttribute("data-dimmed")).toBe(false);

    // A hovered review row lights its bubble, and a focused one too.
    fireEvent.pointerOver(
      stream().getByRole("button", { name: twitter.title }),
    );
    expect(emphasis(twitter.title).hasAttribute("data-highlighted")).toBe(true);
    fireEvent.pointerLeave(
      screen.getByRole("complementary", { name: "Day stream" }),
    );
    expect(emphasis(twitter.title).hasAttribute("data-highlighted")).toBe(
      false,
    );
    fireEvent.focus(
      within(
        screen.getByRole("group", { name: `Review ${analytics.title}` }),
      ).getByRole("button", { name: "Keep today" }),
    );
    expect(emphasis(analytics.title).hasAttribute("data-highlighted")).toBe(
      true,
    );
    // A hovered bubble lights its row.
    fireEvent.pointerOver(bubble(research.title));
    expect(rowItem(research.title).hasAttribute("data-highlighted")).toBe(true);
    expect(rowItem(analytics.title).hasAttribute("data-highlighted")).toBe(
      false,
    );

    // Keep one, then open a bubble's card: closing it returns to the review.
    fireEvent.click(
      within(
        screen.getByRole("group", { name: `Review ${analytics.title}` }),
      ).getByRole("button", { name: "Keep today" }),
    );
    const bar = () => stream().queryByRole("status")?.firstElementChild ?? null;
    expect(bar()?.textContent).toBe("↻ Reviewing rolled over · 2 left");
    fireEvent.click(bubble(twitter.title));
    expect(
      within(screen.getByRole("region", selectedRegion)).getByText(
        twitter.title,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(bar()?.textContent).toBe("↻ Reviewing rolled over · 2 left");
    // Escape closes the card the same way.
    fireEvent.click(bubble(twitter.title));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("region", selectedRegion)).toBeNull();
    expect(bar()?.textContent).toBe("↻ Reviewing rolled over · 2 left");
  });

  it("shades the card's footer while the body has more to scroll", async () => {
    const rich = {
      ...task,
      id: "rich",
      title: "Rich card",
      note: "A description that runs over several lines.",
      acceptance: '["Rejects unsigned requests","Logs each delivery"]',
      agent_name: "Codex",
    };
    const subItems = ["One", "Two", "Three"].map((title, index) => ({
      ...task,
      id: `sub-${index}`,
      title,
      parent_id: rich.id,
      depth: 2,
    }));
    const sizes = { scrollHeight: 900, clientHeight: 500, scrollTop: 0 };
    for (const [key, read] of [
      ["scrollHeight", () => sizes.scrollHeight],
      ["clientHeight", () => sizes.clientHeight],
      ["scrollTop", () => sizes.scrollTop],
    ] as const) {
      vi.spyOn(HTMLElement.prototype, key, "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.classList.contains("item-card-body") ? read() : 0;
      });
    }
    await openWorkspace(undefined, {
      ...snapshot,
      items: [rich, ...subItems],
    });
    fireEvent.click(stream().getByRole("button", { name: rich.title }));
    const section = screen.getByRole("region", selectedRegion);
    expect(section.hasAttribute("data-scroll-shadow")).toBe(true);
    // The footer's actions stay in the pinned footer.
    const foot = within(section.querySelector<HTMLElement>(".item-card-foot")!);
    expect(foot.getByRole("button", { name: "✓ Done" })).toBeTruthy();
    expect(foot.getByRole("button", { name: "Won't do" })).toBeTruthy();
    // Scrolled to the end, the shadow goes.
    sizes.scrollTop = 400;
    fireEvent.scroll(section.querySelector(".item-card-body")!);
    expect(section.hasAttribute("data-scroll-shadow")).toBe(false);
  });
});

describe("text line", () => {
  const prompts = () =>
    within(screen.getByRole("group", { name: "Quick prompts" }))
      .getAllByRole("button")
      .filter((button) => button.className === "prompt-pill")
      .map(({ textContent }) => textContent);

  it("keeps Send muted while the line is empty and primary with text", async () => {
    const { draft } = await openCommandBar();
    const send = () => screen.getByRole("button", { name: "Send" });
    expect(send().className).toBe("command-send");
    expect(send().hasAttribute("disabled")).toBe(true);
    fireEvent.change(draft, { target: { value: "   " } });
    expect(send().hasAttribute("disabled")).toBe(true);
    fireEvent.change(draft, { target: { value: "done" } });
    expect(send().hasAttribute("disabled")).toBe(false);
  });

  it("offers plan tomorrow and edit guidance as pills above the line, never a view change", async () => {
    const { submit } = await openCommandBar(
      Response.json({
        summary: "For tomorrow: Payment reliability.",
        changes: [],
        needsClarification: false,
      }),
    );
    expect(prompts()).toEqual(["plan tomorrow", "edit guidance"]);
    expect(
      screen.queryByRole("button", { name: "zoom into today" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "what needs me?" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "what is blocked?" }),
    ).toBeNull();
    const group = screen.getByRole("group", { name: "Quick prompts" });
    const line = screen.getByRole("textbox", { name: "Workspace command" });
    expect(
      group.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    for (const pill of within(group)
      .getAllByRole("button")
      .filter((button) => !button.hasAttribute("aria-label")))
      expect(pill.className).toBe("prompt-pill");
    fireEvent.click(screen.getByRole("button", { name: "plan tomorrow" }));
    await waitFor(() => expect(submit).toHaveBeenCalledWith("plan tomorrow"));
  });

  it("leaves out plan tomorrow without a command model", async () => {
    await openWorkspace();
    expect(prompts()).toEqual(["edit guidance"]);
  });
});

describe("agent status pill", () => {
  const working = {
    ...goal,
    status: "active",
    agent_name: "Build agent",
    last_heartbeat_at: "2024-04-03T11:59:30Z",
  } as const;
  const earlier = {
    ...tomorrow,
    id: "earlier",
    title: "Write the docs",
    status: "active",
    agent_name: "Docs bot",
    last_heartbeat_at: "2024-04-03T11:58:00Z",
  } as const;
  const waiting = {
    ...child,
    status: "blocked",
    handoff: 0,
    agent_name: "Nightly",
    last_heartbeat_at: "2024-04-03T10:00:00Z",
  } as const;

  it("uses the first outside tap only to dismiss agent status", async () => {
    await openWorkspace(undefined, { ...snapshot, items: [working] });
    const pill = screen.getByRole("button", {
      name: /^Build agent working on/,
    });
    fireEvent.click(pill);
    expect(pill.getAttribute("aria-expanded")).toBe("true");
    const row = within(
      document.querySelector<HTMLElement>(".attention-stream")!,
    ).getByRole("button", { name: goal.title });
    const tap = () => {
      const press = createEvent.pointerDown(row);
      Object.defineProperty(press, "pointerType", { value: "touch" });
      fireEvent(row, press);
      fireEvent.pointerUp(row);
      fireEvent.click(row);
    };
    tap();
    expect(pill.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Selected item" })).toBeNull();
    tap();
    expect(screen.getByRole("region", { name: "Selected item" })).toBeTruthy();
  });

  it("names the latest working agent, +N for the others and the count", async () => {
    await openWorkspace(undefined, {
      ...snapshot,
      settings: { ...snapshot.settings, agents_connected: 3 },
      items: [working, earlier, waiting],
    });
    const pill = within(screen.getByRole("banner")).getByRole("button", {
      name: /^Build agent working on/,
    });
    expect(pill.textContent).toBe(
      `Build agent working on ${goal.title} +1 · 3 agents▾`,
    );
    expect(
      pill.querySelector(".agent-pill-dot")?.hasAttribute("data-live"),
    ).toBe(true);
  });

  it("lists each agent with its state and selects its item", async () => {
    await openWorkspace(
      undefined,
      {
        ...snapshot,
        settings: { ...snapshot.settings, agents_connected: 4 },
        items: [working, earlier, waiting],
      },
      (path) =>
        path === "/api/tokens"
          ? Response.json([
              {
                id: "t1",
                label: "CI bot",
                scope: "report",
                last_used_at: null,
              },
              {
                id: "t2",
                label: "Nightly",
                scope: "report",
                last_used_at: "2024-04-03T11:00:00Z",
              },
            ])
          : Response.json([]),
    );
    fireEvent.click(
      within(screen.getByRole("banner")).getByRole("button", {
        name: /Build agent working on/,
      }),
    );
    const popover = within(
      screen.getByRole("dialog", { name: "Agent status" }),
    );
    await popover.findByText("Nightly");
    expect(popover.queryByText("CI bot")).toBeNull();
    const rows = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>(".agent-popover-row"),
        (row) => [
          row.dataset.state,
          row.querySelector(".agent-popover-name")?.textContent,
          row.querySelector(".agent-popover-what")?.textContent,
        ],
      );
    expect(rows()).toEqual([
      ["working", "Build agent", `${goal.title} · working now`],
      ["working", "Docs bot", "Write the docs · working now"],
      ["blocked", "Nightly", `Idle · waiting on ${child.title} (blocked)`],
    ]);
    fireEvent.click(popover.getByRole("button", { name: /^Nightly/ }));
    expect(screen.queryByRole("dialog", { name: "Agent status" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Selected item" })).getByRole(
        "heading",
        { name: child.title },
      ),
    ).toBeTruthy();
  });
});

describe("phone layout", () => {
  const rolled = {
    ...goal,
    progress: { done: 0, total: 0 },
    id: "rolled",
    title: "Publish release notes",
    scheduled_on: "2024-03-27",
  };
  const phoneDay = { ...snapshot, items: [rolled, child] };
  const menu = () =>
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
  const app = () => document.querySelector<HTMLElement>(".attention-app")!;

  it("filters List and Radar with a local phone Area choice", async () => {
    mockViewport(false);
    const projects = [
      { ...project, id: "a", name: "Alpha", area: "Personal" },
      { ...project, id: "b", name: "Beta", area: "Work" },
    ];
    const items = projects.map((p) => ({
      ...rolled,
      id: p.id,
      project_id: p.id,
      title: "Task " + p.name,
    }));
    await openWorkspace(undefined, { ...snapshot, projects, items });
    menu();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Area" })).getByText(
        "Work",
      ),
    );
    expect(document.querySelector(".phone-area-name")?.textContent).toBe(
      "Work",
    );
    expect(document.querySelector(".phone-list")?.textContent).toContain(
      "Task Beta",
    );
    expect(document.querySelector(".phone-list")?.textContent).not.toContain(
      "Task Alpha",
    );
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    expect(document.querySelector(".radar-svg")?.textContent).not.toContain(
      "Task Alpha",
    );
    expect(localStorage.getItem("heed.area.default")).toBe("Work");
    menu();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Area" })).getByText("All"),
    );
    expect(document.querySelector(".phone-area-name")).toBeNull();
  });
  it("offers Hidden items in Places only when needed and restores an item", async () => {
    mockViewport(false);
    await openWorkspace(undefined, { ...snapshot, items: [rolled] });
    menu();
    const places = within(screen.getByRole("navigation", { name: "Places" }));
    expect(screen.queryByRole("button", { name: /Hidden items/ })).toBeNull();
    const socket = TestSocket.current;
    socket.receive({
      type: "ITEM_UPSERT",
      seq: 2,
      item: { ...rolled, hidden: 1 },
    });
    fireEvent.click(places.getByRole("button", { name: "Hidden items · 1" }));
    const panel = within(screen.getByRole("dialog", { name: "Hidden items" }));
    fireEvent.click(
      panel.getByRole("button", { name: `Show ${rolled.title}` }),
    );
    expect(socket.latestRequest()).toMatchObject({
      type: "UPDATE_ITEM",
      input: { item_id: rolled.id, hidden: false },
    });
  });

  it("shows no List | Radar switch on a wide screen", async () => {
    mockViewport(true);
    await openWorkspace();
    expect(screen.queryByRole("tablist", { name: "View" })).toBeNull();
    expect(app().dataset.phoneTab).toBeUndefined();
  });

  it("hides the List | Radar switch on a phone while the workspace is empty", async () => {
    mockViewport(false);
    await openWorkspace(undefined, { ...snapshot, items: [] });
    expect(screen.queryByRole("tablist", { name: "View" })).toBeNull();
    TestSocket.current.receive({ ...snapshot, seq: 2 });
    expect(await screen.findByRole("button", { name: "Radar" })).toBeTruthy();
  });

  it("opens Agents from the phone header after the first item", async () => {
    mockViewport(false);
    await openWorkspace(undefined, {
      ...phoneDay,
      settings: { ...snapshot.settings, agents_connected: 0 },
      items: [{ ...rolled, agent_name: null }],
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect an agent" }));
    expect(screen.getByRole("dialog", { name: /Agent/i })).toBeTruthy();
  });

  it("shows only the microphone while the line is empty, Send once typed", async () => {
    mockViewport(false);
    await openWorkspace(undefined, phoneDay);
    const controls = document.querySelector<HTMLElement>(".command-controls")!;
    const draft = screen.getByRole("textbox", { name: "Workspace command" });
    // Without voice there is only Send.
    expect(controls.dataset.action).toBe("send");
    fireEvent.change(draft, { target: { value: "move Publish to the top" } });
    expect(controls.dataset.action).toBe("send");
  });

  it("defaults to the list on a phone and remembers the choice per device", async () => {
    mockViewport(false);
    const first = await openWorkspace();
    expect(screen.queryByRole("button", { name: "List" })).toBeNull();
    expect(app().dataset.phoneTab).toBe("list");
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    expect(app().dataset.phoneTab).toBe("radar");
    expect(localStorage.getItem("heed.phoneTab")).toBe("radar");
    first.unmount();
    await openWorkspace();
    expect(screen.queryByRole("button", { name: "Radar" })).toBeNull();
    expect(app().dataset.phoneTab).toBe("radar");
  });

  it("measures each newly visible Radar before ResizeObserver delivers a size", async () => {
    mockViewport(false, true);
    // display:none under List gives the mounted chart no usable initial size.
    vi.stubGlobal("ResizeObserver", undefined);
    const { container } = await openWorkspace(undefined, live043Snapshot);
    const chart = container.querySelector<HTMLElement>(".radar-chart")!;
    let width = 356;
    Object.defineProperties(chart, {
      clientWidth: {
        get: () => (app().dataset.phoneTab === "radar" ? width : 0),
      },
      clientHeight: {
        get: () => (app().dataset.phoneTab === "radar" ? 500 : 0),
      },
    });
    const view = () => chart.querySelector("svg")!.getAttribute("viewBox");
    const initial = view();
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    const first = view();
    expect(first).not.toBe(initial);
    expect(chart.querySelector("[data-compact]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    width = 284;
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    expect(view()).not.toBe(first);
  });

  it("uses the phone menu for places and settings, with shortcuts only on focus", async () => {
    mockViewport(false);
    await openWorkspace(undefined, {
      ...phoneDay,
      items: [
        rolled,
        {
          ...rolled,
          id: "later",
          title: "Long term",
          scheduled_on: "2025-01-02",
        },
        { ...rolled, id: "backlog", title: "No date", scheduled_on: null },
      ],
    });
    expect(
      screen.queryByRole("button", { name: /Review 1 rolled/ }),
    ).toBeNull();
    expect(screen.queryByRole("group", { name: "Quick prompts" })).toBeNull();
    fireEvent.focus(screen.getByRole("textbox", { name: "Workspace command" }));
    expect(screen.queryByRole("group", { name: "Quick prompts" })).toBeTruthy();
    menu();
    const toggle = screen.getByRole("switch", { name: "Show finished items" });
    const before = toggle.getAttribute("aria-checked");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).not.toBe(before);
    fireEvent.click(screen.getByRole("button", { name: /Later 1/ }));
    expect(document.querySelector(".phone-up-next")?.textContent).toBe(
      "Long term",
    );
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    expect(document.querySelector(".radar-phone-today")?.textContent).toBe(
      "TODAY",
    );
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(document.querySelector(".phone-up-next")?.textContent).toContain(
      rolled.title,
    );
    menu();
    fireEvent.click(screen.getByRole("button", { name: /Backlog 1/ }));
    expect(document.querySelector(".phone-up-next")?.textContent).toBe(
      "No date",
    );
    menu();
    fireEvent.click(screen.getByRole("button", { name: "Guidance" }));
    expect(screen.getByRole("dialog", { name: "Guidance" })).toBeTruthy();
  });

  it("compacts the text line while reviewing rolled-over items", async () => {
    mockViewport(false);
    await openWorkspace(undefined, phoneDay);
    const bar = () => document.querySelector<HTMLElement>(".command-bar")!;
    expect(bar().dataset.compact).toBeUndefined();
    menu();
    fireEvent.click(
      screen.getByRole("button", { name: /Rolled over 1 · Review/ }),
    );
    expect(bar().dataset.compact).toBe("true");
    expect(screen.queryByRole("group", { name: "Quick prompts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done reviewing" }));
    expect(bar().dataset.compact).toBeUndefined();
  });
});

it.each([
  ["every item at one priority", [5, 5, 5], false],
  ["two priorities in a band", [5, 5, 8], true],
])(
  "shows the size key only when two sizes are drawn (%s)",
  async (_, priorities, shown) => {
    await openWorkspace(undefined, {
      ...snapshot,
      items: priorities.map((priority, index) => ({
        ...goal,
        id: `size-${index}`,
        title: `Sized ${index}`,
        priority,
      })),
    });
    const key = within(screen.getByRole("list", { name: "Key" }));
    expect(
      key
        .queryAllByRole("listitem")
        .some((item) => item.textContent === "size = priority rank"),
    ).toBe(shown);
  },
);

it("shows the Time bands shortcuts as ring pills with counts, none for the band in focus", async () => {
  mockViewport(true, true);
  const { container } = await openWorkspace(undefined, {
    ...snapshot,
    items: [
      { ...goal, id: "now", title: "Now" },
      { ...goal, id: "someday", title: "Someday", scheduled_on: null },
    ],
  });
  const controls = container.querySelector<HTMLElement>(
    ".radar-band-controls",
  )!;
  const pill = (band: string) =>
    controls.querySelector<HTMLButtonElement>(`[data-band="${band}"]`)!;
  // Styled as a pill with its count; an empty band has none.
  expect(pill("backlog").className).toBe("radar-band-shortcut");
  expect(pill("backlog").textContent).toBe("Backlog · 1");
  expect(pill("this-week")).toBeNull();
  expect(pill("later")).toBeNull();
  // A click focuses the band, like its ring tag, and hides its own pill.
  fireEvent.click(pill("backlog"));
  await waitFor(() =>
    expect(screen.getByText("Focused: Backlog").hidden).toBe(false),
  );
  await waitFor(() => expect(pill("backlog").hidden).toBe(true));
});

describe("the live 0.4.40 workspace", () => {
  const today = [
    "Russian proofreading",
    "polish solv.chat admin panel UI",
    "add google analytics",
    "Twitter publish release notes",
    "Set up hosted propr for Katja",
    "trading game + zupaflow integration",
    "Test iOS app",
  ];
  const radar = () =>
    within(screen.getByRole("region", { name: "Attention field" }));
  const shownProjects = liveProjects.filter(({ id }) => id !== "inbox");

  // Hidden projects that stored colours of their own come after the shown
  // ones, so they never take a colour a shown project needs.
  const hiddenProjects = ["green", "clay", "cyan"].map((color, index) => ({
    ...project,
    id: `parked-${index}`,
    name: `Parked ${index}`,
    color,
    sort: 0,
    hidden: 1 as const,
  }));
  it.each([
    ["seven projects", liveProjects],
    [
      "seven projects and three hidden ones",
      [...hiddenProjects, ...liveProjects],
    ],
  ])(
    "draws seven distinct project colours everywhere, from colliding stored ones (%s)",
    async (_, projects) => {
      mockViewport(true, true);
      mockRadarSize(1400, 1000);
      const { container } = await openWorkspace(undefined, {
        ...liveSnapshot,
        projects,
      });
      // Each project's colour, from every place it is drawn.
      const drawn = new Map<string, Set<string>>();
      const record = (name: string, color: string | null | undefined) => {
        expect(color, name).toBeTruthy();
        drawn.set(name, (drawn.get(name) ?? new Set()).add(color!));
      };
      const projectOf = (title: string) =>
        liveProjects.find(
          ({ id }) =>
            liveSnapshot.items.find((item) => item.title === title)!
              .project_id === id,
        )!.name;
      // Rim tags and their slices.
      for (const rim of container.querySelectorAll<SVGGElement>(
        ".radar-project-rim",
      )) {
        const name = rim.querySelector(".radar-project-name")!.textContent!;
        record(name, rim.getAttribute("data-project"));
        record(
          name,
          rim
            .querySelector(".radar-project-badge")!
            .getAttribute("data-project"),
        );
        record(
          name,
          container
            .querySelector(`.radar-slice[data-sector="${rim.dataset.sector}"]`)!
            .getAttribute("data-project"),
        );
      }
      // Bubbles and list badges.
      for (const title of today) {
        const bubble = radar().getByRole("button", { name: title });
        record(
          projectOf(title),
          bubble
            .parentElement!.querySelector(".radar-disc")!
            .getAttribute("data-project"),
        );
        const row = [
          ...container.querySelectorAll<HTMLElement>(".attention-row"),
        ].find((row) => row.textContent?.includes(title))!;
        record(
          projectOf(title),
          row
            .closest("li")!
            .querySelector(".attention-project-badge")!
            .getAttribute("data-project"),
        );
      }
      // The treemap.
      switchLens("Treemap");
      const lens = screen.getByRole("region", { name: "Treemap" });
      for (const tile of lens.querySelectorAll<HTMLElement>(
        '.treemap-tile[data-kind="project"]',
      )) {
        const name = shownProjects.find(({ name }) =>
          tile.textContent?.includes(name),
        )?.name;
        if (!name) continue;
        record(
          name,
          tile.style
            .getPropertyValue("--tile-project")
            .replace(/^var\(--project-(\w+)\)$/, "$1"),
        );
      }

      // One colour per project wherever it is drawn, and no two alike.
      expect([...drawn.keys()].sort()).toEqual(
        shownProjects.map(({ name }) => name).sort(),
      );
      for (const [name, colors] of drawn) expect(colors.size, name).toBe(1);
      const colors = [...drawn.values()].map((set) => [...set][0]);
      expect(new Set(colors).size).toBe(7);
      // Goforex keeps its rose; solv.chat, which also stored rose, does not.
      expect([...drawn.get("Goforex")!]).toEqual(["rose"]);
      expect([...drawn.get("solv.chat")!]).not.toEqual(["rose"]);
    },
  );

  it("hides the size key while every Today bubble is the same size", async () => {
    mockViewport(true, true);
    mockRadarSize(1400, 1000);
    await openWorkspace(undefined, liveSnapshot);
    const sizeKey = () =>
      within(screen.getByRole("list", { name: "Key" }))
        .queryAllByRole("listitem")
        .some((item) => item.textContent === "size = priority rank");
    // The backlog's dots differ by rank, but are not in focus: only a band
    // drawn at full size, where ranks differ, earns the key.
    expect(sizeKey()).toBe(false);
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        '.radar-band-controls [data-band="backlog"]',
      )!,
    );
    await waitFor(() => expect(sizeKey()).toBe(true));
  });

  it.each([
    [1400, 990, 900, 830],
    [1920, 1080, 1320, 930],
  ])(
    "puts one token inside Today's bubbles at %ix%i, and the rest under the title",
    async (_width, _height, chartWidth, chartHeight) => {
      mockViewport(true, true);
      mockRadarSize(chartWidth, chartHeight);
      const { container } = await openWorkspace(undefined, {
        ...liveSnapshot,
        items: [
          ...liveSnapshot.items,
          {
            ...goal,
            id: "third-done",
            title: "Ship the onboarding emails",
            project_id: "heed",
            priority: 5,
            scheduled_on: "2024-04-03",
            progress: { done: 1, total: 3 },
          },
          {
            ...goal,
            id: "standup",
            title: "Standup with Katja",
            project_id: "propr",
            priority: 5,
            scheduled_on: "2024-04-03",
            time_type: "fixed" as const,
            time_at: "2024-04-03T14:00:00Z",
            progress: { done: 0, total: 0 },
          },
        ],
      });
      const radar = within(
        screen.getByRole("region", { name: "Attention field" }),
      );
      const bubble = (title: string) =>
        radar.getByRole("button", { name: title });
      const label = (id: string) =>
        container.querySelector<SVGGElement>(`[data-label-for="${id}"]`)!;
      const token = (title: string) =>
        bubble(title).querySelector(".radar-bubble-token");
      // One done child: a ✓ and a full ring, and the title alone on 2 lines.
      const zupaflow = "trading game + zupaflow integration";
      expect(token(zupaflow)?.getAttribute("data-glyph")).toBe("✓");
      expect(
        bubble(zupaflow)
          .querySelector(".radar-progress-ring")
          ?.getAttribute("data-full"),
      ).toBe("true");
      expect(label("zupaflow").querySelector(".radar-item-sub")).toBeNull();
      expect(
        label("zupaflow").querySelectorAll(".radar-item-title tspan"),
      ).toHaveLength(2);
      // 1 of 3 and a 14:00 meeting: each token is drawn once, inside the
      // bubble where it fits at 10 px or more, otherwise under the title.
      for (const [title, id, text] of [
        ["Ship the onboarding emails", "third-done", "1/3"],
        ["Standup with Katja", "standup", "14:00"],
      ] as const) {
        const inside = token(title);
        const sub = label(id).querySelector(".radar-item-sub")?.textContent;
        if (inside) {
          expect(inside.textContent, title).toBe(text);
          expect(Number(inside.getAttribute("font-size"))).toBeGreaterThan(0);
          expect(sub ?? "", title).not.toContain(text);
        } else expect(sub, title).toContain(text);
      }
      expect(token("Ship the onboarding emails")?.textContent).toBe("1/3");
      expect(token("Standup with Katja")?.textContent).toBe("14:00");
      const third = bubble("Ship the onboarding emails").querySelector(
        ".radar-progress-ring",
      )!;
      expect(third.getAttribute("stroke-dasharray")).toBe(`${1 / 3} 1`);
      // Plain items stay empty.
      expect(token("Russian proofreading")).toBeNull();
      expect(token("Test iOS app")).toBeNull();
    },
  );

  it.each([
    [1400, 990, 900, 830, "fixed"],
    [1400, 990, 900, 830, "deadline"],
    [1920, 1080, 1320, 930, "fixed"],
    [1920, 1080, 1320, 930, "deadline"],
  ] as const)(
    "draws a timed item's time inside its mid-size bubble at %ix%i (%s)",
    async (_width, _height, chartWidth, chartHeight, time_type) => {
      // Live 1400×990 regression: "Set up hosted propr for Katja", fixed at
      // 14:00 with no sub-items, drew an empty mid-size circle with "14:00"
      // still on its sub-line, though "1/3" went inside the same size.
      mockViewport(true, true);
      mockRadarSize(chartWidth, chartHeight);
      const { container } = await openWorkspace(undefined, {
        ...liveSnapshot,
        items: liveSnapshot.items.map((item) =>
          item.id === "katja"
            ? { ...item, time_type, time_at: "2024-04-03T14:00:00Z" }
            : item,
        ),
      });
      const bubble = within(
        screen.getByRole("region", { name: "Attention field" }),
      ).getByRole("button", { name: "Set up hosted propr for Katja" });
      const token = bubble.querySelector(".radar-bubble-token");
      // A deadline reads "by 14:00" where that fits, else "14:00".
      expect(token?.textContent).toMatch(
        time_type === "fixed" ? /^14:00$/ : /^(by )?14:00$/,
      );
      expect(token?.getAttribute("data-kind")).toBe(
        time_type === "fixed" ? "time" : "deadline",
      );
      expect(Number(token?.getAttribute("font-size"))).toBeGreaterThan(0);
      // The time leaves the sub-line, so the label is the title alone.
      const label = container.querySelector(`[data-label-for="katja"]`)!;
      expect(label.querySelector(".radar-item-sub")).toBeNull();
      expect(label.textContent).not.toContain("14:00");
      expect(
        label.querySelectorAll(".radar-item-title tspan").length,
      ).toBeLessThanOrEqual(2);
    },
  );

  it.each(["this-week", "later"])(
    "keeps Today's titles on two lines while %s is in focus",
    async (band) => {
      mockViewport(true, true);
      mockRadarSize(1400, 1000);
      // The person focused This week (or Later), which holds an item then.
      const { container } = await openWorkspace(undefined, {
        ...liveSnapshot,
        items: [
          ...liveSnapshot.items,
          {
            ...goal,
            id: "focused-item",
            title: "Plan the launch",
            project_id: "heed",
            progress: { done: 0, total: 0 },
            scheduled_on: band === "later" ? "2024-05-20" : "2024-04-05",
          },
        ],
      });
      const label = (id: string) =>
        container.querySelector<SVGGElement>(`[data-label-for="${id}"]`);
      const lines = (id: string) =>
        [...label(id)!.querySelectorAll(".radar-item-title tspan")].map(
          (line) => line.textContent,
        );
      const check = () => {
        for (const id of ["zupaflow", "katja"]) {
          expect(label(id)?.dataset.kind, id).toBe("today");
          expect(lines(id), id).toHaveLength(2);
          expect(lines(id).join(" "), id).not.toContain("…");
        }
        // Its one done child is a ✓ inside the bubble with a full progress
        // ring, not "1/1" under the title.
        const zupaflow = within(
          screen.getByRole("region", { name: "Attention field" }),
        ).getByRole("button", {
          name: "trading game + zupaflow integration",
        });
        expect(
          zupaflow
            .querySelector(".radar-bubble-token")
            ?.getAttribute("data-glyph"),
        ).toBe("✓");
        expect(
          zupaflow
            .querySelector(".radar-progress-ring")
            ?.getAttribute("data-full"),
        ).toBe("true");
        expect(label("zupaflow")!.querySelector(".radar-item-sub")).toBeNull();
      };
      check();
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          `.radar-band-controls [data-band="${band}"]`,
        )!,
      );
      // Laid out again for the new focus: its own label is full now.
      await waitFor(() =>
        expect(label("focused-item")?.dataset.kind).toBe("today"),
      );
      if (band === "this-week") check();
      else
        // Later's focus squeezes Today to a small disc: its labels keep the
        // same two-line budget, and drop to one line only where two have no
        // room in their slice.
        for (const id of ["solv-admin", "katja", "zupaflow", "ios"])
          expect(label(id)?.dataset.kind, id).toBe("today");
    },
  );

  it("counts the day without zero segments and offers no empty band shortcuts", async () => {
    mockViewport(true, true);
    mockRadarSize(1400, 1000);
    const { container } = await openWorkspace(undefined, liveSnapshot);
    expect(container.querySelector(".day-counts")?.textContent).toBe(
      "7 left today · 1 hidden · 5 rolled over",
    );
    const bands = [
      ...container.querySelectorAll<HTMLButtonElement>(
        ".radar-band-controls button",
      ),
    ].map((button) => button.dataset.band);
    expect(bands).not.toContain("this-week");
    expect(bands).not.toContain("later");
    expect(container.textContent).not.toMatch(/This week · 0|Later · 0/);
  });
});

describe("the live 0.4.41 workspace", () => {
  const todayIds = [
    "russian",
    "solv-admin",
    "analytics",
    "twitter",
    "katja",
    "zupaflow",
    "ios",
    "handoff-trading",
    "handoff-goforex",
  ];
  const handOff = live041Items.find(({ id }) => id === "handoff-trading")!;
  const stream = () =>
    within(screen.getByRole("complementary", { name: "Day stream" }));
  const card = () => within(screen.getByRole("region", selectedRegion));
  /** ChatGPT's activity on the item: the note it wrote, as an update. */
  const history: Event[] = [
    {
      id: 1,
      item_id: handOff.id,
      at: "2024-04-03T09:00:00.000Z",
      actor: "ChatGPT",
      kind: "handoff",
      detail: JSON.stringify({
        handoff: true,
        note: "Can you confirm the client accounts to hand off to? They asked for admin access on both the repository and the store accounts, and the release keys need a new home.",
      }),
    },
    {
      id: 2,
      item_id: handOff.id,
      at: "2024-04-03T10:00:00.000Z",
      actor: "ChatGPT",
      kind: "note",
      detail: JSON.stringify({ new: handOffNote }),
    },
  ];
  const open041 = () =>
    openWorkspace(undefined, live041Snapshot, (path) =>
      Response.json(
        path === `/api/items/${handOff.id}/events` ? history.toReversed() : [],
      ),
    );

  it("spreads Today's bubbles apart, keeps labels under them and Russian proofreading whole", async () => {
    mockViewport(true, true);
    // The radar's share of a 1400×990 window beside the right column.
    mockRadarSize(960, 880);
    const { container } = await openWorkspace(undefined, live041Snapshot);
    const label = (id: string) =>
      container.querySelector<SVGGElement>(`[data-label-for="${id}"]`)!;
    const lines = (id: string) =>
      [...label(id).querySelectorAll(".radar-item-title tspan")].map(
        ({ textContent }) => textContent,
      );
    // Goforex's slice holds Russian proofreading and the Goforex "Client
    // repo & builds": the title still fits whole, without "…".
    expect(lines("russian").join(" ")).toBe("Russian proofreading");
    for (const id of todayIds)
      expect(lines(id).join(" "), id).not.toContain("…");
    // Trading Game's three labels all hang under their bubbles, as every
    // Today label does wherever its slice has room below.
    for (const id of ["russian", "zupaflow", "ios", "handoff-trading"])
      expect(label(id).dataset.side, id).toBe("below");

    // No two Today bubbles come closer than a label keeps from a bubble.
    const pixels =
      1 /
      Number(
        label("russian")
          .querySelector(":scope > g")!
          .getAttribute("transform")!
          .match(/scale\(([\d.]+)\)/)![1],
      );
    const circles = todayIds.map((id) => {
      const bubble = container.querySelector(`[data-radar-bubble="${id}"]`)!;
      const [x, y] = bubble
        .closest(".radar-node")!
        .getAttribute("transform")!
        .match(/translate\(([-\d.]+),([-\d.]+)\)/)!
        .slice(1)
        .map(Number);
      const r = Number(bubble.querySelector(".radar-disc")!.getAttribute("r"));
      return { id, x, y, r };
    });
    for (const [index, a] of circles.entries())
      for (const b of circles.slice(index + 1))
        expect(
          (Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r) * pixels,
          `${a.id} and ${b.id}`,
        ).toBeGreaterThanOrEqual(6 - 1e-6);

    // Opened, as the person had it, its label stays under its bubble too:
    // a bigger bold label above it never wins over one below.
    fireEvent.click(
      within(screen.getByRole("region", { name: "Attention field" })).getByRole(
        "button",
        { name: handOff.title },
      ),
    );
    await waitFor(() =>
      expect(label("handoff-trading").dataset.selected).toBe("true"),
    );
    expect(label("handoff-trading").dataset.side).toBe("below");
  });

  it("keeps Up next whole under the open card and the Needs you bar", async () => {
    loadStyles("attention.css");
    mockViewport(true, true);
    await open041();
    fireEvent.click(stream().getByRole("button", { name: handOff.title }));
    await card().findByText(/^Flagged handoff · /);
    expect(
      stream().getByRole("region", { name: "1 more needs you" }),
    ).toBeTruthy();
    const compact = stream().getByRole("region", { name: "Up next · 7" });
    // Its header, its first rows and a visible "+N more".
    expect(within(compact).getByRole("heading").textContent).toBe(
      "Up next · 7",
    );
    expect(compact.querySelectorAll(".attention-title")).toHaveLength(5);
    const more = within(compact).getByRole("button", {
      name: "Show 2 more in Up next today",
    });
    // The list keeps its natural height and never clips its rows: the card
    // gives way, and past its floor the column scrolls.
    for (const element of [
      compact,
      compact.querySelector(".attention-card")!,
      compact.querySelector("ul")!,
    ]) {
      const style = getComputedStyle(element);
      expect(style.overflow).not.toBe("hidden");
      expect(style.display).not.toBe("none");
    }
    expect(getComputedStyle(compact).flexShrink).toBe("0");
    expect(getComputedStyle(more).display).not.toBe("none");
    const rail = screen.getByRole("complementary", { name: "Day stream" });
    // The column starts scrolling only after the short cold reveal.
    await waitFor(() => expect(getComputedStyle(rail).overflow).toBe("auto"), {
      timeout: 2000,
    });
    expect(
      getComputedStyle(
        screen.getByRole("region", selectedRegion).closest(".item-card")!,
      ).minHeight,
    ).not.toBe("0px");
  });

  it("leaves the current note and audit events out of Latest from", async () => {
    mockViewport(true, true);
    await open041();
    fireEvent.click(stream().getByRole("button", { name: handOff.title }));
    // History has them: the handoff and the note update.
    await card().findByText(/^Flagged handoff · /);
    // The note shows once, in the description box, and the handoff is the
    // question box above; with no other progress note, there is no section.
    expect(card().queryByRole("heading", { name: /^Latest from/ })).toBeNull();
    expect(
      card()
        .getAllByText((_, element) => element?.textContent === handOffNote)
        .filter((element) => !element.closest(".selected-history")),
    ).toHaveLength(1);
  });

  it("lists an earlier progress note under Latest from, one line until clicked", async () => {
    mockViewport(true, true);
    const earlier: Event = {
      ...history[1]!,
      id: 99,
      at: "2024-04-03T08:00:00.000Z",
      detail: JSON.stringify({ new: "Pushed the build scripts" }),
    };
    await openWorkspace(undefined, live041Snapshot, (path) =>
      Response.json(
        path === `/api/items/${handOff.id}/events`
          ? [earlier, ...history].toReversed()
          : [],
      ),
    );
    fireEvent.click(stream().getByRole("button", { name: handOff.title }));
    const latest = await card().findByRole("heading", {
      name: "Latest from ChatGPT",
    });
    const reports = within(latest.parentElement!).getAllByRole("button");
    expect(reports.map(({ textContent }) => textContent)).toEqual([
      "Pushed the build scripts",
    ]);
    const [report] = reports;
    expect(report!.className).toBe("item-card-report-text");
    expect(report!.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(report!);
    expect(report!.getAttribute("aria-expanded")).toBe("true");
  });

  it("lists items by their short title, as the radar does, with no Open button", async () => {
    mockViewport(true, true);
    await open041();
    const needs = within(screen.getByRole("region", { name: "Needs you" }));
    for (const id of ["handoff-trading", "handoff-goforex"]) {
      const item = live041Items.find((item) => item.id === id)!;
      const row = needs.getByRole("button", { name: item.title });
      expect(row.querySelector(".attention-title")?.textContent).toBe(
        "Client repo & builds",
      );
      // The full title shows on hover, and in the card.
      expect(row.title).toBe(item.title);
    }
    expect(needs.queryByRole("button", { name: "Open" })).toBeNull();
    // A title without a short one reads in full, with no hover title.
    const russian = stream().getByRole("button", {
      name: "Russian proofreading",
    });
    expect(russian.querySelector(".attention-title")?.textContent).toBe(
      "Russian proofreading",
    );
    expect(russian.title).toBe("");

    fireEvent.click(needs.getByRole("button", { name: handOff.title }));
    // The card heads with the short title too, the full title under it.
    const heading = card().getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe(handOff.short_title);
    expect(heading.getAttribute("aria-label")).toBe(handOff.title);
    expect(card().getByText(handOff.title).className).toBe(
      "item-card-subtitle",
    );
    // The other one, in the bar under the card, also reads its short title.
    const chip = within(
      stream().getByRole("region", { name: "1 more needs you" }),
    ).getByRole("button", {
      name: "Hand off Goforex repo access and automated builds to clients",
    });
    expect(rowTitle(chip)).toBe("Client repo & builds");
  });

  it("counts the needs inside what is left today", async () => {
    mockViewport(true, true);
    const { container } = await openWorkspace(undefined, live041Snapshot);
    expect(container.querySelector(".day-counts")?.textContent).toBe(
      "9 left today (2 need you) · 1 hidden · 5 rolled over",
    );
  });
});

describe("the live 0.4.44 workspace", () => {
  const todayIds = [
    "russian",
    "solv-admin",
    "analytics",
    "twitter",
    "zupaflow",
    "ios",
    "handoff-trading",
    "handoff-goforex",
  ];
  /** A bubble's radius as drawn. */
  const radius = (container: HTMLElement, id: string) =>
    Number(
      container
        .querySelector(`[data-radar-bubble="${id}"] .radar-disc`)!
        .getAttribute("r"),
    );
  const sizeKey = () =>
    within(screen.getByRole("list", { name: "Key" }))
      .queryAllByRole("listitem")
      .some((item) => item.textContent === "size = priority rank");

  it.each([
    [900, 830],
    [1320, 930],
  ])(
    "draws Katja's priority 10 larger than Today's 5s, with the size key (%ix%i)",
    async (width, height) => {
      // Live regression: one item at 10 and eight at 5 all ranked large, so
      // the higher priority looked like the rest and the key had no size.
      mockViewport(true, true);
      mockRadarSize(width, height);
      const { container } = await openWorkspace(undefined, live044Snapshot);
      const fives = todayIds.map((id) => radius(container, id));
      expect(new Set(fives).size).toBe(1);
      expect(radius(container, "katja")).toBeGreaterThan(fives[0] * 1.4);
      expect(sizeKey()).toBe(true);
      // Every Today title keeps its place under its bubble.
      for (const id of [...todayIds, "katja"])
        expect([
          id,
          container
            .querySelector(`[data-label-for="${id}"][data-side]`)
            ?.getAttribute("data-side"),
        ]).toEqual([id, "below"]);
    },
  );
});

describe("the live workspace's backlog dots at 1400×850", () => {
  it("counts no drawn dot in a +N, and names every dot it leaves unlabelled", async () => {
    // Live regression (#207): ProPR's, Heed's and mcptest's backlog dots were
    // drawn without labels and showed "+1", "+1" and "+2" chips beside them,
    // which read as hidden items.
    mockViewport(true, true);
    mockRadarSize(938, 460);
    const { container } = await openWorkspace(undefined, live044Snapshot);
    const backlog = live044Snapshot.items.filter(
      (item) => item.id.startsWith("live-backlog-") && !item.hidden,
    );
    const drawn = backlog.filter((item) =>
      container.querySelector(`[data-radar-bubble="${item.id}"]`),
    );
    // A "+N" counts only items with no dot drawn.
    const counted = [
      ...container.querySelectorAll(".radar-slice-more text"),
    ].reduce((sum, chip) => sum + Number(chip.textContent!.slice(1)), 0);
    expect(counted).toBe(backlog.length - drawn.length);
    // A dot whose label has no room keeps its dot, named by its title, with
    // the title in its hover and focus tooltip.
    for (const item of drawn) {
      if (container.querySelector(`[data-label-for="${item.id}"]`)) continue;
      const dot = container.querySelector<SVGGElement>(
        `[data-radar-bubble="${item.id}"]`,
      )!;
      expect(dot.getAttribute("aria-label")).toBe(item.title);
      expect(dot.getAttribute("tabindex")).toBe("0");
      fireEvent.focus(dot);
      expect(container.querySelector(".radar-tooltip")?.textContent).toContain(
        item.title,
      );
      fireEvent.blur(dot);
      fireEvent.pointerEnter(dot, { pointerType: "mouse" });
      expect(container.querySelector(".radar-tooltip")?.textContent).toContain(
        item.title,
      );
      fireEvent.pointerLeave(dot);
    }
  });
});

describe("the live 0.4.43 workspace", () => {
  it("holds the other sectors when a Today item moves into Backlog", async () => {
    mockViewport(true, true);
    const resize = mockRadarSize(900, 760);
    const { container } = await openWorkspace(undefined, live043Snapshot);
    // Browser layout settles at a fractional size after the first snapshot.
    resize(900, 759.3);
    const moved = live043Snapshot.items.find(
      (item) => item.id === "analytics",
    )!;
    const position = (id: string) =>
      container
        .querySelector<SVGGElement>(`[data-radar-bubble="${id}"]`)
        ?.parentElement?.getAttribute("transform");
    const others = live043Snapshot.items
      .filter(
        (item) => item.project_id !== moved.project_id && position(item.id),
      )
      .map((item) => item.id);
    expect(others.length).toBeGreaterThan(6);
    const before = others.map(position);
    const start = position(moved.id);
    TestSocket.current.receive({
      ...live043Snapshot,
      seq: 2,
      items: live043Snapshot.items.map((item) =>
        item.id === moved.id
          ? {
              ...item,
              scheduled_on: null,
              layout_pos: '{"radar":{"angle":0.55,"radius":0.6}}',
            }
          : item,
      ),
    });
    expect(position(moved.id)).toBeTruthy();
    expect(position(moved.id)).not.toBe(start);
    expect(others.map(position)).toEqual(before);
  });

  it("dismisses a phone card menu without closing the sheet underneath", async () => {
    mockViewport(false, true);
    mockRadarSize(350, 480);
    const { container } = await openWorkspace(undefined, live043Snapshot);
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    fireEvent.click(container.querySelector('[data-radar-bubble="twitter"]')!);
    const more = screen.getByRole("button", { name: /^More actions for/ });
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const svg = container.querySelector(".radar-svg")!;
    const press = rotationPointer("touch", 0);
    fireEvent.pointerDown(svg, press);
    fireEvent.pointerUp(svg, press);
    fireEvent.click(svg);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(
      container.querySelector(".attention-stream[data-card]"),
    ).toBeTruthy();
    expect(container.querySelector(".radar-start-bubble")).toBeNull();
  });

  it("shows a waiting pill and retains the selected phone label while the sheet is open", async () => {
    mockViewport(false, true);
    mockRadarSize(350, 480);
    const { container } = await openWorkspace(undefined, {
      ...live043Snapshot,
      settings: { ...live043Snapshot.settings, agents_connected: 0 },
    });
    expect(container.querySelector(".phone-status")?.textContent).toContain(
      "waiting",
    );
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    const label = () => container.querySelector('[data-label-for="analytics"]');
    expect(label()).toBeTruthy();
    fireEvent.click(
      container.querySelector('[data-radar-bubble="analytics"]')!,
    );
    expect(
      container.querySelector(".attention-stream[data-card]"),
    ).toBeTruthy();
    expect(label()?.getAttribute("data-selected")).toBe("true");
    expect(container.querySelector(".selected-title")).not.toBe(
      document.activeElement,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    fireEvent.click(screen.getByRole("button", { name: "Radar" }));
    const bubble = container.querySelector('[data-radar-bubble="analytics"]')!;
    expect(bubble.getAttribute("aria-pressed")).toBe("false");
    expect(bubble.querySelector(".radar-selection")).toBeNull();
    expect(label()).toBeTruthy();
  });

  it("suppresses the hover box only for a complete inline title", async () => {
    mockViewport(true, true);
    mockRadarSize(900, 760);
    const { container } = await openWorkspace(undefined, {
      ...snapshot,
      items: [{ ...goal, title: "Ship" }],
    });
    const dot = container.querySelector('[data-radar-bubble="goal"]')!;
    expect(
      container.querySelector('[data-label-for="goal"]')?.textContent,
    ).toContain("Ship");
    fireEvent.pointerEnter(dot, { pointerType: "mouse" });
    expect(container.querySelector(".radar-tooltip")).toBeNull();
  });

  const todayIds = [
    "russian",
    "solv-admin",
    "analytics",
    "twitter",
    "katja",
    "zupaflow",
    "ios",
    "handoff-trading",
    "handoff-goforex",
  ];
  /** Each Today bubble's radius as drawn. */
  const radii = (container: HTMLElement) =>
    todayIds.map((id) =>
      Number(
        container
          .querySelector(`[data-radar-bubble="${id}"] .radar-disc`)!
          .getAttribute("r"),
      ),
    );
  const sizeKey = () =>
    within(screen.getByRole("list", { name: "Key" }))
      .queryAllByRole("listitem")
      .some((item) => item.textContent === "size = priority rank");

  it.each([
    [820, 754],
    [900, 830],
    [960, 880],
  ])(
    "draws Today's default-priority bubbles at one size, with no size key (%ix%i)",
    async (width, height) => {
      // Live regression: in a crowded radar the slices that shrank their
      // bubbles to keep titles whole drew them about a quarter smaller than
      // the others' (34 px against 26 px across), and the key, rightly, had
      // no size entry, since every rank is the same.
      mockViewport(true, true);
      mockRadarSize(width, height);
      const { container } = await openWorkspace(undefined, live043Snapshot);
      expect(new Set(radii(container)).size).toBe(1);
      expect(sizeKey()).toBe(false);
    },
  );

  it("shows the size key when ranks differ, and one size for each rank", async () => {
    mockViewport(true, true);
    mockRadarSize(820, 754);
    const { container } = await openWorkspace(undefined, {
      ...live043Snapshot,
      items: live043Snapshot.items.map((item) =>
        item.id === "analytics" ? { ...item, priority: 3 } : item,
      ),
    });
    const drawn = radii(container);
    const small = drawn[todayIds.indexOf("analytics")];
    const others = drawn.filter((_, index) => todayIds[index] !== "analytics");
    expect(new Set(others).size).toBe(1);
    expect(small).toBeLessThan(others[0]);
    expect(sizeKey()).toBe(true);
  });

  it("draws the ✓ bubble's ring at the normal weight and names it in the key", async () => {
    // Live regression (0.4.45): "trading game + zupaflow integration", whose
    // one sub-item is done, drew its whole outline in the heavy progress
    // stroke, which read as selected, and the key never said what ✓ meant.
    mockViewport(true, true);
    mockRadarSize(960, 880);
    const { container } = await openWorkspace(undefined, live043Snapshot);
    const bubble = container.querySelector('[data-radar-bubble="zupaflow"]')!;
    expect(
      bubble.querySelector('.radar-bubble-token[data-kind="done"]'),
    ).toBeTruthy();
    expect(
      bubble.querySelector(".radar-progress-ring")!.hasAttribute("data-full"),
    ).toBe(true);
    const css = readFileSync(`${import.meta.dirname}/radar.css`, "utf8");
    expect(css).toMatch(
      /\.radar-progress-ring\[data-full\]\s*\{\s*stroke-width:\s*2;/,
    );
    const key = within(screen.getByRole("list", { name: "Key" }));
    expect(
      key
        .getAllByRole("listitem")
        .some((item) => item.textContent === "all sub-items done"),
    ).toBe(true);
  });

  it("leaves the ✓ out of the key while no bubble draws it", async () => {
    await openWorkspace();
    const key = within(screen.getByRole("list", { name: "Key" }));
    expect(
      key
        .getAllByRole("listitem")
        .some((item) => item.textContent === "all sub-items done"),
    ).toBe(false);
  });

  it("zooms into Today from the toolbar's Today button and back", async () => {
    mockViewport(true, true);
    mockRadarSize(960, 880);
    await openWorkspace(undefined, live043Snapshot);
    const region = screen.getByRole("region", { name: "Attention field" });
    const svg = region.querySelector<SVGSVGElement>("svg.radar-svg")!;
    const zoom = within(region).getByRole("group", { name: "Radar zoom" });
    const today = () =>
      within(zoom).getByRole("button", { name: "Zoom into Today" });
    expect(today().textContent).toBe("Today");
    expect(today().getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(today());
    await waitFor(() =>
      expect(today().getAttribute("aria-pressed")).toBe("true"),
    );
    expect(zoomTransform(svg).k).toBeGreaterThan(1.2);
    // The whole of Today is in view, so no caption names the project that
    // happens to sit in the middle, over the TODAY ring label.
    expect(
      within(region).queryByRole("group", { name: "Zoomed cell" }),
    ).toBeNull();
    fireEvent.click(today());
    await waitFor(() =>
      expect(today().getAttribute("aria-pressed")).toBe("false"),
    );
    expect(zoomTransform(svg).k).toBe(1);
  });
});

describe("radar cold start", () => {
  const chart = () => document.querySelector<HTMLElement>(".radar-chart")!;
  const settling = () => [
    ...document.querySelectorAll<SVGGElement>(".radar-node[data-settle]"),
  ];

  async function connect() {
    fetchSession.mockImplementation(async (path: string) =>
      path === "/api/me"
        ? Response.json({
            workspaceId: "default",
            user: { id: "user-1", email: "person@example.test", name: null },
          })
        : Response.json([]),
    );
    const previousSocket = TestSocket.current;
    render(<App />);
    await waitFor(() => expect(TestSocket.current).not.toBe(previousSocket));
    return TestSocket.current;
  }

  it("reserves the phone switch row without advertising views before the snapshot", async () => {
    mockViewport(false);
    const socket = await connect();
    expect(document.querySelector(".phone-tabs")).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    socket.receive(snapshot);
    expect(screen.getByRole("button", { name: "Radar" })).toBeTruthy();
  });

  it("pulses the rings while loading, with no first-run card or hint yet", async () => {
    const socket = await connect();
    expect(chart().dataset.coldStart).toBe("loading");
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
    expect(chart().querySelector(".radar-empty-hint")).toBeNull();
    expect(
      screen.queryByRole("heading", {
        name: "Tell Heed what you're working on.",
      }),
    ).toBeNull();
    // Only an empty first snapshot shows them.
    socket.receive({
      ...snapshot,
      items: [],
      settings: { ...snapshot.settings, agents_connected: 0 },
    });
    expect(chart().dataset.coldStart).toBe("settle");
    expect(screen.getByRole("region", { name: "Get started" })).toBeTruthy();
    expect(chart().querySelector(".radar-empty-hint")).toBeTruthy();
  });

  it("settles the first snapshot's bubbles ring by ring, then never again", async () => {
    const socket = await connect();
    socket.receive(snapshot);
    expect(chart().dataset.coldStart).toBe("settle");
    const nodes = settling();
    expect(nodes.length).toBeGreaterThan(0);
    // Every bubble and its label carry their delay.
    const rings = ["today", "this-week", "later", "backlog"];
    const order = nodes
      .map((node) => ({
        ring: rings.indexOf(node.dataset.band ?? ""),
        delay: parseFloat(node.style.getPropertyValue("--settle-delay")),
      }))
      .sort((a, b) => a.delay - b.delay)
      .map(({ ring }) => ring);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const node of nodes) {
      expect(node.style.getPropertyValue("--settle-delay")).toMatch(/ms$/);
      // They grow in place: no offset.
      expect(node.style.getPropertyValue("--settle-x")).toBe("");
    }
    expect(
      document.querySelectorAll(".radar-bubble-label[data-settle]").length,
    ).toBeGreaterThan(0);
    // Once it has played, the attributes come off.
    await waitFor(() => expect(chart().dataset.coldStart).toBeUndefined(), {
      timeout: 2000,
    });
    expect(settling()).toEqual([]);
    // A resync after a reconnect, or any live update, does not replay it.
    socket.receive({ ...snapshot, seq: snapshot.seq + 1 });
    expect(chart().dataset.coldStart).toBeUndefined();
    expect(settling()).toEqual([]);
  });

  it("ends the settle when a drag starts, so the drop does not replay it", async () => {
    const socket = await connect();
    socket.receive({ ...snapshot, items: [goal] });
    expect(chart().dataset.coldStart).toBe("settle");
    expect(settling().length).toBeGreaterThan(0);
    const radar = within(
      screen.getByRole("region", { name: "Attention field" }),
    );
    const release = startRadarRingDrop(
      radar.getByRole("button", { name: goal.title }),
      true,
    );
    expect(chart().dataset.dragging).toBe("true");
    expect(chart().dataset.coldStart).toBeUndefined();
    expect(settling()).toEqual([]);
    // Dropped well before the settle's own timer would have cleared it.
    release();
    expect(chart().dataset.dragging).toBe("false");
    expect(chart().dataset.coldStart).toBeUndefined();
    expect(settling()).toEqual([]);
    expect(
      document.querySelectorAll(".radar-bubble-label[data-settle]").length,
    ).toBe(0);
  });

  it("plays again after a workspace reset", async () => {
    const socket = await connect();
    socket.receive(snapshot);
    await waitFor(() => expect(chart().dataset.coldStart).toBeUndefined(), {
      timeout: 2000,
    });
    act(() => socket.close(WORKSPACE_RESET_CLOSE_CODE));
    await waitFor(() => expect(chart().dataset.coldStart).toBe("loading"));
    expect(appShell().dataset.coldStart).toBe("loading");
    expect(document.querySelector(".shell-headline")).toBeTruthy();
  });

  const appShell = () => document.querySelector<HTMLElement>(".attention-app")!;

  /** Everything that decides the radar's box: the page's slots and rows. */
  function radarLayout() {
    const children = (selector: string) =>
      [...document.querySelector(selector)!.children].map(
        (child) => `${child.tagName}.${child.className}`,
      );
    return {
      app: children(".attention-app"),
      header: children(".attention-header"),
      stage: children(".attention-stage"),
      field: children(".attention-field"),
      sentence: children(".day-sentence"),
      lens: children(".attention-lens"),
      frame: children(".radar-frame"),
      footer: children(".attention-footer"),
      commandBar: children(".command-bar"),
      // The boxes' own size props (the drawing inside fits whatever box it
      // has, with room for the project tags reserved while loading).
      sizes: [".attention-lens", ".radar", ".radar-frame", ".radar-chart"].map(
        (selector) => {
          const node = document.querySelector<HTMLElement>(selector)!;
          return [node.style.cssText, node.getAttribute("width")];
        },
      ),
      svg: ["width", "height", "class"].map((name) =>
        document.querySelector(".radar-svg")!.getAttribute(name),
      ),
    };
  }

  it("shows only placeholders while loading: no headline, agent count or hint links", async () => {
    await connect();
    expect(appShell().dataset.coldStart).toBe("loading");
    // No headline that the data might take back.
    expect(
      screen.queryByText(/Nothing needs you|Nothing is blocked/),
    ).toBeNull();
    expect(
      document.querySelector(".day-sentence h1 .shell-headline"),
    ).toBeTruthy();
    // No agent pill saying "0 agents · idle", only its room.
    expect(screen.queryByText(/0 agents|idle|Connect an agent/)).toBeNull();
    expect(document.querySelector(".attention-meta .shell-pill")).toBeTruthy();
    // No hint links and no first-run card.
    expect(
      within(
        screen.getByRole("group", { name: "Quick prompts" }),
      ).queryAllByRole("button"),
    ).toEqual([]);
    expect(screen.queryByText("plan tomorrow")).toBeNull();
    expect(screen.queryByText("edit guidance")).toBeNull();
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
    // Soft card shapes hold the right column.
    const stream = screen.getByRole("complementary", { name: "Day stream" });
    expect(stream.getAttribute("aria-busy")).toBe("true");
    expect(
      stream.querySelectorAll(".shell-card").length,
    ).toBeGreaterThanOrEqual(2);
    // A slow load says so in the radar's centre, never in a line that
    // pushes the layout.
    expect(
      document.querySelector(".attention-footer .connection-status"),
    ).toBeNull();
    expect(chart().querySelector(".radar-loading-status")?.textContent).toMatch(
      /workspace…$/,
    );
  });

  it("keeps the radar's box the same from loading to loaded", async () => {
    const socket = await connect();
    const loading = radarLayout();
    expect(loading.frame).toContain("DIV.radar-footer");
    socket.receive(snapshot);
    expect(appShell().dataset.coldStart).toBe("settle");
    expect(document.querySelector(".shell-headline")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).not.toBe("");
    // Same slots, same rows, same drawing area: only their contents change.
    expect(radarLayout()).toEqual(loading);
    // And the reveal's attribute comes off once it has played.
    await waitFor(() => expect(appShell().dataset.coldStart).toBeUndefined(), {
      timeout: 2000,
    });
    socket.receive({ ...snapshot, seq: snapshot.seq + 1 });
    expect(appShell().dataset.coldStart).toBeUndefined();
  });

  it("paints the same shell while the session is checked", async () => {
    let resolve!: (response: Response) => void;
    fetchSession.mockImplementation((path: string) =>
      path === "/api/me"
        ? new Promise<Response>((done) => (resolve = done))
        : Promise.resolve(Response.json([])),
    );
    render(<App />);
    expect(screen.queryByText("Sign in to your workspace.")).toBeNull();
    expect(appShell().dataset.coldStart).toBe("loading");
    expect(chart().dataset.coldStart).toBe("loading");
    const session = radarLayout();
    expect(screen.queryByText(/Nothing needs you|0 agents/)).toBeNull();
    const previousSocket = TestSocket.current;
    resolve(
      Response.json({
        workspaceId: "default",
        user: { id: "user-1", email: "person@example.test", name: null },
      }),
    );
    await waitFor(() => expect(TestSocket.current).not.toBe(previousSocket));
    // The workspace, still loading, has exactly the shell's boxes (its
    // header adds only the wordmark's menu, which takes no room).
    const workspace = radarLayout();
    expect({ ...workspace, header: [] }).toEqual({ ...session, header: [] });
    expect(workspace.header.length).toBe(session.header.length);
    expect(document.querySelector(".attention-meta .shell-pill")).toBeTruthy();
  });
});

it("fills wide desktop cards and scales the same packing when the viewport grows", async () => {
  vi.stubGlobal("innerWidth", 1920);
  const resize = mockRadarSize(1378, 786);
  await openWorkspace(undefined, live041Snapshot);
  const globe = (height: number) => {
    const svg = document.querySelector(".radar-chart > .radar-svg")!;
    return (
      (2 * RADAR_RADIUS * height) /
      Number(svg.getAttribute("viewBox")!.split(" ")[3])
    );
  };
  const places = () =>
    [...document.querySelectorAll<HTMLElement>("[data-radar-bubble]")].map(
      bubblePoint,
    );
  const start = places();
  expect(start.length).toBeGreaterThan(10);
  expect(globe(786) / 835).toBeGreaterThanOrEqual(0.85);
  vi.stubGlobal("innerWidth", 2560);
  resize(2014, 1143);
  expect(globe(1143) / 1192).toBeGreaterThanOrEqual(0.85);
  expect(places()).toEqual(start);
  resize(2510, 1269);
  expect(places()).toEqual(start);
});

it("manages shortcuts locally with add, edit, drag, keyboard and removal Undo", async () => {
  const { draft, send, submit } = await openCommandBar();
  const socket = TestSocket.current;
  const button = (name: string) => screen.getByRole("button", { name });
  let seq = 1;
  let previous = "";
  async function ack(labels: string[]) {
    await waitFor(() => {
      expect(socket.latestRequest().type).toBe("SET_SHORTCUTS");
      expect(socket.latestRequest().requestId).not.toBe(previous);
    });
    const req = socket.latestRequest();
    if (req.type !== "SET_SHORTCUTS") throw Error("shortcut request missing");
    previous = req.requestId;
    expect(req.input.after.map((entry) => entry.label)).toEqual(labels);
    socket.receive({
      type: "SETTINGS_UPDATE",
      seq: ++seq,
      settings: { ...snapshot.settings, shortcuts: req.input.after },
    });
    socket.receive({ type: "ACK", seq: ++seq, requestId: previous });
    await act(async () => {});
  }
  fireEvent.click(button("Add shortcut"));
  expect(draft.value).toBe("save shortcut: ");
  send('save shortcut "triage": history');
  await ack(["plan tomorrow", "edit guidance", "triage"]);
  fireEvent.keyDown(button("triage"), { key: "ArrowLeft", altKey: true });
  await ack(["plan tomorrow", "triage", "edit guidance"]);
  fireEvent.dragStart(button("triage"));
  fireEvent.dragOver(button("plan tomorrow"));
  fireEvent.drop(button("plan tomorrow"));
  await ack(["triage", "plan tomorrow", "edit guidance"]);
  for (const detail of [1, 2]) {
    const shortcut = button("triage");
    const down = createEvent.pointerDown(shortcut);
    Object.defineProperties(down, {
      isPrimary: { value: true },
      button: { value: 0 },
      pointerType: { value: "mouse" },
    });
    fireEvent(shortcut, down);
    fireEvent.click(shortcut, { detail });
  }
  expect(draft.value).toBe('edit shortcut "triage": history');
  send('edit shortcut "triage": what is blocked');
  await ack(["triage", "plan tomorrow", "edit guidance"]);
  fireEvent.click(button("triage"), { shiftKey: true });
  expect(draft.value).toBe("what is blocked");
  fireEvent.change(draft, { target: { value: "" } });
  fireEvent.click(button("Remove shortcut triage"));
  await ack(["plan tomorrow", "edit guidance"]);
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await ack(["triage", "plan tomorrow", "edit guidance"]);
  expect(submit).not.toHaveBeenCalled();
});

it("pins the command that produced the reply without issuing it again", async () => {
  const { send, submit } = await openCommandBar(
    commandResult("Here are the changes."),
  );
  send("summarize changes");
  fireEvent.click(await screen.findByRole("button", { name: "Pin" }));
  await waitFor(() =>
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "SET_SHORTCUTS",
      input: {
        after: expect.arrayContaining([
          { label: "summarize changes", text: "summarize changes" },
        ]),
      },
    }),
  );
  expect(submit).toHaveBeenCalledTimes(1);
});

describe("suggestions from agents", () => {
  const pending = {
    id: "s1",
    token_id: "t1",
    agent: "Codex",
    title: "Upgrade the SDK",
    short_title: null,
    note: null,
    project_id: project.id,
    project: null,
    parent_id: null,
    scheduled_on: null,
    priority: null,
    reason: "The build warns on every run.",
    created_at: "2024-04-03T11:00:00Z",
  };

  it("shows a quiet chip at the bottom of the right column, below Up next today", async () => {
    mockViewport(true);
    await openWorkspace(undefined, {
      ...snapshot,
      settings: { ...snapshot.settings, suggestions: [pending] },
    });
    const stream = screen.getByRole("complementary", { name: "Day stream" });
    const chip = within(stream).getByRole("button", {
      name: "Suggestions · 1",
    });
    expect(stream.lastElementChild?.contains(chip)).toBe(true);
    fireEvent.click(chip);
    fireEvent.click(
      screen.getByRole("button", { name: "Add Upgrade the SDK" }),
    );
    expect(TestSocket.current.latestRequest()).toMatchObject({
      type: "ACCEPT_SUGGESTION",
      input: { suggestion_id: "s1" },
    });
    act(() =>
      TestSocket.current.receive({
        type: "SETTINGS_UPDATE",
        seq: 2,
        settings: { ...snapshot.settings, suggestions: [] },
      }),
    );
    expect(screen.queryByRole("button", { name: /^Suggestions/ })).toBeNull();
  });

  it("puts the same chip in the phone's list", async () => {
    mockViewport(false);
    await openWorkspace(undefined, {
      ...snapshot,
      settings: { ...snapshot.settings, suggestions: [pending] },
    });
    const list = document.querySelector(".phone-list") as HTMLElement;
    expect(
      within(list).getByRole("button", { name: "Suggestions · 1" }),
    ).toBeTruthy();
  });

  it("sets a connection's mode from the text line, naming it, with Undo", async () => {
    await openWorkspace(undefined, snapshot, (path) =>
      path === "/api/tokens"
        ? Response.json([
            {
              id: "t1",
              label: "Codex",
              scope: "report",
              default_project_id: null,
              last_used_at: null,
              created_at: "2024-04-01T00:00:00Z",
              add_policy: "free",
            },
          ])
        : path === "/api/connected-apps"
          ? Response.json([
              {
                id: "g1",
                label: "ChatGPT",
                client_name: "ChatGPT",
                scope: "report",
                last_used_at: null,
                add_policy: null,
              },
            ])
          : Response.json([]),
    );
    const socket = TestSocket.current;
    await sendCommand("Codex can only suggest new items");
    await waitFor(() =>
      expect(socket.latestRequest()).toMatchObject({
        type: "SET_ADD_POLICY",
        input: { token_id: "t1", policy: "suggest" },
      }),
    );
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: 2,
        requestId: socket.latestRequest().requestId,
      }),
    );
    expect(
      await screen.findByText("Set token “Codex” to Suggest."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(socket.latestRequest()).toMatchObject({
      type: "SET_ADD_POLICY",
      input: { token_id: "t1", policy: "free" },
    });
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: 3,
        requestId: socket.latestRequest().requestId,
      }),
    );

    await sendCommand("ignore new items from ChatGPT");
    await waitFor(() =>
      expect(socket.latestRequest()).toMatchObject({
        type: "SET_ADD_POLICY",
        input: { token_id: "g1", policy: "ignore" },
      }),
    );
    await act(async () =>
      socket.receive({
        type: "ACK",
        seq: 4,
        requestId: socket.latestRequest().requestId,
      }),
    );
    expect(
      await screen.findByText("Set app “ChatGPT” to Ignore new items."),
    ).toBeTruthy();
  });
});
