import { useEffect, useId, useRef, useState } from "react";
import {
  isLive,
  isStale,
  workspaceInstant,
  type ConnectedApp,
  type Item,
  type TokenMetadata,
} from "@heedwork/core";
import { useResource } from "./api";
import { shortAgo } from "./agent-state";

/** What one agent is doing, derived from the items it reports on. */
export interface AgentSummary {
  name: string;
  state: "working" | "stalled" | "blocked" | "idle";
  /**
   * The item it is working on, went quiet on, waits on, or touched last.
   */
  item?: Item;
  /**
   * When it was last active: the working item's heartbeat while it works,
   * otherwise its latest heartbeat, or -Infinity when it has none.
   */
  seenAt: number;
}

function heartbeat(item: Item) {
  const at = workspaceInstant(item.last_heartbeat_at);
  return Number.isFinite(at) ? at : -Infinity;
}

function touched(item: Item) {
  const at = workspaceInstant(item.updated_at);
  return Math.max(heartbeat(item), Number.isFinite(at) ? at : -Infinity);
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
 */
export function agentSummaries(
  items: Iterable<Item>,
  now: number,
  connected: readonly string[] = [],
): AgentSummary[] {
  const byName = new Map<string, { name: string; items: Item[] }>();
  for (const name of connected) {
    const key = name.toLowerCase();
    if (!byName.has(key)) byName.set(key, { name, items: [] });
  }
  for (const item of items) {
    if (!item.agent_name || item.hidden) continue;
    const key = item.agent_name.toLowerCase();
    const entry = byName.get(key) ?? { name: item.agent_name, items: [] };
    entry.items.push(item);
    byName.set(key, entry);
  }
  const summaries = [...byName.values()].map(({ name, items }) => {
    const working = items
      .filter((item) => isLive(item, now))
      .sort((a, b) => heartbeat(b) - heartbeat(a))[0];
    // A working agent ranks by the work it is doing, not by a newer
    // heartbeat on an item it has finished.
    if (working)
      return {
        name,
        state: "working" as const,
        item: working,
        seenAt: heartbeat(working),
      };
    const seenAt = Math.max(-Infinity, ...items.map(heartbeat));
    const open = items.filter(isOpen).sort((a, b) => touched(b) - touched(a));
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
      };
    // A blocked item is what an idle agent waits on, so it comes first.
    const blocked = open.find(({ status }) => status === "blocked");
    return blocked
      ? { name, state: "blocked" as const, item: blocked, seenAt }
      : { name, state: "idle" as const, item: open[0], seenAt };
  });
  const rank = { working: 0, stalled: 1, blocked: 2, idle: 3 };
  return summaries.sort(
    (a, b) =>
      rank[a.state] - rank[b.state] ||
      b.seenAt - a.seenAt ||
      a.name.localeCompare(b.name),
  );
}

const plural = (count: number) =>
  `${count} ${count === 1 ? "agent" : "agents"}`;

/**
 * The pill's text: "Codex working on Menu +1 · 3 agents" while any agent
 * works, otherwise "3 agents · idle". While any agent is stalled (see
 * `agentSummaries`), "idle" gives way to "1 stalled", in the menu's amber,
 * and a working pill ends with it: the pill never reads idle while the menu
 * shows an agent as Stalled. The count is the connected agents when the
 * workspace knows it.
 */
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
} {
  const working = summaries.filter(({ state }) => state === "working");
  const quiet = summaries.filter(({ state }) => state === "stalled").length;
  const count = Math.max(
    connectedCount ?? summaries.length,
    working.length + quiet,
  );
  const stalled = quiet ? `${quiet} stalled` : undefined;
  const [first] = working;
  if (!first)
    return stalled
      ? { live: false, count: plural(count), stalled }
      : { live: false, count: `${plural(count)} · idle` };
  return {
    live: true,
    lead: first.name,
    what: `working on ${first.item!.short_title || first.item!.title}`,
    more: working.length > 1 ? `+${working.length - 1}` : undefined,
    count: plural(count),
    ...(stalled && { stalled }),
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
  return [lead, pill.count, pill.stalled].filter(Boolean).join(", ");
}

/**
 * How loud the header's agents trigger is: amber ("needs") only while the pill
 * itself says an agent stalled, teal ("working") while an agent works,
 * otherwise undefined: a flat, neutral trigger. While the pill reads
 * "N agents · idle" it is never amber, even when an agent's handoff waits:
 * that question has its own amber row in Needs you and badge on the radar.
 */
export function agentPillTone(
  summaries: readonly AgentSummary[],
): "working" | "needs" | undefined {
  if (summaries.some(({ state }) => state === "stalled")) return "needs";
  return summaries.some(({ state }) => state === "working")
    ? "working"
    : undefined;
}

/** A popover row's second line. */
export function agentActivity(summary: AgentSummary, now: number) {
  const { state, item, seenAt } = summary;
  if (state === "working") return `${item!.title} · working now`;
  if (state === "blocked") return `Idle · waiting on ${item!.title} (blocked)`;
  const label = state === "stalled" ? "Stalled" : "Idle";
  if (!Number.isFinite(seenAt)) return `${label} · not seen yet`;
  const ago = shortAgo(seenAt, now);
  return `${label} · last seen ${ago === "just now" ? ago : `${ago} ago`}`;
}

/** Connected tokens and apps, fetched only while the popover is open. */
function useConnectedNames(enabled: boolean, revision: unknown) {
  const tokens = useResource<TokenMetadata[]>(
    enabled ? "/api/tokens" : null,
    revision,
  );
  const apps = useResource<ConnectedApp[]>(
    enabled ? "/api/connected-apps" : null,
    revision,
  );
  return [
    ...(apps.data ?? []).map(({ label }) => label),
    ...(tokens.data ?? []).map(({ label }) => label),
  ];
}

export function AgentStatus({
  items,
  now,
  live,
  connectedCount,
  showConnections,
  select,
  manage,
}: {
  items: ReadonlyMap<string, Item>;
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
  const connected = useConnectedNames(open && showConnections, connectedCount);
  const summaries = agentSummaries(items.values(), now, connected);
  const pill = agentPillText(summaries, connectedCount);
  const tone = agentPillTone(summaries);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.stopPropagation();
      setOpen(false);
      button.current?.focus({ preventScroll: true });
    }
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !wrap.current?.contains(event.target))
        setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  if (connectedCount === 0 && !pill.live)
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
          data-live={pill.live || undefined}
          data-stalled={(!pill.live && Boolean(pill.stalled)) || undefined}
          aria-hidden="true"
        />
        <span className="agent-pill-text">
          {pill.lead && (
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
          {pill.stalled && (
            <>
              {", "}
              <span className="agent-pill-stalled">{pill.stalled}</span>
            </>
          )}
        </span>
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
                        {agentActivity(summary, now)}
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
