import {
  agentsLive,
  bandName,
  bandsFor,
  daySentence,
  holdsUpCounts,
  isBlocked,
  isGhost,
  isLive,
  isRolledOver,
  isStale,
  isWaiting,
  needsMe,
  openPrerequisites,
  orderConflicts,
  readiness,
  type Band,
  type Ring,
  STREAM_BANDS,
  streamOrder,
  streamRows,
  type StreamRow,
  workspaceCalendar,
  workspaceInstant,
} from "@heedwork/core";
import type { CanvasItem, Project, ProjectColor } from "@heedwork/core";
import type { Dependency } from "@heedwork/core";
import {
  dependentIds,
  INBOX_PROJECT_ID,
  isOrderConflict,
  prerequisiteIds,
  projectColor,
} from "@heedwork/core";
import type { WorkspaceData } from "./workspace-state";
import { asker, itemOwner, shortAgo } from "./agent-state";
import { projectColorsOf } from "./ProjectBadge";

/**
 * The title a list row shows: the short title when the item has one, as the
 * radar's label does. The full title names the row and shows on hover.
 */
export function listTitle(item: Pick<CanvasItem, "title" | "short_title">) {
  return item.short_title?.trim() || item.title;
}

export const ringLabels: Record<Ring, string> = {
  handoff: "Needs input",
  stale: "Stale",
  reopened: "Reopened",
  blocked: "Blocked",
  live: "Live",
};

export function itemRing(item: CanvasItem, now: number): Ring | null {
  if (item.status === "done") return null;
  if (item.handoff) return "handoff";
  if (isStale(item, now)) return "stale";
  if (item.reopen_count) return "reopened";
  if (isBlocked(item)) return "blocked";
  if (isLive(item, now)) return "live";
  return null;
}

/**
 * The right column's lists: Needs you, Up next today (the rest of Today, in
 * Stream order), This week (with Tomorrow) and Done today.
 */
export type AttentionGroup = "needs" | "today" | "week" | "done";
export type AttentionGroups = Record<AttentionGroup, StreamRow<CanvasItem>[]>;

/** Every item in a list, nested rows included, in display order. */
export function flattenRows<T>(rows: readonly StreamRow<T>[]): T[] {
  const all: T[] = [];
  const collect = (rows: readonly StreamRow<T>[]) => {
    for (const { item, children } of rows) {
      all.push(item);
      collect(children);
    }
  };
  collect(rows);
  return all;
}

/**
 * How many items a list shows, nested rows included: the one count behind the
 * header line, the section headings and the compact Needs you bar.
 */
export function rowCount(rows: readonly StreamRow<unknown>[]): number {
  let count = 0;
  for (const { children } of rows) count += 1 + rowCount(children);
  return count;
}

/** The header's count line. Every number comes from the lists' selectors. */
export interface AttentionCounts {
  /** Needs you plus Up next today: what is left today. */
  today: number;
  needs: number;
  upNext: number;
  /** Rows in Done today. */
  done: number;
  /**
   * What the person hid: hidden projects plus hidden open top-level items.
   * Done items and projects with nothing drawn are not hidden.
   */
  hidden: number;
  /** Rows in Needs you and Up next today that are rolled over. */
  rolledOver: number;
}

/**
 * "8 left today (2 need you)", "1 done", "1 hidden", "6 rolled over", each
 * number once. "Left today" counts every open Today row, those that need the
 * person included, so the needs count reads as part of it in brackets, never
 * as a separate sum. Zero counts are left out.
 */
export function countParts(counts: AttentionCounts) {
  const { today, needs, done, hidden, rolledOver } = counts;
  const asking =
    needs > 0 ? ` (${needs} ${needs === 1 ? "needs" : "need"} you)` : "";
  return {
    today: today > 0 ? `${today} left today${asking}` : null,
    done: done > 0 ? `${done} done` : null,
    hidden: hidden > 0 ? `${hidden} hidden` : null,
    rolledOver: rolledOver > 0 ? `${rolledOver} rolled over` : null,
  };
}

/** Projects and top-level open items the person has hidden. */
export function hiddenEntries(data: Pick<WorkspaceData, "items" | "projects">) {
  return {
    projects: [...data.projects.values()]
      .filter(({ hidden }) => hidden === 1)
      .sort((a, b) => a.name.localeCompare(b.name)),
    items: [...data.items.values()]
      .filter(
        (item) =>
          item.hidden === 1 &&
          item.parent_id === null &&
          item.status !== "done" &&
          item.status !== "cancelled",
      )
      .sort((a, b) => a.title.localeCompare(b.title)),
  };
}

/**
 * Why an item needs the user when it carries no question text: a stale agent
 * ("Codex went quiet 3h ago: check on it") or a handoff without a note
 * ("Codex is waiting for your review"). Null when the item doesn't need the
 * user or its handoff note already says why.
 */
export function needsReason(
  item: Pick<
    CanvasItem,
    | "status"
    | "last_heartbeat_at"
    | "handoff"
    | "handoff_note"
    | "agent_name"
    | "created_by"
  >,
  now: number,
): string | null {
  if (!needsMe(item, now)) return null;
  if (item.handoff === 1) {
    if (item.handoff_note?.trim()) return null;
    const who = asker(item);
    return who === "You"
      ? "Waiting for your review"
      : `${who} is waiting for your review`;
  }
  const who = itemOwner(item) ?? "The agent";
  const seen = workspaceInstant(item.last_heartbeat_at);
  return Number.isFinite(seen) && seen <= now
    ? `${who} went quiet ${shortAgo(seen, now)} ago: check on it`
    : `${who} stopped reporting: check on it`;
}

/** What a Stream row says about an item's dependencies. */
export interface DependencyNote {
  /** Open prerequisites: the conflicting one if any, else the first. */
  after?: { title: string; more: number };
  /** The band of the `after` prerequisite, scheduled later than this item. */
  conflict?: string;
  /** How many open items wait on this one. */
  holds?: number;
  /** The last prerequisite to finish, within the last 24 hours. */
  ready?: { title: string; dropped: boolean; at: number };
}

/** Dependency notes for open items that have something to say. */
export function dependencyNotes(
  items: WorkspaceData["items"],
  dependencies: readonly Dependency[],
  now: number,
  timezone: string,
): Map<string, DependencyNote> {
  const all = [...items.values()];
  const bands = bandsFor(all, items, now, timezone);
  const holds = holdsUpCounts(items, dependencies);
  const notes = new Map<string, DependencyNote>();
  for (const item of all) {
    if (item.status === "done" || item.status === "cancelled") continue;
    const note: DependencyNote = {};
    const open = openPrerequisites(item, items, dependencies);
    if (open.length) {
      // A prerequisite scheduled too late is the one named, so the band
      // note after it describes that prerequisite.
      const [conflict] = orderConflicts(item, items, dependencies, bands);
      const band = conflict && bands.get(conflict.id);
      const first = band ? conflict : open[0];
      // Short enough that the band note after it stays in view.
      const title =
        [...first.title].length > 32
          ? `${[...first.title].slice(0, 31).join("").trimEnd()}…`
          : first.title;
      note.after = { title, more: open.length - 1 };
      if (band) note.conflict = bandName(band);
    } else {
      const ready = readiness(item, items, dependencies, now);
      if (ready)
        note.ready = {
          title: ready.prerequisite.title,
          dropped: ready.dropped,
          at: ready.at,
        };
    }
    const count = holds.get(item.id);
    if (count) note.holds = count;
    if (note.after || note.ready || note.holds) notes.set(item.id, note);
  }
  return notes;
}

export function selectWorkspace(data: WorkspaceData, now: number) {
  const timezone = data.settings?.timezone ?? "UTC";
  const dependencies = [...data.dependencies.values()];
  const notes = dependencyNotes(data.items, dependencies, now, timezone);
  const holds = new Map(
    [...notes].flatMap(([id, { holds }]) => (holds ? [[id, holds]] : [])),
  );
  const projects = [...data.projects.values()].sort(
    (a, b) => a.sort - b.sort || a.name.localeCompare(b.name),
  );
  const visible = [...data.items.values()].filter((item) => {
    if (data.projects.get(item.project_id)?.hidden !== 0) return false;
    let root = item;
    while (root.parent_id) {
      const parent = data.items.get(root.parent_id);
      if (!parent) break;
      root = parent;
    }
    return root.hidden === 0;
  });
  const canvas = visible.filter(
    (item) =>
      item.status !== "cancelled" &&
      (item.status !== "done" || isGhost(item, now)),
  );
  const filtered = new Map(canvas.map((item) => [item.id, item]));
  const bands = streamRows(visible, now, timezone, holds);

  const treeById = new Map<string, StreamRow<CanvasItem>>();
  for (const item of streamOrder([...filtered.values()], holds)) {
    treeById.set(item.id, { item, children: [] });
  }
  const tree: StreamRow<CanvasItem>[] = [];
  for (const row of treeById.values()) {
    let parent = row.item.parent_id;
    while (parent && !treeById.has(parent))
      parent = data.items.get(parent)?.parent_id ?? null;
    if (parent) treeById.get(parent)!.children.push(row);
    else tree.push(row);
  }

  const groups: AttentionGroups = {
    needs: [],
    today: [],
    week: [],
    done: [],
  };
  function groupFor(band: Band, needs: boolean): AttentionGroup | undefined {
    if (needs) return "needs";
    if (band === "today") return "today";
    if (band === "done-today") return "done";
    if (band === "tomorrow" || band === "this-week") return "week";
  }

  let remaining = 0;
  let attention = 0;
  let waiting = 0;
  let readyCount = 0;
  function addRows(
    rows: StreamRow<CanvasItem>[],
    band: Band,
    parent?: { group: AttentionGroup; row: StreamRow<CanvasItem> },
  ) {
    for (const { item, children } of rows) {
      const needs = band !== "done-today" && needsMe(item, now);
      const working = !needs && isLive(item, now);
      const ready = !needs && Boolean(notes.get(item.id)?.ready);
      if (needs) attention++;
      if (ready) readyCount++;
      if (band === "today" && !working) remaining++;
      if (isWaiting(item, data.items, dependencies)) waiting++;
      const group = groupFor(band, needs);
      if (group) {
        const row: StreamRow<CanvasItem> = { item, children: [] };
        (group === parent?.group ? parent.row.children : groups[group]).push(
          row,
        );
        addRows(children, band, { group, row });
      } else {
        addRows(children, band);
      }
    }
  }
  for (const band of STREAM_BANDS) addRows(bands[band], band);
  // Tomorrow and This week share one attention section and one manual order.
  const weekRows = new Map(groups.week.map((row) => [row.item.id, row]));
  groups.week = streamOrder(
    groups.week.map(({ item }) => item),
    holds,
  ).map(({ id }) => weekRows.get(id)!);
  const liveCount = agentsLive([...data.items.values()], now).length;
  const sentence = daySentence({
    attention,
    agents: liveCount,
    remaining,
    ready: readyCount,
    waiting,
    scheduled: Boolean(
      bands.tomorrow.length || bands["this-week"].length || bands.later.length,
    ),
  });
  // One predicate for the age tags and the count.
  const dates = workspaceCalendar(now, timezone);
  // Nested rows count too: an old sub-item under a fresh parent is rolled over.
  const rolledOver = new Set<string>();
  const collectRolledOver = (rows: StreamRow<CanvasItem>[]) => {
    for (const { item, children } of rows) {
      if (isRolledOver(item, data.items, dates)) rolledOver.add(item.id);
      collectRolledOver(children);
    }
  };
  collectRolledOver(groups.needs);
  collectRolledOver(groups.today);
  const hidden = hiddenEntries(data);
  const needsCount = rowCount(groups.needs);
  const upNextCount = rowCount(groups.today);
  const counts: AttentionCounts = {
    today: needsCount + upNextCount,
    needs: needsCount,
    upNext: upNextCount,
    done: rowCount(groups.done),
    hidden: hidden.projects.length + hidden.items.length,
    rolledOver: rolledOver.size,
  };

  return {
    projects,
    /** The entries behind the "N hidden" count and its popover. */
    hidden,
    filtered,
    tree,
    groups,
    later: bands.later,
    backlog: bands.backlog,
    sentence,
    counts,
    rolledOver,
    timezone,
    liveCount,
    notes,
    visibleIds: new Set(visible.map(({ id }) => id)),
  };
}

export function itemStatus(
  item: CanvasItem,
  now: number,
  items: WorkspaceData["items"],
  dependencies: readonly Dependency[],
) {
  if (item.status === "done") return "Done";
  if (item.handoff) return "Needs input";
  if (isStale(item, now)) return "Stale";
  if (isBlocked(item)) return "Blocked";
  if (isWaiting(item, items, dependencies)) return "Waiting";
  if (isLive(item, now)) return "Live";
  return "Queued";
}

/** One row of the item card's Needs first or Then unblocks list. */
export interface DependencyLink {
  id: string;
  title: string;
  project: string;
  color?: ProjectColor;
  /** Today, This week, Later or Backlog, for open items. */
  band: string | null;
  state: "open" | "done" | "dropped";
  /** Scheduled on the wrong side of the selected item. */
  conflict: boolean;
}

/** The selected item's prerequisites and dependents, for the item card. */
export function dependencyLinks(
  id: string,
  items: WorkspaceData["items"],
  projects: ReadonlyMap<string, Project>,
  dependencies: readonly Dependency[],
  now: number,
  timezone: string,
): { needs: DependencyLink[]; unblocks: DependencyLink[] } {
  const bands = bandsFor([...items.values()], items, now, timezone);
  const self = bands.get(id);
  function link(other: string, prerequisite: boolean): DependencyLink[] {
    const item = items.get(other);
    if (!item) return [];
    const band = bands.get(other);
    const project = projects.get(item.project_id);
    const open = item.status !== "done" && item.status !== "cancelled";
    return [
      {
        id: other,
        title: item.title,
        project: project?.name ?? "Inbox",
        color:
          project && project.id !== INBOX_PROJECT_ID
            ? projectColor(project, projectColorsOf(projects))
            : undefined,
        band: open && band ? bandName(band) : null,
        state: open ? "open" : item.status === "done" ? "done" : "dropped",
        conflict:
          open &&
          (prerequisite
            ? isOrderConflict(self, band)
            : isOrderConflict(band, self)),
      },
    ];
  }
  return {
    needs: prerequisiteIds(id, dependencies).flatMap((other) =>
      link(other, true),
    ),
    unblocks: dependentIds(id, dependencies).flatMap((other) =>
      link(other, false),
    ),
  };
}

/**
 * What a command reply that names items dims: every other item, keeping the
 * named ones and the items they sit in, so a named sub-item's bubble in the
 * overview stands out too. Nothing dims when no named item is on screen.
 */
export function mentionDimming(
  mentions: readonly string[],
  items: ReadonlyMap<string, Pick<CanvasItem, "id" | "parent_id">>,
): ReadonlySet<string> | undefined {
  const kept = new Set<string>();
  for (const id of mentions) {
    let item = items.get(id);
    while (item && !kept.has(item.id)) {
      kept.add(item.id);
      item = item.parent_id ? items.get(item.parent_id) : undefined;
    }
  }
  if (!kept.size) return undefined;
  return new Set([...items.keys()].filter((id) => !kept.has(id)));
}
