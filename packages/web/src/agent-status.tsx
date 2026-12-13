import { useId, useRef, useState } from "react";
import {
  INBOX_PROJECT_ID,
  isLive,
  isStale,
  workspaceInstant,
  type ConnectedApp,
  type Item,
  type TokenMetadata,
} from "@heedwork/core";
import { useResource } from "./api";
import { shortAgo, waitsOnUser } from "./agent-state";
import { useDismiss } from "./popover";

/** What one agent is doing, derived from the items it reports on. */
export interface AgentSummary {
  name: string;
  /**
   * "waiting": its question waits on the user (the bubble's "!"), and it is
   * working on nothing else.
   */
  state: "working" | "waiting" | "stalled" | "blocked" | "idle";
  /**
   * The item it is working on, asked about, went quiet on, waits on, or
   * touched last.
   */
  item?: Item;
  /** Whether a token or signed-in app carries its name (see `connectedAgents`). */
  connected: boolean;
  /**
   * When it was last active: the working item's heartbeat while it works,
   * the heartbeat on the item it went quiet on while stalled, otherwise its
   * latest heartbeat or its connection's last use, whichever is newer, or
   * -Infinity when it has neither.
   */
  seenAt: number;
}

/**
 * A connected token or signed-in app, by label. Its last use counts as the
 * agent being seen, so the header menu and the Agents panel agree.
 */
export interface AgentConnection {
  label: string;
  last_used_at: string | null;
}

function instant(value: string | null | undefined) {
  const at = workspaceInstant(value ?? null);
  return Number.isFinite(at) ? at : -Infinity;
}

function heartbeat(item: Item) {
  return instant(item.last_heartbeat_at);
}

function touched(item: Item) {
  return Math.max(heartbeat(item), instant(item.updated_at));
}

/**
 * How an agent row names an item: its short title, as the radar and the
 * lists do, with its project in brackets ("Client repo & builds (Goforex)").
 * Inbox items name no project.
 */
export function agentItemLabel(
  item: Pick<Item, "title" | "short_title" | "project_id">,
  projects?: ReadonlyMap<string, { name: string }>,
) {
  const title = item.short_title?.trim() || item.title;
  const project =
    item.project_id === INBOX_PROJECT_ID
      ? undefined
      : projects?.get(item.project_id)?.name;
  return project ? `${title} (${project})` : title;
}

const isOpen = ({ status }: Item) =>
  status !== "done" && status !== "cancelled";

/**
 * Whether the agent went quiet on this active item: the rule that raises its
 * "<agent> went quiet 14h ago: check on it" row in Needs you (`needsMe`
 * by `isStale`, without a handoff: `needsReason`'s stale case).
 */
export function wentQuiet(item: Item, now: number) {
  return !item.hidden && item.handoff !== 1 && isStale(item, now);
}

/**
 * One row per agent: those named on items, plus any connected agents that
 * have no items yet. Working agents come first, most recently active first.
 * The header's agent menu and the Agents panel both read their state and
 * "last seen" from here, so the two never disagree.
 */
export function agentSummaries(
  items: Iterable<Item>,
  now: number,
  connected: readonly (string | AgentConnection)[] = [],
): AgentSummary[] {
  const byName = new Map<
    string,
    { name: string; items: Item[]; usedAt: number; connected: boolean }
  >();
  for (const connection of connected) {
    const { label: name, last_used_at } =
      typeof connection === "string"
        ? { label: connection, last_used_at: null }
        : connection;
    const key = name.toLowerCase();
    const entry = byName.get(key) ?? {
      name,
      items: [],
      usedAt: -Infinity,
      connected: true,
    };
    entry.usedAt = Math.max(entry.usedAt, instant(last_used_at));
    byName.set(key, entry);
  }
  for (const item of items) {
    if (!item.agent_name || item.hidden) continue;
    const key = item.agent_name.toLowerCase();
    const entry = byName.get(key) ?? {
      name: item.agent_name,
      items: [],
      usedAt: -Infinity,
      connected: false,
    };
    entry.items.push(item);
    byName.set(key, entry);
  }
  const summaries = [...byName.values()].map(
    ({ name, items, usedAt, connected }): AgentSummary => {
      // An item whose question waits on the user is not being worked on, even
      // with a fresh heartbeat: its bubble shows "!", not the working marker.
      const working = items
        .filter((item) => isLive(item, now) && !waitsOnUser(item))
        .sort((a, b) => heartbeat(b) - heartbeat(a))[0];
      // A working agent ranks by the work it is doing, not by a newer
      // heartbeat on an item it has finished.
      if (working)
        return {
          name,
          state: "working" as const,
          item: working,
          seenAt: heartbeat(working),
          connected,
        };
      // A connection's last use is a sighting too: an agent that signed in
      // 18 h ago and has reported nothing since was seen 18 h ago.
      const seenAt = Math.max(usedAt, ...items.map(heartbeat));
      const open = items.filter(isOpen).sort((a, b) => touched(b) - touched(a));
      const asking = open.find(waitsOnUser);
      if (asking)
        return {
          name,
          state: "waiting" as const,
          item: asking,
          seenAt,
          connected,
        };
      // Gone quiet on active work: amber, like its row in Needs you.
      const quiet = open.find((item) => wentQuiet(item, now));
      // "Last seen" is when it last reported on that work, as its Needs you
      // row says, not a newer heartbeat on some other item.
      if (quiet)
        return {
          name,
          state: "stalled" as const,
          item: quiet,
          seenAt: heartbeat(quiet),
          connected,
        };
      // A blocked item is what an idle agent waits on, so it comes first.
      const blocked = open.find(({ status }) => status === "blocked");
      return blocked
        ? { name, state: "blocked" as const, item: blocked, seenAt, connected }
        : { name, state: "idle" as const, item: open[0], seenAt, connected };
    },
  );
  const rank = { working: 0, waiting: 1, stalled: 2, blocked: 3, idle: 4 };
  return summaries.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      b.seenAt - a.seenAt ||
      a.name.localeCompare(b.name),
  );
}

/**
 * The workspace's connected agents: the one list the header's agent menu and
 * the Agents dialog show, and the header pill counts (the server's
 * `agents_connected` counts the same connections). Every used token and signed-in
 * app, plus any agent named on an item that is working, waiting for the user
 * or went quiet right now, which reports through one of them. An agent named
 * only on older items, idle, with no connection of its own, is left out
 * everywhere. Without the connections (a host that hides them), every agent
 * named on an item counts.
 */
export function connectedAgents(
  items: Iterable<Item>,
  now: number,
  connections: readonly (string | AgentConnection)[] | undefined,
): AgentSummary[] {
  const summaries = agentSummaries(items, now, connections ?? []);
  if (!connections) return summaries;
  return summaries.filter(
    ({ connected, state }) =>
      connected ||
      state === "working" ||
      state === "waiting" ||
      state === "stalled",
  );
}

const plural = (count: number) =>
  `${count} ${count === 1 ? "agent" : "agents"}`;

/** Count work and calls for attention from the same states as the menu. */
export function agentPillText(
  summaries: readonly AgentSummary[],
  connectedCount?: number,
): {
  live: boolean;
  lead?: string;
  what?: string;
  more?: string;
  count: string;
  stalled?: string;
  waiting?: string;
} {
  const working = summaries.filter(({ state }) => state === "working");
  const asking = summaries.filter(({ state }) => state === "waiting").length;
  const quiet = summaries.filter(({ state }) => state === "stalled").length;
  const count = Math.max(
    connectedCount ?? summaries.length,
    working.length + quiet + asking,
  );
  const attention = {
    ...(asking && { waiting: `${asking} waiting for you` }),
    ...(quiet && { stalled: `${quiet} stalled` }),
  };
  const [first] = working;
  if (!first)
    return asking || quiet
      ? { live: false, count: plural(count), ...attention }
      : { live: false, count: `${plural(count)} · idle` };
  return {
    live: true,
    lead: first.name,
    what: `working on ${first.item!.short_title || first.item!.title}`,
    more: working.length > 1 ? `+${working.length - 1}` : undefined,
    count: plural(count),
    ...attention,
  };
}

/**
 * The pill's accessible name: its parts joined by commas, so neither the
 * visible "·" nor a stray separator reaches a screen reader ("2 agents, 1
 * stalled"; "Codex working on Menu +1, 3 agents").
 */
export function agentPillLabel(pill: ReturnType<typeof agentPillText>) {
  const lead = pill.lead
    ? [pill.lead, pill.what, pill.more].filter(Boolean).join(" ")
    : undefined;
  return [lead, pill.count, pill.waiting, pill.stalled]
    .filter(Boolean)
    .join(", ");
}

export function agentPillTone(
  summaries: readonly AgentSummary[],
): "working" | "needs" | undefined {
  if (summaries.some(({ state }) => state === "stalled" || state === "waiting"))
    return "needs";
  return summaries.some(({ state }) => state === "working")
    ? "working"
    : undefined;
}

/**
 * What an agent is doing, the second line of its row in both the header's
 * agent menu and the Agents panel.
 */
export function agentActivity(
  summary: AgentSummary,
  now: number,
  projects?: ReadonlyMap<string, { name: string }>,
) {
  const { state, item, seenAt } = summary;
  if (state === "working")
    return `${agentItemLabel(item!, projects)} · working now`;
  if (state === "waiting")
    return `${agentItemLabel(item!, projects)} · waiting for you`;
  if (state === "blocked")
    return `Idle · waiting on ${agentItemLabel(item!, projects)} (blocked)`;
  const label = state === "stalled" ? "Stalled" : "Idle";
  if (!Number.isFinite(seenAt)) return `${label} · not seen yet`;
  const ago = shortAgo(seenAt, now);
  return `${label} · last seen ${ago === "just now" ? ago : `${ago} ago`}`;
}

/** Connected tokens and apps, fetched only while `enabled`. */
export function useConnections(
  enabled: boolean,
  revision: unknown,
): AgentConnection[] | undefined {
  const tokens = useResource<TokenMetadata[]>(
    enabled ? "/api/tokens" : null,
    revision,
  );
  const apps = useResource<ConnectedApp[]>(
    enabled ? "/api/connected-apps" : null,
    revision,
  );
  // Unknown until both have loaded (or when the host hides them).
  if (!apps.data || !tokens.data) return undefined;
  return [
    ...apps.data,
    ...tokens.data.filter((token) => token.last_used_at != null),
  ];
}

export function AgentStatus({
  compact = false,
  items,
  projects,
  now,
  live,
  connectedCount,
  showConnections,
  select,
  manage,
}: {
  compact?: boolean;
  items: ReadonlyMap<string, Item>;
  projects?: ReadonlyMap<string, { name: string }>;
  now: number;
  live: boolean;
  /** Connected agents, when the workspace reports them. */
  connectedCount?: number;
  /** False when the host hides tokens and connected apps. */
  showConnections: boolean;
  select: (id: string) => void;
  /** Opens the Agents panel to connect or manage agents. */
  manage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  // Only an agent working, waiting or stalled right now can join the menu
  // under a name no connection carries; with none, the menu's list is exactly
  // the connections and `agents_connected` already counts it. So the
  // connections load while the menu is open or while such an agent exists.
  const active = agentSummaries(items.values(), now).some(
    ({ state }) =>
      state === "working" || state === "waiting" || state === "stalled",
  );
  const connected = useConnections(
    showConnections && (open || active),
    connectedCount,
  );
  const summaries = connectedAgents(items.values(), now, connected);
  // Once the connections are known, N is the menu's own list, so an agent
  // reporting under a name no connection carries counts in the pill too.
  // Until then (or when the host hides them), the server's count.
  const pill = agentPillText(
    summaries,
    connected ? summaries.length : connectedCount,
  );
  const tone = agentPillTone(summaries);

  useDismiss({
    open,
    root: wrap,
    trigger: button,
    close: () => setOpen(false),
  });

  if (connectedCount === 0 && !pill.live && !pill.waiting)
    return (
      <button
        className="agent-pill"
        type="button"
        aria-haspopup="dialog"
        onClick={manage}
      >
        <span className="agent-pill-dot" aria-hidden="true" />
        Connect an agent
      </button>
    );

  return (
    <div className="agent-status-menu" ref={wrap}>
      <button
        ref={button}
        className="agent-pill"
        type="button"
        aria-label={agentPillLabel(pill)}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        data-live={(live && pill.live) || undefined}
        data-tone={tone}
        onClick={() => setOpen(!open)}
      >
        <span
          className="agent-pill-dot"
          data-live={(pill.live && !pill.waiting) || undefined}
          data-waiting={pill.waiting ? true : undefined}
          data-stalled={(!pill.live && Boolean(pill.stalled)) || undefined}
          aria-hidden="true"
        />
        {compact ? (
          <span className="agent-pill-text">
            {pill.waiting?.replace(/ for you$/, "") ??
              pill.stalled ??
              pill.count}
          </span>
        ) : (
          <span className="agent-pill-text">
            {pill.lead && !pill.waiting && (
              <>
                <b className="agent-pill-lead">{pill.lead}</b>{" "}
                <span className="agent-pill-what">{pill.what}</span>
                {pill.more && (
                  <span className="agent-pill-more"> {pill.more}</span>
                )}
                <span className="agent-pill-sep" aria-hidden="true">
                  {" · "}
                </span>
              </>
            )}
            {pill.count}
            {pill.waiting && (
              <>
                {", "}
                <span className="agent-pill-waiting">{pill.waiting}</span>
              </>
            )}
            {pill.waiting && pill.lead && (
              <span className="agent-pill-what">
                {" "}
                · {pill.lead} {pill.what} {pill.more}
              </span>
            )}
            {pill.stalled && (
              <>
                {", "}
                <span className="agent-pill-stalled">{pill.stalled}</span>
              </>
            )}
          </span>
        )}
        <span className="agent-pill-caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {open && (
        <div
          id={popoverId}
          className="agent-popover"
          role="dialog"
          aria-label="Agent status"
        >
          {summaries.length ? (
            <ul className="agent-popover-list">
              {summaries.map((summary) => {
                const content = (
                  <>
                    <span
                      className="agent-popover-dot"
                      data-state={summary.state}
                      aria-hidden="true"
                    />
                    <span className="agent-popover-text">
                      <span className="agent-popover-name">{summary.name}</span>
                      <span className="agent-popover-what">
                        {agentActivity(summary, now, projects)}
                      </span>
                    </span>
                  </>
                );
                return (
                  <li key={summary.name.toLowerCase()}>
                    {summary.item ? (
                      <button
                        type="button"
                        className="agent-popover-row"
                        data-state={summary.state}
                        onClick={() => {
                          setOpen(false);
                          select(summary.item!.id);
                        }}
                      >
                        {content}
                      </button>
                    ) : (
                      <div
                        className="agent-popover-row"
                        data-state={summary.state}
                      >
                        {content}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="agent-popover-empty">No agent has reported yet.</p>
          )}
          <button
            type="button"
            className="agent-popover-manage"
            onClick={() => {
              setOpen(false);
              manage();
            }}
          >
            <span>Manage agents</span>
            <span className="agent-popover-arrow" aria-hidden="true">
              →
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
