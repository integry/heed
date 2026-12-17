import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { AgentsPanel } from "./AgentsPanel";
import { ApiContext, createApi, useResource } from "./api";
import { McpUsage, type McpUsageSnapshot } from "./McpUsage";

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});

afterEach(cleanup);

function UsageFixture() {
  const resource = useResource<McpUsageSnapshot>("/api/mcp-usage");
  return <McpUsage resource={resource} />;
}

function mount(
  fetcher: (path: string, signal?: AbortSignal) => Promise<unknown>,
  panel = <UsageFixture />,
) {
  const getJson = vi.fn(fetcher);
  const api = {
    ...createApi(),
    getJson: async <T,>(path: string, signal?: AbortSignal) =>
      (await getJson(path, signal)) as T,
  };
  render(<ApiContext.Provider value={api}>{panel}</ApiContext.Provider>);
  return getJson;
}

const counts = {
  calls: 11,
  estimated_input_tokens: 96,
  estimated_output_tokens: 350,
};
const snapshot = {
  days: 7,
  totals: counts,
  tools: [
    {
      tool: "update_item",
      calls: 8,
      estimated_input_tokens: 24,
      estimated_output_tokens: 30,
    },
    {
      tool: "get_canvas",
      calls: 3,
      estimated_input_tokens: 72,
      estimated_output_tokens: 320,
    },
  ],
  connections: [{ id: "agent-1", label: "My agent", ...counts }],
};

it("shows expanded estimates and sorts tools by footprint on open", async () => {
  const getJson = mount(async () => snapshot);
  expect(
    screen.getByRole("heading", { name: "Usage · last 7 days" }),
  ).toBeTruthy();
  const tools = await screen.findByRole("table", { name: "By tool" });
  expect(getJson).toHaveBeenCalledExactlyOnceWith(
    "/api/mcp-usage",
    expect.any(AbortSignal),
  );
  expect(screen.getByText("Last 7 UTC days, including today.")).toBeTruthy();
  expect(screen.getByText("Est. input tokens")).toBeTruthy();
  expect(screen.getByText("Est. output tokens")).toBeTruthy();
  expect(screen.getByText(/aren’t billed usage/)).toBeTruthy();
  expect(
    within(tools)
      .getAllByRole("rowheader")
      .map((row) => row.textContent),
  ).toEqual(["get_canvas", "update_item"]);
  expect(
    within(within(tools).getAllByRole("row")[1]).getByText("320"),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("table", { name: "By connection" })).getByText(
      "My agent",
    ),
  ).toBeTruthy();
  expect(getJson).toHaveBeenCalledTimes(1);
});

it("shows a loading state then permits retry and manual refresh without polling", async () => {
  let rejectInitial!: (reason: Error) => void;
  let call = 0;
  const getJson = mount(async () => {
    call++;
    if (call === 1)
      return new Promise((_, reject) => {
        rejectInitial = reject;
      });
    if (call === 2)
      return {
        days: 7,
        tools: [],
        connections: [],
        totals: {
          calls: 0,
          estimated_input_tokens: 0,
          estimated_output_tokens: 0,
        },
      };
    return snapshot;
  });
  expect((await screen.findByRole("status")).textContent).toBe(
    "Loading MCP usage…",
  );
  rejectInitial(new Error("Internal diagnostics that should not be rendered"));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Try refreshing",
  );
  expect(screen.queryByText(/Internal diagnostics/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(
    await screen.findByText("No MCP tool calls recorded in this period."),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(await screen.findByRole("table", { name: "By tool" })).toBeTruthy();
  expect(getJson).toHaveBeenCalledTimes(3);
});

it("cancels the in-flight fetch when the dialog unmounts", async () => {
  let signal: AbortSignal | undefined;
  const getJson = mount(async (_, requestSignal) => {
    signal = requestSignal;
    return new Promise(() => {});
  });
  await waitFor(() => expect(getJson).toHaveBeenCalledTimes(1));
  cleanup();
  await waitFor(() => expect(signal?.aborted).toBe(true));
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps the usage section out of Agents when its permission or connections are hidden", async () => {
  const props = {
    close: () => {},
    ask: () => {},
    items: new Map(),
    now: Date.now(),
    live: false,
    addPolicy: "suggest" as const,
    save: async () => ({ type: "ACK" as const, requestId: "test", seq: 1 }),
  };
  const getJson = mount(
    async () => [],
    <AgentsPanel {...props} showConnections />,
  );
  await screen.findByText("No agents connected yet.");
  expect(
    screen.queryByRole("heading", { name: "Usage · last 7 days" }),
  ).toBeNull();
  expect(getJson.mock.calls.every(([path]) => path !== "/api/mcp-usage")).toBe(
    true,
  );
  cleanup();

  const hidden = mount(
    async () => [],
    <AgentsPanel {...props} showConnections={false} showMcpUsage />,
  );
  expect(hidden).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("heading", { name: "Usage · last 7 days" }),
  ).toBeNull();
});

it.each(["none", "scroll", "focus"])(
  "only corrects a delayed connection-list shift when the user's movement is %s",
  async (movement) => {
    const resource = { data: snapshot, loading: false, reload: () => {} };
    const dialogContent = (connectionsLoading: boolean) => (
      <dialog open>
        <button type="button">Another control</button>
        <McpUsage
          resource={resource}
          openAtUsage
          connectionsLoading={connectionsLoading}
        />
      </dialog>
    );
    const { rerender } = render(dialogContent(true));
    const dialog = screen.getByRole("dialog");
    const heading = screen.getByRole("heading", {
      name: "Usage · last 7 days",
    });
    Object.defineProperty(dialog, "clientHeight", { value: 300 });
    const scrolled = vi.fn(() => {
      dialog.scrollTop = 42;
    });
    Object.defineProperty(heading, "scrollIntoView", { value: scrolled });
    const bounds = vi.spyOn(heading, "getBoundingClientRect");
    bounds.mockReturnValue(new DOMRect(0, 40, 100, 20));
    await waitFor(() => expect(scrolled).toHaveBeenCalledOnce());
    expect(document.activeElement).toBe(heading);
    if (movement === "scroll") dialog.scrollTop = 120;
    const other = screen.getByRole("button", { name: "Another control" });
    if (movement === "focus") other.focus();

    // The credentials finish loading and move the heading out of the viewport.
    bounds.mockReturnValue(new DOMRect(0, 440, 100, 20));
    rerender(dialogContent(false));
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    expect(scrolled).toHaveBeenCalledTimes(movement === "none" ? 2 : 1);
    expect(document.activeElement).toBe(movement === "focus" ? other : heading);
    if (movement === "scroll") expect(dialog.scrollTop).toBe(120);

    // Refetching independently for a connection change does not pin the user.
    rerender(dialogContent(true));
    rerender(dialogContent(false));
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    expect(scrolled).toHaveBeenCalledTimes(movement === "none" ? 2 : 1);
  },
);
