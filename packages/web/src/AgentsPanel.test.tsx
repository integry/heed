import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { AgentsPanel } from "./AgentsPanel";
import { ApiContext, createApi } from "./api";

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.open = true;
    },
  });
});
afterEach(cleanup);

const usedAt = "2026-12-17T17:00:00Z";
const props = {
  close: () => {},
  ask: () => {},
  items: new Map(),
  now: Date.parse(usedAt),
  live: false,
  addPolicy: "suggest" as const,
  save: async () => ({ type: "ACK" as const, requestId: "test", seq: 1 }),
  showConnections: true,
};

it("shares one snapshot across matching connected rows and details, and refreshes both", async () => {
  let revised = false;
  let incompatibleApi = false;
  const usageReads = vi.fn();
  const api = {
    ...createApi(),
    getJson: async <T,>(path: string) => {
      if (path === "/api/tokens")
        return [
          {
            id: "token-a",
            label: "Build agent",
            scope: "report",
            last_used_at: usedAt,
          },
          {
            id: "no-activity",
            label: "Quiet agent",
            scope: "report",
            last_used_at: usedAt,
          },
          {
            id: "unused",
            label: "Unused agent",
            scope: "report",
            last_used_at: null,
          },
        ] as T;
      if (path === "/api/connected-apps")
        return [
          {
            id: "app-b",
            label: "Review agent",
            scope: "report",
            last_used_at: usedAt,
          },
        ] as T;
      if (path !== "/api/mcp-usage")
        throw new Error(`Unexpected fixture path ${path}`);
      usageReads();
      if (incompatibleApi) return {} as T;
      const build = {
        calls: revised ? 40 : 34,
        estimated_input_tokens: 700,
        estimated_output_tokens: revised ? 3500 : 2500,
      };
      const review = {
        calls: 1,
        estimated_input_tokens: 100,
        estimated_output_tokens: 100,
      };
      return {
        days: 7,
        totals: { ...build, calls: build.calls + review.calls },
        tools: [],
        connections: [
          { ...build, id: "token-a", label: "Build agent's old name" },
          { ...review, id: "app-b", label: "Review agent" },
          {
            calls: 0,
            estimated_input_tokens: 0,
            estimated_output_tokens: 0,
            id: "no-activity",
            label: "Quiet agent",
          },
          { ...review, id: "deleted", label: "Quiet agent" },
        ],
      } as T;
    },
  };
  render(
    <ApiContext.Provider value={api}>
      <AgentsPanel {...props} showMcpUsage />
    </ApiContext.Provider>,
  );
  const connected = await screen.findByRole("region", {
    name: "Connected · 3",
  });
  expect(
    await within(connected).findByText(/34 calls · ~3\.2k tokens this week/i),
  ).toBeTruthy();
  const agentRow = (name: string) =>
    within(within(connected).getByText(name).closest("li")!);
  expect(agentRow("Build agent").getByText(/34 calls/)).toBeTruthy();
  expect(
    agentRow("Review agent").getByText(/1 call · ~200 tokens/),
  ).toBeTruthy();
  expect(agentRow("Quiet agent").queryByText(/calls? ·/)).toBeNull();
  expect(agentRow("Unused agent").queryByText(/calls? ·/)).toBeNull();
  expect(screen.getByRole("table", { name: "By connection" })).toBeTruthy();
  expect(usageReads).toHaveBeenCalledOnce();

  revised = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(
    await agentRow("Build agent").findByText(/40 calls · ~4\.2k/i),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("table", { name: "By connection" })).getByText(
      "40",
    ),
  ).toBeTruthy();
  expect(usageReads).toHaveBeenCalledTimes(2);

  incompatibleApi = true;
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(
    await screen.findByText("Couldn’t load MCP usage. Try refreshing."),
  ).toBeTruthy();
  expect(
    agentRow("Build agent").getByRole("button", {
      name: "Disconnect Build agent",
    }),
  ).toBeTruthy();
  expect(agentRow("Build agent").queryByText(/calls? ·/)).toBeNull();
  expect(usageReads).toHaveBeenCalledTimes(3);
});
