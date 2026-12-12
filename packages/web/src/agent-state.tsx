import {
  HandoffOptionsSchema,
  hasOpenHandoff,
  isLive,
  workspaceInstant,
  type Item,
} from "@heedwork/core";

type AgentItem = Pick<
  Item,
  "agent_name" | "created_by" | "status" | "last_heartbeat_at"
> &
  Partial<Pick<Item, "handoff">>;

/**
 * Whether an agent's item waits on the user (an open question), so its agent
 * row says "waiting for you", not "working now", as its bubble shows "!".
 */
export function waitsOnUser(item: Pick<Item, "status"> & { handoff?: number }) {
  return hasOpenHandoff({ handoff: item.handoff ?? 0, status: item.status });
}

/** The agent on an item; the user's own items name no owner. */
export function itemOwner(item: Pick<Item, "agent_name" | "created_by">) {
  return item.agent_name || (item.created_by === "agent" ? "Agent" : null);
}

/** A short elapsed time: "just now", "5m", "2h", "3d". */
export function shortAgo(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

export interface AgentStateText {
  text: string;
  /** Only an active agent is teal. */
  live: boolean;
}

/**
 * "Codex · working now" while the agent is active, otherwise neutral:
 * "claude-code · last seen 2h ago". The user's own items say nothing.
 */
export function agentState(
  item: AgentItem,
  now: number,
): AgentStateText | null {
  const owner = itemOwner(item);
  // Items the user created name no owner, even while they wait on the user.
  if (owner && waitsOnUser(item))
    return { text: `${owner} · waiting for you`, live: false };
  if (isLive(item, now))
    return { text: `${owner ?? "Agent"} · working now`, live: true };
  if (!owner) return null;
  const seen = workspaceInstant(item.last_heartbeat_at);
  if (!Number.isFinite(seen) || seen > now) return { text: owner, live: false };
  const ago = shortAgo(seen, now);
  return {
    text: `${owner} · last seen ${ago === "just now" ? ago : `${ago} ago`}`,
    live: false,
  };
}

/** A sub-item's agent: "assigned to claude-code · idle 2h". */
export function assignedState(
  item: AgentItem,
  now: number,
): AgentStateText | null {
  const owner = itemOwner(item);
  if (owner && waitsOnUser(item))
    return {
      text: `assigned to ${owner} · waiting for you`,
      live: false,
    };
  if (isLive(item, now))
    return {
      text: `assigned to ${owner ?? "an agent"} · working now`,
      live: true,
    };
  if (!owner) return null;
  const seen = workspaceInstant(item.last_heartbeat_at);
  return {
    text:
      Number.isFinite(seen) && seen <= now && shortAgo(seen, now) !== "just now"
        ? `assigned to ${owner} · idle ${shortAgo(seen, now)}`
        : `assigned to ${owner}`,
    live: false,
  };
}

export function AgentState({ state }: { state: AgentStateText }) {
  return (
    <span className="agent-state" data-live={state.live || undefined}>
      {state.live && <span className="live-pulse" aria-hidden="true" />}
      {state.text}
    </span>
  );
}

/** Who asked a handoff's question. */
export function asker(item: Pick<Item, "agent_name" | "created_by">) {
  return item.agent_name ?? (item.created_by === "human" ? "You" : "Agent");
}

/** "Codex asks", or "You ask" on the person's own item. */
export function asks(item: Pick<Item, "agent_name" | "created_by">) {
  const who = asker(item);
  return `${who} ${who === "You" ? "ask" : "asks"}`;
}

/** The handoff's own suggested replies, generated per question. */
export function handoffOptions(item: Pick<Item, "handoff_options">) {
  try {
    return (
      HandoffOptionsSchema.safeParse(JSON.parse(item.handoff_options ?? "[]"))
        .data ?? []
    );
  } catch {
    return [];
  }
}
