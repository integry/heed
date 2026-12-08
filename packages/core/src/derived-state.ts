import type { Dependency, Item, RadarBand } from "./workspace.js";

export const STREAM_BANDS = [
  "done-today",
  "today",
  "tomorrow",
  "this-week",
  "later",
  "backlog",
] as const;

export type Band = (typeof STREAM_BANDS)[number];
export type Ring = "handoff" | "stale" | "reopened" | "blocked" | "live";

type Schedule = Pick<Item, "id" | "parent_id" | "scheduled_on">;
type ScheduledItem = Schedule &
  Pick<Item, "status" | "time_at" | "completed_at">;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export function workspaceInstant(value: string | null): number {
  // SQLite datetime('now') produces UTC text without a timezone marker.
  if (value?.includes(" ")) return Date.parse(value.replace(" ", "T") + "Z");
  return value === null ? NaN : Date.parse(value);
}

export function workspaceCalendar(now: number, timezone: string) {
  const formatter = new Intl.DateTimeFormat("en", {
    timeZone: timezone,
    calendar: "iso8601",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  function localDate(time: number): string {
    const parts = formatter.formatToParts(time);
    const year = parts.find(({ type }) => type === "year")!.value;
    const month = parts.find(({ type }) => type === "month")!.value;
    const day = parts.find(({ type }) => type === "day")!.value;
    return `${year.padStart(4, "0")}-${month}-${day}`;
  }

  const today = localDate(now);
  // UTC midnight is only a coordinate for calendar arithmetic on this date.
  const day = Date.parse(today);
  const daysUntilMonday = 7 - ((new Date(day).getUTCDay() + 6) % 7);
  const dateAfter = (days: number) =>
    new Date(day + days * DAY).toISOString().slice(0, 10);

  return {
    today,
    tomorrow: dateAfter(1),
    nextWeek: dateAfter(daysUntilMonday),
    laterStart: dateAfter(Math.max(2, daysUntilMonday)),
    /** Where Later's month groups begin, after its four week groups. */
    laterMonths: dateAfter(daysUntilMonday + 28),
    dateAfter,
    localDate,
    now,
  };
}

export function effectiveSchedule(
  item: Schedule,
  ancestors: ReadonlyMap<string, Schedule>,
): string | null {
  let current: Schedule | undefined = item;
  while (current) {
    if (current.scheduled_on !== null) return current.scheduled_on;
    current =
      current.parent_id === null ? undefined : ancestors.get(current.parent_id);
  }
  return null;
}

function resolveBand(
  item: ScheduledItem,
  schedule: string | null,
  dates: ReturnType<typeof workspaceCalendar>,
): Band | null {
  if (item.status === "cancelled") return null;
  if (item.status === "done") {
    const completed = workspaceInstant(item.completed_at);
    return Number.isFinite(completed) &&
      dates.localDate(completed) === dates.today
      ? "done-today"
      : null;
  }

  const time = workspaceInstant(item.time_at);
  const timeDate = Number.isFinite(time) ? dates.localDate(time) : null;
  if (
    item.status === "active" ||
    (schedule !== null && schedule <= dates.today) ||
    time <= dates.now ||
    timeDate === dates.today
  ) {
    return "today";
  }

  const date = schedule ?? timeDate;
  if (date === null) return "backlog";
  if (date === dates.tomorrow) return "tomorrow";
  return date < dates.nextWeek ? "this-week" : "later";
}

export function band(
  item: ScheduledItem,
  ancestors: ReadonlyMap<string, Schedule>,
  now: number,
  timezone: string,
): Band | null {
  return resolveBand(
    item,
    effectiveSchedule(item, ancestors),
    workspaceCalendar(now, timezone),
  );
}

export function bandsFor(
  items: readonly ScheduledItem[],
  ancestors: ReadonlyMap<string, Schedule>,
  now: number,
  timezone: string,
): Map<string, Band | null> {
  const dates = workspaceCalendar(now, timezone);
  return new Map(
    items.map((item) => [
      item.id,
      resolveBand(item, effectiveSchedule(item, ancestors), dates),
    ]),
  );
}

function toRadarBand(value: Band | null): RadarBand {
  if (value === "tomorrow") return "this-week";
  if (value === "done-today" || value === null) return "today";
  return value;
}

/** Classify completion using the item's placement immediately before it became done. */
export function completionBand(
  item: ScheduledItem,
  ancestors: ReadonlyMap<string, Schedule>,
  now: number,
  timezone: string,
): RadarBand {
  return toRadarBand(
    band(
      { ...item, status: item.status === "active" ? "active" : "queued" },
      ancestors,
      now,
      timezone,
    ),
  );
}

export function radarBandsFor(
  items: readonly (ScheduledItem & Pick<Item, "completed_band">)[],
  ancestors: ReadonlyMap<string, Schedule>,
  now: number,
  timezone: string,
): Map<string, RadarBand> {
  const dates = workspaceCalendar(now, timezone);
  return new Map(
    items.map((item) => {
      if (item.status === "done") {
        const completed = workspaceInstant(item.completed_at);
        return [
          item.id,
          item.completed_band ??
            completionBand(
              item,
              ancestors,
              Number.isFinite(completed) ? completed : now,
              timezone,
            ),
        ];
      }
      return [
        item.id,
        toRadarBand(
          resolveBand(item, effectiveSchedule(item, ancestors), dates),
        ),
      ];
    }),
  );
}

type RadarGroupItem = ScheduledItem &
  Pick<
    Item,
    "priority" | "sort_key" | "handoff" | "last_heartbeat_at" | "project_id"
  >;

export interface RadarSubgroup {
  id: string;
  label: string;
  itemIds: string[];
  day?: string;
}

/** Split the items already assigned to a radar band, in inner-to-outer order. */
export function radarSubgroups(
  band: RadarBand,
  items: readonly RadarGroupItem[],
  ancestors: ReadonlyMap<string, Schedule>,
  projects: readonly { id: string; name: string }[],
  now: number,
  timezone: string,
): RadarSubgroup[] {
  if (band === "backlog") {
    return projects.map(({ id, name }) => ({
      id,
      label: name,
      itemIds: items
        .filter((item) => item.project_id === id)
        .map((item) => item.id),
    }));
  }

  const dates = workspaceCalendar(now, timezone);
  if (band === "today") {
    const groups: RadarSubgroup[] = [
      { id: "needs-me", label: "Needs me", itemIds: [] },
      { id: "live-now", label: "Live now", itemIds: [] },
      { id: "next", label: "Next", itemIds: [] },
      { id: "done-today", label: "Done today", itemIds: [] },
    ];
    const next: RadarGroupItem[] = [];
    for (const item of items) {
      if (item.status === "done") {
        const completed = workspaceInstant(item.completed_at);
        if (
          Number.isFinite(completed) &&
          dates.localDate(completed) === dates.today
        )
          groups[3].itemIds.push(item.id);
      } else if (needsMe(item, now)) groups[0].itemIds.push(item.id);
      else if (isLive(item, now)) groups[1].itemIds.push(item.id);
      else next.push(item);
    }
    groups[2].itemIds = next
      .sort(
        (a, b) =>
          (a.sort_key ?? Infinity) - (b.sort_key ?? Infinity) ||
          b.priority - a.priority ||
          a.id.localeCompare(b.id),
      )
      .map(({ id }) => id);
    return groups;
  }

  const dateById = new Map(
    items.map((item) => {
      const time = workspaceInstant(item.time_at);
      return [
        item.id,
        effectiveSchedule(item, ancestors) ??
          (Number.isFinite(time) ? dates.localDate(time) : null),
      ] as const;
    }),
  );
  const groups: RadarSubgroup[] = [];
  const { laterStart } = dates;
  if (band === "this-week") {
    const weekday = new Intl.DateTimeFormat("en", {
      weekday: "short",
      timeZone: "UTC",
    });
    for (let offset = 1; dates.dateAfter(offset) < laterStart; offset++) {
      const day = dates.dateAfter(offset);
      groups.push({
        id: day,
        day,
        label: weekday.format(Date.parse(day)),
        itemIds: [],
      });
    }
    for (const [id, day] of dateById) {
      groups.find((group) => group.day === day)?.itemIds.push(id);
    }
    return groups;
  }

  const shortDate = new Intl.DateTimeFormat("en", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const nextMonday = Date.parse(dates.nextWeek);
  const monthStart = dates.laterMonths;
  for (let week = 0; week < 4; week++) {
    const start =
      week === 0
        ? laterStart
        : new Date(nextMonday + week * 7 * DAY).toISOString().slice(0, 10);
    const end = new Date(nextMonday + (week + 1) * 7 * DAY)
      .toISOString()
      .slice(0, 10);
    groups.push({
      id: start,
      label: `Week of ${shortDate.format(Date.parse(start))}`,
      itemIds: [...dateById]
        .filter(([, day]) => day && start <= day && day < end)
        .map(([id]) => id),
    });
  }
  const months = new Map<string, string[]>();
  for (const [id, day] of dateById) {
    if (!day || day < monthStart) continue;
    const month = day.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(id);
  }
  const monthLabel = new Intl.DateTimeFormat("en", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
  for (const month of [...months.keys()].sort()) {
    groups.push({
      id: month,
      label: monthLabel.format(Date.parse(`${month}-01`)),
      itemIds: months.get(month)!,
    });
  }
  return groups;
}

export function radarTimesToday<T extends Pick<Item, "time_at" | "time_type">>(
  items: readonly T[],
  now: number,
  timezone: string,
) {
  const dates = workspaceCalendar(now, timezone);
  return items.flatMap((item) => {
    if (item.time_type !== "fixed" && item.time_type !== "deadline") return [];
    const time = workspaceInstant(item.time_at);
    return Number.isFinite(time) && dates.localDate(time) === dates.today
      ? [{ item, time }]
      : [];
  });
}

export function carriedOverFrom(
  item: ScheduledItem,
  ancestors: ReadonlyMap<string, Schedule>,
  now: number,
  timezone: string,
): string | null {
  const schedule = effectiveSchedule(item, ancestors);
  return item.status !== "done" &&
    item.status !== "cancelled" &&
    schedule !== null &&
    schedule < workspaceCalendar(now, timezone).today
    ? schedule
    : null;
}

/** Days in Today before an item counts as rolled over. */
export const ROLLED_OVER_DAYS = 3;

/**
 * Whole days an open Today item has been in Today: since its effective
 * schedule, or the day of its time when it has no earlier schedule. Null when
 * the item is not in Today. Derived from timestamps only.
 */
export function daysInToday(
  item: ScheduledItem,
  ancestors: ReadonlyMap<string, Schedule>,
  dates: ReturnType<typeof workspaceCalendar>,
): number | null {
  const schedule = effectiveSchedule(item, ancestors);
  if (resolveBand(item, schedule, dates) !== "today") return null;
  const time = workspaceInstant(item.time_at);
  const since =
    schedule !== null && schedule <= dates.today
      ? schedule
      : Number.isFinite(time)
        ? dates.localDate(time)
        : null;
  if (since === null || since >= dates.today) return 0;
  return Math.round((Date.parse(dates.today) - Date.parse(since)) / DAY);
}

/**
 * The one rolled-over predicate: a Today item, Needs you included, that has
 * been in Today for three days or more and was not kept in the last three
 * days. "Keep today" records `kept_on` and leaves the schedule, so the age
 * stays true while the item waits another three days before coming back to
 * review. The age tag highlight, every count, the banner and review use it.
 */
export function isRolledOver(
  item: ScheduledItem & { kept_on?: string | null },
  ancestors: ReadonlyMap<string, Schedule>,
  dates: ReturnType<typeof workspaceCalendar>,
): boolean {
  if ((daysInToday(item, ancestors, dates) ?? 0) < ROLLED_OVER_DAYS)
    return false;
  const kept = item.kept_on;
  return (
    !kept ||
    Math.round((Date.parse(dates.today) - Date.parse(kept)) / DAY) >=
      ROLLED_OVER_DAYS
  );
}

export function isLive(
  item: Pick<Item, "status" | "last_heartbeat_at">,
  now: number,
): boolean {
  const age = now - workspaceInstant(item.last_heartbeat_at);
  return item.status === "active" && age >= 0 && age <= 15 * MINUTE;
}

export function isStale(
  item: Pick<Item, "status" | "last_heartbeat_at">,
  now: number,
): boolean {
  const heartbeat = workspaceInstant(item.last_heartbeat_at);
  return (
    item.status === "active" &&
    (Number.isNaN(heartbeat) || now - heartbeat > 15 * MINUTE)
  );
}

/** Blocked is a problem an agent reported, not a prerequisite still open. */
export function isBlocked(item: Pick<Item, "status">): boolean {
  return item.status === "blocked";
}

export const READY_WINDOW_MS = DAY;

function isOpenStatus(status: Item["status"]): boolean {
  return status !== "done" && status !== "cancelled";
}

/** The IDs an item waits on (its prerequisites), in edge order. */
export function prerequisiteIds(
  id: string,
  dependencies: readonly Dependency[],
): string[] {
  return dependencies.flatMap(({ item_id, blocked_by_id }) =>
    item_id === id ? [blocked_by_id] : [],
  );
}

/** The IDs that wait on an item (its dependents), in edge order. */
export function dependentIds(
  id: string,
  dependencies: readonly Dependency[],
): string[] {
  return dependencies.flatMap(({ item_id, blocked_by_id }) =>
    blocked_by_id === id ? [item_id] : [],
  );
}

/** Walks dependency edges breadth-first, recording the path to each item. */
export function dependencyPaths(
  start: string,
  neighbors: (id: string) => Iterable<string>,
  end?: string,
): ReadonlyMap<string, string | undefined> {
  const previous = new Map<string, string | undefined>([[start, undefined]]);
  const pending = [start];
  for (let index = 0; index < pending.length; index++) {
    const current = pending[index];
    if (current === end) break;
    for (const next of neighbors(current)) {
      if (previous.has(next)) continue;
      previous.set(next, current);
      pending.push(next);
    }
  }
  return previous;
}

/** Prerequisites that are still open: not done and not cancelled. */
export function openPrerequisites<T extends Pick<Item, "status">>(
  item: Pick<Item, "id">,
  items: ReadonlyMap<string, T>,
  dependencies: readonly Dependency[],
): T[] {
  return prerequisiteIds(item.id, dependencies).flatMap((id) => {
    const prerequisite = items.get(id);
    return prerequisite && isOpenStatus(prerequisite.status)
      ? [prerequisite]
      : [];
  });
}

/** An open item with at least one prerequisite that is still open. */
export function isWaiting(
  item: Pick<Item, "id" | "status">,
  items: ReadonlyMap<string, Pick<Item, "status">>,
  dependencies: readonly Dependency[],
): boolean {
  return (
    isOpenStatus(item.status) &&
    openPrerequisites(item, items, dependencies).length > 0
  );
}

type FinishedItem = Pick<Item, "id" | "status" | "completed_at"> &
  Partial<Pick<Item, "updated_at">>;

export interface Readiness<T> {
  /** The prerequisite that finished last. */
  prerequisite: T;
  /** It was cancelled rather than done. */
  dropped: boolean;
  /** When it finished, as an instant. */
  at: number;
}

/**
 * Ready: an open item whose prerequisites are all done or cancelled, the
 * latest within the last 24 hours. Prerequisites missing from `items` are
 * not counted; a cancelled one finishes at `completed_at`, else `updated_at`.
 */
export function readiness<T extends FinishedItem>(
  item: Pick<Item, "id" | "status">,
  items: ReadonlyMap<string, T>,
  dependencies: readonly Dependency[],
  now: number,
): Readiness<T> | null {
  if (!isOpenStatus(item.status)) return null;
  let latest: Readiness<T> | null = null;
  for (const id of prerequisiteIds(item.id, dependencies)) {
    const prerequisite = items.get(id);
    if (!prerequisite) continue;
    if (isOpenStatus(prerequisite.status)) return null;
    const dropped = prerequisite.status === "cancelled";
    const at = workspaceInstant(
      prerequisite.completed_at ??
        (dropped ? (prerequisite.updated_at ?? null) : null),
    );
    if (!Number.isFinite(at)) continue;
    if (!latest || at > latest.at) latest = { prerequisite, dropped, at };
  }
  if (!latest) return null;
  const age = now - latest.at;
  return age >= 0 && age < READY_WINDOW_MS ? latest : null;
}

/** The number of open items waiting on an open item. */
export function holdsUp(
  item: Pick<Item, "id" | "status">,
  items: ReadonlyMap<string, Pick<Item, "status">>,
  dependencies: readonly Dependency[],
): number {
  if (!isOpenStatus(item.status)) return 0;
  return new Set(
    dependentIds(item.id, dependencies).filter((id) => {
      const dependent = items.get(id);
      return dependent !== undefined && isOpenStatus(dependent.status);
    }),
  ).size;
}

/** Holds-up counts for every open item that something open waits on. */
export function holdsUpCounts(
  items: ReadonlyMap<string, Pick<Item, "status">>,
  dependencies: readonly Dependency[],
): Map<string, number> {
  const counts = new Map<string, Set<string>>();
  for (const { item_id, blocked_by_id } of dependencies) {
    const dependent = items.get(item_id);
    const prerequisite = items.get(blocked_by_id);
    if (
      !dependent ||
      !prerequisite ||
      !isOpenStatus(dependent.status) ||
      !isOpenStatus(prerequisite.status)
    )
      continue;
    if (!counts.has(blocked_by_id)) counts.set(blocked_by_id, new Set());
    counts.get(blocked_by_id)!.add(item_id);
  }
  return new Map([...counts].map(([id, ids]) => [id, ids.size]));
}

const BAND_RANK: Record<Band | RadarBand, number> = {
  "done-today": 0,
  today: 0,
  tomorrow: 1,
  "this-week": 1,
  later: 2,
  backlog: 3,
};

/** Today < This week (with Tomorrow) < Later < Backlog. */
export function bandRank(value: Band | RadarBand): number {
  return BAND_RANK[value];
}

/** The band name a person reads: Today, This week, Later or Backlog. */
export function bandName(value: Band | RadarBand): string {
  return ["Today", "This week", "Later", "Backlog"][BAND_RANK[value]];
}

/**
 * An order conflict: a dependent sits in an earlier band than one of its open
 * prerequisites. Finished items and unknown bands never conflict.
 */
export function isOrderConflict(
  dependentBand: Band | RadarBand | null | undefined,
  prerequisiteBand: Band | RadarBand | null | undefined,
): boolean {
  if (!dependentBand || !prerequisiteBand) return false;
  if (dependentBand === "done-today" || prerequisiteBand === "done-today")
    return false;
  return bandRank(dependentBand) < bandRank(prerequisiteBand);
}

/** The open prerequisites scheduled after the waiting item. */
export function orderConflicts<T extends Pick<Item, "id" | "status">>(
  item: Pick<Item, "id" | "status">,
  items: ReadonlyMap<string, T>,
  dependencies: readonly Dependency[],
  bands: ReadonlyMap<string, Band | RadarBand | null>,
): T[] {
  if (!isOpenStatus(item.status)) return [];
  return openPrerequisites(item, items, dependencies).filter((prerequisite) =>
    isOrderConflict(bands.get(item.id), bands.get(prerequisite.id)),
  );
}

export function isGhost(
  item: Pick<Item, "status" | "completed_at">,
  now: number,
): boolean {
  const age = now - workspaceInstant(item.completed_at);
  return item.status === "done" && age >= 0 && age < DAY;
}

export function needsMe(
  item: Pick<Item, "status" | "last_heartbeat_at" | "handoff">,
  now: number,
): boolean {
  return item.handoff === 1 || isStale(item, now);
}

export function needsMeCount(
  items: readonly Pick<Item, "status" | "last_heartbeat_at" | "handoff">[],
  now: number,
): number {
  return items.filter((item) => needsMe(item, now)).length;
}

const RING_ORDER: readonly Ring[] = [
  "handoff",
  "stale",
  "reopened",
  "blocked",
  "live",
];

export function rollUpRing(
  item: Pick<Item, "id">,
  items: readonly Item[],
  dependencies: readonly Dependency[],
  now: number,
): Ring | null {
  const itemsById = new Map(items.map((child) => [child.id, child]));
  const descendants = items.filter((child) => {
    let parent = child.parent_id;
    while (parent !== null) {
      if (parent === item.id) return true;
      parent = itemsById.get(parent)?.parent_id ?? null;
    }
    return false;
  });
  const checks: Record<Ring, (child: Item) => boolean> = {
    handoff: (child) => child.handoff === 1,
    stale: (child) => isStale(child, now),
    reopened: (child) =>
      child.reopen_count > 0 &&
      child.status !== "done" &&
      child.status !== "cancelled",
    blocked: (child) => isBlocked(child),
    live: (child) => isLive(child, now),
  };
  return RING_ORDER.find((ring) => descendants.some(checks[ring])) ?? null;
}

export function progress(
  item: Pick<Item, "id">,
  items: readonly Pick<Item, "parent_id" | "status">[],
): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const child of items) {
    if (child.parent_id !== item.id || child.status === "cancelled") continue;
    total++;
    if (child.status === "done") done++;
  }
  return { done, total };
}

export function agentsLive(
  items: readonly Pick<Item, "status" | "last_heartbeat_at" | "agent_name">[],
  now: number,
): string[] {
  const agents = new Set<string>();
  for (const item of items) {
    if (item.agent_name !== null && isLive(item, now))
      agents.add(item.agent_name);
  }
  return [...agents];
}

function streamSortKey(
  item: Pick<Item, "id" | "time_type" | "time_at" | "sort_key" | "priority">,
  holds?: ReadonlyMap<string, number>,
) {
  const time = workspaceInstant(item.time_at);
  if (item.time_type === "fixed" && Number.isFinite(time)) return [0, time, 0];
  if (item.sort_key !== null) return [1, item.sort_key, 0];
  // Without a manual order, work that holds up more items comes first.
  return [2, -(holds?.get(item.id) ?? 0), -item.priority];
}

export function streamOrder<
  T extends Pick<
    Item,
    "id" | "time_type" | "time_at" | "sort_key" | "priority"
  >,
>(items: readonly T[], holds?: ReadonlyMap<string, number>): T[] {
  return items
    .map((item) => ({ item, key: streamSortKey(item, holds) }))
    .sort(
      (a, b) =>
        a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2],
    )
    .map(({ item }) => item);
}

type StreamItem = ScheduledItem &
  Pick<Item, "time_type" | "sort_key" | "priority" | "hidden">;
export interface StreamRow<T = Item> {
  item: T;
  children: StreamRow<T>[];
}

export function streamRows<T extends StreamItem>(
  items: readonly T[],
  now: number,
  timezone: string,
  holds?: ReadonlyMap<string, number>,
): Record<Band, StreamRow<T>[]> {
  const itemsById = new Map(items.map((item) => [item.id, item]));
  const bands = bandsFor(items, itemsById, now, timezone);
  const rowsById = new Map(
    items.map((item) => [item.id, { item, children: [] } as StreamRow<T>]),
  );
  const rows: Record<Band, StreamRow<T>[]> = {
    "done-today": [],
    today: [],
    tomorrow: [],
    "this-week": [],
    later: [],
    backlog: [],
  };
  for (const item of streamOrder(items, holds)) {
    const itemBand = bands.get(item.id);
    if (!itemBand) continue;

    let root: T | undefined = item;
    while (root && root.parent_id !== null) {
      root = itemsById.get(root.parent_id);
    }
    if (root?.hidden === 1) continue;

    const row = rowsById.get(item.id)!;
    if (item.parent_id !== null && bands.get(item.parent_id) === itemBand) {
      rowsById.get(item.parent_id)!.children.push(row);
    } else {
      rows[itemBand].push(row);
    }
  }
  return rows;
}

/**
 * Returns the earliest scheduling date for a band. Null clears the schedule
 * for Backlog or indicates that the band has no schedulable date.
 */
export function firstDayOfBand(
  band: Band,
  now: number,
  timezone: string,
): string | null {
  const dates = workspaceCalendar(now, timezone);
  switch (band) {
    case "today":
      return dates.today;
    case "tomorrow":
      return dates.tomorrow;
    case "this-week": {
      const first = dates.dateAfter(2);
      return first < dates.nextWeek ? first : null;
    }
    case "later":
      return dates.laterStart;
    case "backlog":
    case "done-today":
      return null;
  }
}

const countWords = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
];

function sentenceCount(count: number) {
  const word = countWords[count];
  return word ? word[0].toUpperCase() + word.slice(1) : String(count);
}

export function daySentence({
  attention,
  agents,
  remaining,
  scheduled,
  ready = 0,
  waiting = 0,
}: {
  attention: number;
  agents: number;
  remaining: number;
  scheduled: boolean;
  /** Items whose prerequisites just finished. */
  ready?: number;
  /** Items waiting on open prerequisites. */
  waiting?: number;
}): { attention: string; outlook: string } {
  // Only what needs the person is a headline; the rest is a quiet status line.
  // Working agents are already counted in the header.
  const needs =
    attention === 0
      ? "Nothing needs you."
      : `${sentenceCount(attention)} ${attention === 1 ? "thing needs" : "things need"} you.`;
  const idle = !attention && !agents && !remaining && !scheduled;
  const today = idle
    ? "nothing scheduled"
    : remaining === 0
      ? scheduled || agents > 0
        ? "nothing left today"
        : "nothing scheduled"
      : `${remaining} left today`;
  const outlook = [
    ready > 0 && `${ready} ready`,
    today,
    waiting > 0 && `${waiting} waiting`,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    attention: needs,
    outlook: outlook.charAt(0).toUpperCase() + outlook.slice(1),
  };
}
