import { expect, it } from "vitest";
import type { Item } from "@heedwork/core";
import {
  agentActivity,
  agentPillText,
  agentPillTone,
  agentSummaries,
} from "./agent-status";
import { goal, now } from "./workspace-fixtures";

const item = (patch: Partial<Item>): Item => ({ ...goal, ...patch });

const codex = item({
  id: "codex",
  title: "Implement the Goforex chart analyser",
  short_title: "Goforex chart",
  status: "active",
  agent_name: "Codex",
  last_heartbeat_at: "2024-04-03T11:59:00Z",
});
const claude = item({
  id: "claude",
  title: "Migrate billing",
  status: "active",
  agent_name: "claude-code",
  last_heartbeat_at: "2024-04-03T11:55:00Z",
});
const dotBlocked = item({
  id: "dot-blocked",
  title: "mcptest article visualisation",
  status: "blocked",
  agent_name: "OpenAI Dot",
  last_heartbeat_at: "2024-04-03T10:00:00Z",
  updated_at: "2024-04-03T10:00:00Z",
});
const dotQueued = item({
  id: "dot-queued",
  title: "Backtest the strategy",
  agent_name: "OpenAI Dot",
  updated_at: "2024-04-03T11:00:00Z",
});
const stale = item({
  id: "stale",
  title: "Old work",
  status: "active",
  agent_name: "Nightly",
  last_heartbeat_at: "2024-04-03T09:00:00Z",
});

it("names the most recently active working agent, then +N and the count", () => {
  const summaries = agentSummaries([claude, codex, dotBlocked], now);
  expect(summaries.map(({ name, state }) => [name, state])).toEqual([
    ["Codex", "working"],
    ["claude-code", "working"],
    ["OpenAI Dot", "blocked"],
  ]);
  expect(agentPillText(summaries, 4)).toEqual({
    live: true,
    lead: "Codex",
    what: "working on Goforex chart",
    more: "+1",
    count: "4 agents",
  });
});

it("ranks working agents by their working item, not newer finished work", () => {
  const older = item({
    id: "older",
    title: "Older work",
    status: "active",
    agent_name: "Agent A",
    last_heartbeat_at: "2024-04-03T11:50:00Z",
  });
  const finished = item({
    id: "finished",
    title: "Finished work",
    status: "done",
    agent_name: "Agent A",
    last_heartbeat_at: "2024-04-03T11:59:00Z",
  });
  const newer = item({
    id: "newer",
    title: "Newer work",
    status: "active",
    agent_name: "Agent B",
    last_heartbeat_at: "2024-04-03T11:58:00Z",
  });
  const summaries = agentSummaries([older, finished, newer], now);
  expect(summaries.map(({ name, item }) => [name, item?.id])).toEqual([
    ["Agent B", "newer"],
    ["Agent A", "older"],
  ]);
  expect(agentPillText(summaries)).toMatchObject({
    lead: "Agent B",
    what: "working on Newer work",
    more: "+1",
  });
});

it("shows one working agent without +N", () => {
  const summaries = agentSummaries([claude, dotQueued], now);
  expect(agentPillText(summaries, 2)).toEqual({
    live: true,
    lead: "claude-code",
    what: "working on Migrate billing",
    more: undefined,
    count: "2 agents",
  });
});

it("says idle with a grey dot when no agent is working", () => {
  const summaries = agentSummaries([stale, dotQueued], now);
  expect(summaries.every(({ state }) => state !== "working")).toBe(true);
  expect(agentPillText(summaries, 3)).toEqual({
    live: false,
    count: "3 agents · idle",
  });
  expect(agentPillText([], 1)).toEqual({
    live: false,
    count: "1 agent · idle",
  });
  // Without a connected count, the agents seen on items count.
  expect(agentPillText(summaries).count).toBe("2 agents · idle");
});

it("lists connected agents with no items and says what each is doing", () => {
  const summaries = agentSummaries([codex, dotBlocked, dotQueued, stale], now, [
    "codex",
    "Docs",
  ]);
  expect(summaries.map(({ name }) => name)).toEqual([
    "codex",
    "OpenAI Dot",
    "Nightly",
    "Docs",
  ]);
  expect(summaries.map((summary) => agentActivity(summary, now))).toEqual([
    "Implement the Goforex chart analyser · working now",
    "Idle · waiting on mcptest article visualisation (blocked)",
    "Idle · last seen 3h ago",
    "Idle · not seen yet",
  ]);
  // A blocked item wins over a newer queued one.
  expect(summaries[1].item?.id).toBe("dot-blocked");
  expect(summaries[3].item).toBeUndefined();
});

it("skips hidden items and finished work", () => {
  const summaries = agentSummaries(
    [item({ ...codex, hidden: 1 }), item({ ...dotBlocked, status: "done" })],
    now,
  );
  expect(summaries).toEqual([
    {
      name: "OpenAI Dot",
      state: "idle",
      item: undefined,
      seenAt: Date.parse("2024-04-03T10:00:00Z"),
    },
  ]);
});

it("keeps the trigger flat while every agent is idle, tinted only for work or a need", () => {
  const tone = (items: Item[]) =>
    agentPillTone(items, agentSummaries(items, now), now);
  // Idle and blocked agents: a flat trigger.
  expect(tone([dotBlocked, dotQueued])).toBeUndefined();
  expect(tone([])).toBeUndefined();
  // An agent working tints it.
  expect(tone([codex, dotQueued])).toBe("working");
  // Something an agent reports on needs the user: a handoff or a stale item.
  const asking = item({ ...dotQueued, id: "asking", handoff: 1 });
  expect(tone([asking])).toBe("needs");
  expect(tone([codex, asking])).toBe("needs");
  expect(tone([stale])).toBe("needs");
  // Not once it is finished or hidden.
  expect(tone([{ ...asking, status: "done" }])).toBeUndefined();
  expect(tone([{ ...asking, hidden: 1 }])).toBeUndefined();
});
