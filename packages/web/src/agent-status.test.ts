/// <reference types="node" />

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Item, TokenMetadata } from "@heedwork/core";
import { agentMeta, agentRows } from "./AgentsPanel";
import {
  agentActivity,
  agentItemLabel,
  agentPillLabel,
  agentPillText,
  agentPillTone,
  agentSummaries,
  connectedAgents,
  wentQuiet,
} from "./agent-status";
import { agentState, assignedState } from "./agent-state";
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
  const summaries = agentSummaries([dotBlocked, dotQueued], now);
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
  const docs = item({ id: "docs", title: "Docs", agent_name: "Docs" });
  expect(agentPillText(agentSummaries([dotBlocked, docs], now)).count).toBe(
    "2 agents · idle",
  );
});

it("says how many agents are stalled, never idle, while the menu shows one", () => {
  // Live 0.4.45: the pill read "1 agent · idle" while the menu showed
  // Nightly as "Stalled · last seen 3h ago".
  const summaries = agentSummaries([stale, dotQueued], now);
  expect(summaries.map(({ state }) => state)).toEqual(["stalled", "idle"]);
  expect(agentPillText(summaries, 1)).toEqual({
    live: false,
    count: "1 agent",
    stalled: "1 stalled",
  });
  expect(agentPillText(summaries, 3)).toMatchObject({
    count: "3 agents",
    stalled: "1 stalled",
  });
  // A working agent leads, and the stalled one still shows.
  expect(agentPillText(agentSummaries([codex, stale], now), 2)).toEqual({
    live: true,
    lead: "Codex",
    what: "working on Goforex chart",
    more: undefined,
    count: "2 agents",
    stalled: "1 stalled",
  });
});

it("names the pill with plain commas, never a stray separator", () => {
  // Live 0.4.48: the pill read "2 agents · , 1 stalled".
  const quiet = agentPillText(agentSummaries([stale, dotQueued], now), 2);
  expect(agentPillLabel(quiet)).toBe("2 agents, 1 stalled");
  const busy = agentPillText(agentSummaries([codex, stale], now), 2);
  expect(agentPillLabel(busy)).toBe(
    "Codex working on Goforex chart, 2 agents, 1 stalled",
  );
  const idle = agentPillText(agentSummaries([dotQueued], now), 3);
  expect(agentPillLabel(idle)).toBe("3 agents · idle");
});

it("lists connected agents with no items and says what each is doing", () => {
  const summaries = agentSummaries([codex, dotBlocked, dotQueued, stale], now, [
    "codex",
    "Docs",
  ]);
  expect(summaries.map(({ name }) => name)).toEqual([
    "codex",
    "Nightly",
    "OpenAI Dot",
    "Docs",
  ]);
  expect(summaries.map((summary) => agentActivity(summary, now))).toEqual([
    "Goforex chart · working now",
    "Stalled · last seen 3h ago",
    "Idle · waiting on mcptest article visualisation (blocked)",
    "Idle · not seen yet",
  ]);
  // A blocked item wins over a newer queued one.
  expect(summaries[2].item?.id).toBe("dot-blocked");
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
      connected: false,
    },
  ]);
});

it("keeps the trigger flat while every agent is idle, tinted only for work or a stall", () => {
  const tone = (items: Item[]) => agentPillTone(agentSummaries(items, now));
  // Idle and blocked agents: a flat trigger.
  expect(tone([dotBlocked, dotQueued])).toBeUndefined();
  expect(tone([])).toBeUndefined();
  // An agent working tints it teal.
  expect(tone([codex, dotQueued])).toBe("working");
  // An agent that went quiet on active work: amber, as the pill says "stalled".
  expect(tone([stale])).toBe("needs");
  expect(tone([codex, stale])).toBe("needs");
});

it("gives waiting agents an amber count even alongside active work", () => {
  // Live 0.4.51 (dark): "2 agents · idle" sat on an amber fill because an
  // agent's item held a handoff, which reads as the attention colour.
  const asking = item({ ...dotQueued, id: "asking", handoff: 1 });
  const summaries = agentSummaries([asking, dotBlocked], now);
  expect(agentPillLabel(agentPillText(summaries, 2))).toBe(
    "2 agents, 1 waiting for you",
  );
  expect(agentPillTone(summaries)).toBe("needs");
  const mixed = agentSummaries([codex, asking, stale], now);
  expect(agentPillTone(mixed)).toBe("needs");
  expect(agentPillLabel(agentPillText(mixed))).toBe(
    "Codex working on Goforex chart, 3 agents, 1 waiting for you, 1 stalled",
  );
  // Connected agents with no items yet: neutral too.
  expect(agentPillTone(agentSummaries([], now, ["codex", "Docs"]))).toBe(
    undefined,
  );
});

it("draws the untoned pill on the page, keeping the amber for its needs tone", () => {
  const css = readFileSync(`${import.meta.dirname}/agents.css`, "utf8");
  expect(css).toMatch(/\.agent-pill \{[^}]*background: transparent;/);
  const amber = [...css.matchAll(/([^{}]+)\{[^}]*--attention-soft[^}]*\}/g)];
  expect(amber.length).toBeGreaterThan(0);
  for (const [, selector] of amber)
    expect(selector!.trim()).toMatch(/^\.agent-pill\[data-tone="needs"\]/);
});

it("shows an agent that went quiet on active work as stalled, not idle", () => {
  // The same rule raises "Nightly went quiet 3h ago: check on it" in Needs you.
  const [summary] = agentSummaries([stale, dotQueued], now);
  expect(summary).toMatchObject({
    name: "Nightly",
    state: "stalled",
    item: { id: "stale" },
  });
  expect(agentActivity(summary, now)).toBe("Stalled · last seen 3h ago");
  expect(wentQuiet(stale, now)).toBe(true);
  // A question waiting on the user is not the agent going quiet.
  expect(wentQuiet(item({ ...stale, handoff: 1 }), now)).toBe(false);
  // Fresh work, finished work and hidden work are not stalled.
  expect(wentQuiet(claude, now)).toBe(false);
  expect(wentQuiet(item({ ...stale, status: "done" }), now)).toBe(false);
  expect(wentQuiet(item({ ...stale, hidden: 1 }), now)).toBe(false);
  // An agent with only queued work stays idle.
  expect(agentSummaries([dotQueued], now)[0].state).toBe("idle");
});

it("dates a stalled agent by the work it went quiet on", () => {
  // A newer heartbeat on finished work doesn't make it "last seen just now".
  const finished = item({
    ...stale,
    id: "finished",
    status: "done",
    last_heartbeat_at: "2024-04-03T11:59:00Z",
  });
  const [summary] = agentSummaries([finished, stale], now);
  expect(summary.state).toBe("stalled");
  expect(agentActivity(summary, now)).toBe("Stalled · last seen 3h ago");
});

it("counts a connection's last use as a sighting, as the Agents panel does", () => {
  // Live 0.4.52: the menu read "Claude Code (heed): Idle · not seen yet"
  // while Manage agents said "Last seen 18 h ago" from the same sign-in.
  const [summary] = agentSummaries([], now, [
    { label: "Claude Code (heed)", last_used_at: "2024-04-02 18:00:00" },
  ]);
  expect(agentActivity(summary, now)).toBe("Idle · last seen 18h ago");
  // A newer heartbeat wins over an older sign-in, and the reverse.
  const [later] = agentSummaries([dotQueued], now, [
    { label: "openai dot", last_used_at: "2024-04-03 11:30:00" },
  ]);
  expect(later.seenAt).toBe(Date.parse("2024-04-03T11:30:00Z"));
  // Never used and never reported: not seen yet.
  const [never] = agentSummaries([], now, [
    { label: "CI bot", last_used_at: null },
  ]);
  expect(agentActivity(never, now)).toBe("Idle · not seen yet");
});

it("keeps a stalled agent stalled whatever its connection says", () => {
  const [summary] = agentSummaries([stale], now, [
    { label: "Nightly", last_used_at: "2024-04-03 11:59:00" },
  ]);
  expect(summary.state).toBe("stalled");
  expect(agentActivity(summary, now)).toBe("Stalled · last seen 3h ago");
});

it("names items by short title and project, Inbox without one", () => {
  const projects = new Map([["goforex", { name: "Goforex" }]]);
  const handoff = item({
    project_id: "goforex",
    title: "Hand off Goforex repo access and automated builds to clients",
    short_title: "Client repo & builds",
  });
  expect(agentItemLabel(handoff, projects)).toBe(
    "Client repo & builds (Goforex)",
  );
  expect(agentItemLabel({ ...handoff, short_title: null }, projects)).toBe(
    "Hand off Goforex repo access and automated builds to clients (Goforex)",
  );
  expect(agentItemLabel({ ...handoff, project_id: "inbox" }, projects)).toBe(
    "Client repo & builds",
  );
  const [working] = agentSummaries([{ ...codex, project_id: "goforex" }], now);
  expect(agentActivity(working, now, projects)).toBe(
    "Goforex chart (Goforex) · working now",
  );
});

it("gives the Agents panel the menu's state for every connection", () => {
  const rows = agentRows(
    [
      { id: "t1", label: "Nightly", scope: "report", last_used_at: null },
      {
        id: "t2",
        label: "CI bot",
        scope: "report",
        last_used_at: "2024-04-03 10:00:00",
      },
    ] as TokenMetadata[],
    [
      {
        id: "g1",
        label: "Codex",
        client_name: "Codex",
        scope: "steer",
        add_policy: null,
        last_used_at: null,
      },
    ],
    [stale, codex],
    now,
  );
  const summaries = agentSummaries([stale, codex], now, rows);
  expect(rows.map(({ label, summary }) => [label, summary])).toEqual(
    summaries.map((summary) => [summary.name, summary]),
  );
  expect(rows.map(({ summary }) => agentActivity(summary, now))).toEqual([
    "Goforex chart · working now",
    "Stalled · last seen 3h ago",
    "Idle · last seen 2h ago",
  ]);
});

it("names the client under an app only when it differs from the agent", () => {
  // Live 0.4.53: "Signed in · ChatGPT" under the agent ChatGPT.
  expect(
    agentMeta({ kind: "app", label: "ChatGPT", client_name: "ChatGPT" }),
  ).toBe("Signed in");
  expect(
    agentMeta({ kind: "app", label: "chatgpt", client_name: "ChatGPT " }),
  ).toBe("Signed in");
  expect(agentMeta({ kind: "app", label: "Docs" })).toBe("Signed in");
  expect(
    agentMeta({
      kind: "app",
      label: "Claude Code (heed)",
      client_name: "Claude Code",
    }),
  ).toBe("Signed in · Claude Code");
  expect(agentMeta({ kind: "token", label: "CI bot" })).toBe("Token");
});

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(source: string, selector: string) {
  const flat = source.replace(/\s+/g, " ");
  const at = flat.indexOf(`${selector} {`);
  expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return flat.slice(flat.indexOf("{", at) + 1, flat.indexOf("}", at));
}
const agentsCss = readFileSync(`${import.meta.dirname}/agents.css`, "utf8");
const tokensCss = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");

it("rings the agent pill for keyboard focus only, never after a click", () => {
  expect(rule(agentsCss, ".agent-pill:focus:not(:focus-visible)")).toMatch(
    /outline: none/,
  );
  expect(rule(agentsCss, ".agent-pill:focus-visible")).toMatch(
    /outline: 2px solid var\(--focus\)/,
  );
});

it("floats the agent menu over Needs you in both themes", () => {
  const popover = rule(agentsCss, ".agent-popover");
  expect(popover).toMatch(/border: 1px solid var\(--menu-border\)/);
  expect(popover).toMatch(/box-shadow: var\(--menu-shadow\)/);
  // Defined for dark and again for light, each deeper than a card's shadow.
  expect(tokensCss.match(/--menu-shadow:/g)).toHaveLength(2);
  expect(tokensCss.match(/--menu-border:/g)).toHaveLength(2);
});

it("keeps a setup command on one line, scrolling inside its box", () => {
  const pre = rule(agentsCss, ".agent-snippet pre");
  expect(pre).toMatch(/white-space: pre;/);
  expect(pre).toMatch(/overflow-x: auto/);
  expect(pre).not.toMatch(/overflow-wrap: anywhere/);
  // Copy sits in its own column, outside the box.
  expect(rule(agentsCss, ".agent-snippet")).toMatch(
    /grid-template-columns: minmax\(0, 1fr\) auto/,
  );
});

it("shows Disconnect as a quiet destructive button, never disabled-looking", () => {
  expect(rule(agentsCss, ".agent-row-actions .agent-disconnect")).toMatch(
    /color: var\(--text\)/,
  );
  expect(
    rule(
      agentsCss,
      ".agent-row-actions .agent-disconnect:hover, .agent-row-actions .agent-disconnect:focus-visible",
    ),
  ).toMatch(/color: var\(--danger\)/);
});

it("gives Or ask a hover state, as a row button", () => {
  expect(rule(agentsCss, ".agents-example:is(:hover, :focus-visible)")).toMatch(
    /background: var\(--hover-tint\)/,
  );
});

/** The 0.4.56 walkthrough: ChatGPT signed in and asking a live question, an
 * old claude-code item idle, and one connection. */
const asking = item({
  id: "handoff-goforex",
  title: "Hand off Goforex repo access and automated builds to clients",
  short_title: "Client repo & builds",
  project_id: "goforex",
  status: "active",
  handoff: 1,
  agent_name: "ChatGPT",
  last_heartbeat_at: "2024-04-03T11:58:00Z",
});
const oldClaude = item({
  id: "old-claude",
  title: "Old refactor",
  agent_name: "claude-code",
  updated_at: "2024-04-01T10:00:00Z",
});
const chatgptApp = {
  kind: "app" as const,
  id: "g1",
  label: "ChatGPT",
  client_name: "ChatGPT",
  scope: "steer" as const,
  last_used_at: "2024-04-03T11:58:00Z",
  created_at: "2024-04-01T00:00:00Z",
  add_policy: null,
};

it("says an agent waits for the user, not that it works, on its open question", () => {
  const [summary] = agentSummaries([asking], now);
  expect(summary.state).toBe("waiting");
  expect(
    agentActivity(summary, now, new Map([["goforex", { name: "Goforex" }]])),
  ).toBe("Client repo & builds (Goforex) · waiting for you");
  // The pill never calls it working either.
  expect(agentPillText([summary], 1)).toEqual({
    live: false,
    count: "1 agent",
    waiting: "1 waiting for you",
  });
  expect(agentState(asking, now)).toEqual({
    text: "ChatGPT · waiting for you",
    live: false,
  });
  // Working on something else still reads as working.
  expect(
    agentSummaries([asking, { ...codex, agent_name: "ChatGPT" }], now)[0].state,
  ).toBe("working");
});

it("names no owner on the user's own item that waits on them", () => {
  // `ask` on the user's own item flags a handoff; no agent touches it.
  const own = item({ agent_name: null, handoff: 1, status: "queued" });
  expect(agentState(own, now)).toBeNull();
  expect(assignedState(own, now)).toBeNull();
  // An agent's waiting sub-item still names its agent.
  expect(assignedState(asking, now)).toEqual({
    text: "assigned to ChatGPT · waiting for you",
    live: false,
  });
});

it("counts the same connected agents in the pill, the menu and the dialog", () => {
  const items = [asking, oldClaude];
  const connections = [chatgptApp];
  const menu = connectedAgents(items, now, connections);
  // The idle claude-code, named only on an old item with no connection of
  // its own, is no connected agent.
  expect(menu.map(({ name }) => name)).toEqual(["ChatGPT"]);
  const rows = agentRows([], [chatgptApp], items, now);
  expect(rows.map(({ label }) => label)).toEqual(["ChatGPT"]);
  // The server counts the same connections: one.
  expect(agentPillLabel(agentPillText(menu, connections.length))).toBe(
    "1 agent, 1 waiting for you",
  );
  // Without the connections, every agent named on an item still shows.
  expect(
    connectedAgents(items, now, undefined).map(({ name }) => name),
  ).toEqual(["ChatGPT", "claude-code"]);
});

it("lists an agent working under a name no connection carries in the dialog too", () => {
  const items = [codex, oldClaude];
  const rows = agentRows([], [chatgptApp], items, now);
  expect(rows.map(({ kind, label }) => [kind, label])).toEqual([
    ["agent", "Codex"],
    ["app", "ChatGPT"],
  ]);
  expect(agentMeta(rows[0])).toBe("Reports through another connection");
  expect(
    connectedAgents(items, now, [chatgptApp]).map(({ name }) => name),
  ).toEqual(["Codex", "ChatGPT"]);
});

it("counts an agent with no connection of its own the same in the pill, the menu and the dialog", () => {
  // One signed-in app (`agents_connected` 1) while Codex works under a name
  // no connection carries: the pill counts the menu's list, not the server's.
  const items = [codex, oldClaude];
  const menu = connectedAgents(items, now, [chatgptApp]);
  const rows = agentRows([], [chatgptApp], items, now);
  expect(menu).toHaveLength(2);
  expect(rows).toHaveLength(menu.length);
  expect(agentPillText(menu, menu.length).count).toBe(`${rows.length} agents`);
});
