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
import type { CanvasItem, SocketMessage } from "@heedwork/core";
import { App } from "./App";
import { child, goal, snapshot, tomorrow } from "./workspace-fixtures";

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

  await type("zoom into today");
  ranInBrowser();
  // The view changed: Today fills the radar.
  expect(zoomTransform(svg).k).toBeGreaterThan(1);
  // One quiet line in the prompts' place, not a reply or a stacked toast.
  const note = within(screen.getByRole("region", { name: "View" }));
  expect(note.getByRole("status").textContent).toBe("Zoomed into TodayUndo");
  expect(screen.queryByRole("group", { name: "Quick prompts" })).toBeNull();
  expect(
    document.querySelector(".command-overlay .toast-region")?.children.length,
  ).toBe(0);

  fireEvent.click(note.getByRole("button", { name: "Undo" }));
  expect(zoomTransform(svg).k).toBe(1);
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
  expect(prompts.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "plan tomorrow",
    "review rolled over",
    "reply to ChatGPT",
    "edit guidance",
  ]);

  fireEvent.click(prompts.getByRole("button", { name: "reply to ChatGPT" }));
  await waitFor(() =>
    expect(line().getAttribute("placeholder")).toMatch(/ChatGPT/),
  );
  expect(commands).toEqual([]);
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
