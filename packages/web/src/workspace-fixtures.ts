import type { CanvasItem, SocketMessage } from "@heedwork/core";
import type { Project } from "@heedwork/core";

export const now = Date.parse("2024-04-03T12:00:00Z");
export const settings = {
  timezone: "UTC",
  schema_version: 3,
  guidance: "",
  guidance_updated_at: null,
};
export const project: Project = {
  id: "inbox",
  name: "Inbox",
  color: null,
  sort: 0,
  hidden: 0,
};
export const goal: CanvasItem = {
  id: "goal",
  progress: { done: 0, total: 2 },
  project_id: "inbox",
  parent_id: null,
  external_key: null,
  title: "Payment reliability",
  tags: "[]",
  acceptance: "[]",
  depth: 1,
  priority: 5,
  scheduled_on: "2024-04-03",
  sort_key: null,
  layout_pos: "{}",
  locked_fields: "[]",
  time_type: "flexible",
  time_at: null,
  status: "queued",
  handoff: 0,
  handoff_note: null,
  handoff_options: "[]",
  handoff_answer: null,
  handoff_answered_at: null,
  reopen_count: 0,
  reopen_reason: null,
  agent_name: null,
  created_by: "human",
  ref_url: null,
  note: null,
  hidden: 0,
  last_heartbeat_at: null,
  completed_at: null,
  completed_band: null,
  kept_on: null,
  blocked_by_reason_id: null,
  created_at: "2024-04-03T00:00:00Z",
  updated_at: "2024-04-03T00:00:00Z",
};
export const child: CanvasItem = {
  ...goal,
  id: "child",
  parent_id: goal.id,
  depth: 2,
  title: "Review retry policy",
  scheduled_on: null,
  handoff: 1,
};
export const tomorrow: CanvasItem = {
  ...child,
  id: "tomorrow",
  title: "Run failover drill",
  scheduled_on: "2024-04-04",
  handoff: 0,
};

export const snapshot = {
  type: "SNAPSHOT",
  seq: 1,
  settings,
  timezoneConfigured: true,
  projects: [project],
  items: [goal, child, tomorrow],
  dependencies: [],
} satisfies SocketMessage;

/**
 * The live 0.4.40 workspace's shape: seven projects plus Inbox, their stored
 * colours colliding (two "rose", two "blue" and two Auto); seven Today items at the default priority, five rolled over,
 * one with a single done child; nine backlog items at mixed priorities, one
 * hidden; This week and Later empty.
 */
export const liveProjects: Project[] = [
  project,
  ["goforex", "Goforex", "rose"],
  ["mcptest", "mcptest", "blue"],
  ["heed", "Heed", "blue"],
  ["propr", "ProPR", null],
  ["solv", "solv.chat", "rose"],
  ["digvin", "dig.vin", null],
  ["trading", "Trading Game", "violet"],
].map((entry, index) =>
  Array.isArray(entry)
    ? {
        id: entry[0]!,
        name: entry[1]!,
        color: entry[2],
        sort: index,
        hidden: 0,
        ...(entry[0] === "propr" && {
          logo: "data:image/png;base64,AA==",
        }),
      }
    : entry,
) as Project[];

const liveToday: [string, string, string][] = [
  ["russian", "Russian proofreading", "goforex"],
  ["solv-admin", "polish solv.chat admin panel UI", "solv"],
  ["analytics", "add google analytics", "digvin"],
  ["twitter", "Twitter publish release notes", "propr"],
  ["katja", "Set up hosted propr for Katja", "propr"],
  ["zupaflow", "trading game + zupaflow integration", "trading"],
  ["ios", "Test iOS app", "trading"],
];

export const liveItems: CanvasItem[] = [
  ...liveToday.map(([id, title, project_id], index) => ({
    ...goal,
    id,
    title,
    project_id,
    priority: 5,
    progress: {
      done: id === "zupaflow" ? 1 : 0,
      total: id === "zupaflow" ? 1 : 0,
    },
    // Five carried over from earlier days.
    scheduled_on: index < 5 ? "2024-03-27" : "2024-04-03",
  })),
  {
    ...goal,
    id: "zupaflow-child",
    title: "Agree the API",
    project_id: "trading",
    parent_id: "zupaflow",
    depth: 2,
    status: "done" as const,
    completed_at: "2024-04-01T09:00:00Z",
    progress: { done: 0, total: 0 },
  },
  ...[5, 7, 3, 5, 8, 5, 2, 5, 6].map((priority, index) => ({
    ...goal,
    id: `live-backlog-${index}`,
    title: `Backlog idea ${index + 1}`,
    project_id: liveProjects[1 + (index % 7)]!.id,
    priority,
    scheduled_on: null,
    progress: { done: 0, total: 0 },
    hidden: index === 8 ? (1 as const) : (0 as const),
  })),
];

export const liveSnapshot = {
  ...snapshot,
  projects: liveProjects,
  items: liveItems,
} satisfies SocketMessage;

/** The note on both 0.4.41 "Hand off" items, four lines long. */
export const handOffNote = [
  "Give the client admin access to the GitHub repository.",
  "Move the CI secrets to their organisation.",
  "Point the automated builds at their store accounts.",
  "Walk them through cutting a release.",
].join("\n");

const handOff = (id: string, project_id: string, name: string) => ({
  ...goal,
  id,
  title: `Hand off ${name} repo access and automated builds to clients`,
  short_title: "Client repo & builds",
  project_id,
  priority: 5,
  scheduled_on: "2024-04-03",
  progress: { done: 0, total: 0 },
  handoff: 1 as const,
  handoff_note: "Can you confirm the client accounts to hand off to?",
  agent_name: "ChatGPT",
  created_by: "agent" as const,
  note: handOffNote,
  acceptance: JSON.stringify([
    "The client can push to the repository",
    "Builds run on the client's accounts",
    "The client cut a release on their own",
  ]),
});

/**
 * The live 0.4.41 workspace: the 0.4.40 one plus two "Hand off" items in
 * Today, short-titled "Client repo & builds" and flagged needs-you by
 * ChatGPT, one in Trading Game and one in Goforex. Today has nine items.
 */
export const live041Items: CanvasItem[] = [
  ...liveItems,
  handOff("handoff-trading", "trading", "Trading Game"),
  handOff("handoff-goforex", "goforex", "Goforex"),
];

export const live041Snapshot = {
  ...snapshot,
  projects: liveProjects,
  items: live041Items,
} satisfies SocketMessage;

/**
 * The live 0.4.43 workspace: the 0.4.41 one with "Set up hosted propr for
 * Katja" fixed at 14:00. Today's nine items are all at the default priority.
 */
export const live043Snapshot = {
  ...live041Snapshot,
  items: live041Items.map((item) =>
    item.id === "katja"
      ? {
          ...item,
          time_type: "fixed" as const,
          time_at: "2024-04-03T14:00:00Z",
        }
      : item,
  ),
} satisfies SocketMessage;

/** The live 0.4.44 slice order, clockwise from twelve o'clock. */
const live044Order = [
  "digvin",
  "trading",
  "goforex",
  "mcptest",
  "heed",
  "propr",
  "solv",
];

/**
 * The live 0.4.44 workspace: the 0.4.43 one with "Set up hosted propr for
 * Katja" raised to priority 10 and both mcptest backlog items shown, so the
 * narrow mcptest slice holds two dots, and the slices in the live order from
 * twelve o'clock: dig.vin, Trading Game, Goforex, mcptest, Heed, ProPR and
 * solv.chat. Today's other eight items stay at the default priority.
 */
export const live044Snapshot = {
  ...live043Snapshot,
  projects: [
    project,
    ...live044Order.map((id, index) => ({
      ...liveProjects.find((entry) => entry.id === id)!,
      sort: 1 + index,
    })),
  ],
  items: live043Snapshot.items.map((item) =>
    item.id === "katja"
      ? { ...item, priority: 10 }
      : item.id === "live-backlog-8"
        ? { ...item, hidden: 0 as const }
        : item,
  ),
} satisfies SocketMessage;
