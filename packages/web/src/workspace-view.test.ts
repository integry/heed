import { describe, expect, it } from "vitest";
import type { CanvasItem, Dependency } from "@heedwork/core";
import { isRolledOver, workspaceCalendar } from "@heedwork/core";
import type { Project } from "@heedwork/core";
import {
  countParts,
  dependencyNotes,
  flattenRows,
  hiddenEntries,
  mentionDimming,
  needsReason,
  rowCount,
  selectWorkspace,
} from "./workspace-view";
import { goal, now, project, settings } from "./workspace-fixtures";

const base: CanvasItem = { ...goal, progress: { done: 0, total: 0 } };
const byId = (items: CanvasItem[]) =>
  new Map(items.map((item) => [item.id, item]));
const edge = (item_id: string, blocked_by_id: string): Dependency =>
  ({ item_id, blocked_by_id }) as Dependency;

it("names the prerequisite whose band conflicts, not just the first one", () => {
  const first = { ...base, id: "a", title: "Alpha" };
  const late = {
    ...base,
    id: "b",
    title: "Beta",
    scheduled_on: null,
  };
  const waiting = { ...base, id: "w", title: "Waiting" };
  const notes = dependencyNotes(
    byId([first, late, waiting]),
    [edge(waiting.id, first.id), edge(waiting.id, late.id)],
    now,
    "UTC",
  );
  expect(notes.get(waiting.id)).toMatchObject({
    after: { title: "Beta", more: 1 },
    conflict: "Backlog",
  });
});

it("counts ready items nested under a ready parent in the day sentence", () => {
  const finished = {
    ...base,
    id: "done",
    title: "Finished",
    status: "done" as const,
    completed_at: "2024-04-03T11:50:00Z",
  };
  const parent = { ...base, id: "parent", title: "Parent" };
  const child = {
    ...base,
    id: "kid",
    title: "Kid",
    parent_id: parent.id,
    depth: 2,
  };
  const items = [finished, parent, child];
  const dependencies = [
    edge(parent.id, finished.id),
    edge(child.id, finished.id),
  ];
  const view = selectWorkspace(
    {
      settings,
      projects: new Map([[project.id, project]]),
      items: byId(items),
      dependencies: new Map(
        dependencies.map((d) => [`${d.item_id}:${d.blocked_by_id}`, d]),
      ),
    },
    now,
  );
  // Ready work stays in Up next today; the child nests under its parent.
  expect(view.groups.today).toHaveLength(1);
  expect(view.groups.today[0].children.map(({ item }) => item.id)).toEqual([
    child.id,
  ]);
  expect(view.sentence.outlook).toMatch(/^2 ready/);
});

function workspaceOf(items: CanvasItem[], projects: Project[] = [project]) {
  return selectWorkspace(
    {
      settings,
      projects: new Map(projects.map((entry) => [entry.id, entry])),
      items: byId(items),
      dependencies: new Map(),
    },
    now,
  );
}

it("counts the header line from the same lists, hidden and rolled over included", () => {
  const items: CanvasItem[] = [
    // Needs you: a question from last week and one from today.
    { ...base, id: "q-old", handoff: 1, scheduled_on: "2024-03-27" },
    { ...base, id: "q-new", handoff: 1 },
    // Up next today: two rolled over, one carried over a single day, one live.
    { ...base, id: "old", scheduled_on: "2024-03-31" },
    { ...base, id: "older", scheduled_on: "2024-03-20" },
    { ...base, id: "yesterday", scheduled_on: "2024-04-02" },
    {
      ...base,
      id: "live",
      status: "active",
      agent_name: "Codex",
      last_heartbeat_at: "2024-04-03T11:58:00Z",
    },
    // Not today: This week, a hidden item, and an item in a hidden project.
    { ...base, id: "week", scheduled_on: "2024-04-05" },
    { ...base, id: "hidden", hidden: 1, scheduled_on: "2024-03-01" },
    { ...base, id: "elsewhere", project_id: "parked" },
  ];
  const parked: Project = {
    ...project,
    id: "parked",
    name: "Parked",
    hidden: 1,
  };
  const view = workspaceOf(items, [project, parked]);
  expect(view.groups.needs.map(({ item }) => item.id)).toEqual([
    "q-old",
    "q-new",
  ]);
  expect(view.groups.today).toHaveLength(4);
  expect(view.counts).toEqual({
    today: 6,
    needs: 2,
    upNext: 4,
    done: 0,
    hidden: 2,
    rolledOver: 3,
  });
  expect(view.counts.today).toBe(view.counts.needs + view.counts.upNext);
  expect(countParts(view.counts)).toEqual({
    today: "6 left today (2 need you)",
    done: null,
    hidden: "2 hidden",
    rolledOver: "3 rolled over",
  });
  // The tag predicate and the count agree, row by row.
  const dates = workspaceCalendar(now, "UTC");
  const tagged = [...view.groups.needs, ...view.groups.today]
    .filter(({ item }) => isRolledOver(item, byId(items), dates))
    .map(({ item }) => item.id);
  expect([...view.rolledOver]).toEqual(tagged);
  expect(tagged).toEqual(["q-old", "old", "older"]);
});

it("omits rolled over and hidden when there are none", () => {
  const view = workspaceOf([{ ...base, id: "one", handoff: 1 }]);
  expect(countParts(view.counts)).toEqual({
    today: "1 left today (1 needs you)",
    done: null,
    hidden: null,
    rolledOver: null,
  });
});

it("drops the need-you part when nothing needs the person", () => {
  expect(
    countParts({
      today: 8,
      needs: 0,
      upNext: 8,
      done: 2,
      hidden: 1,
      rolledOver: 5,
    }),
  ).toEqual({
    today: "8 left today",
    done: "2 done",
    hidden: "1 hidden",
    rolledOver: "5 rolled over",
  });
  expect(
    countParts({
      today: 9,
      needs: 1,
      upNext: 8,
      done: 0,
      hidden: 0,
      rolledOver: 0,
    }).today,
  ).toBe("9 left today (1 needs you)");
});

it("counts an old sub-item under a fresh parent as rolled over", () => {
  const parent: CanvasItem = {
    ...base,
    id: "parent",
    scheduled_on: "2024-04-03",
  };
  const child: CanvasItem = {
    ...base,
    id: "child",
    parent_id: parent.id,
    depth: 2,
    scheduled_on: "2024-03-30",
  };
  const view = workspaceOf([parent, child]);
  // Both are Up next today, so the child nests under its parent.
  expect(view.groups.today.map(({ item }) => item.id)).toEqual([parent.id]);
  expect(view.groups.today[0].children.map(({ item }) => item.id)).toEqual([
    child.id,
  ]);
  expect(
    isRolledOver(child, byId([parent, child]), workspaceCalendar(now, "UTC")),
  ).toBe(true);
  expect([...view.rolledOver]).toEqual([child.id]);
  expect(view.counts.rolledOver).toBe(1);
  // Nested rows are counted too, so the rolled-over sub-item is one of Today's.
  expect(view.counts).toMatchObject({ today: 2, needs: 0, upNext: 2 });
});

it("counts a sub-item's question nested under its parent's", () => {
  const parent: CanvasItem = { ...base, id: "parent", handoff: 1 };
  const child: CanvasItem = {
    ...base,
    id: "child",
    parent_id: parent.id,
    depth: 2,
    handoff: 1,
  };
  const other: CanvasItem = { ...base, id: "other", handoff: 1 };
  const view = workspaceOf([parent, child, other]);
  expect(view.groups.needs.map(({ item }) => item.id)).toEqual([
    parent.id,
    other.id,
  ]);
  expect(rowCount(view.groups.needs)).toBe(3);
  expect(flattenRows(view.groups.needs).map(({ id }) => id)).toEqual([
    parent.id,
    child.id,
    other.id,
  ]);
  expect(view.counts).toMatchObject({ today: 3, needs: 3, upNext: 0 });
});

it("says why an item needs the user when it asks no question", () => {
  const stale = {
    ...base,
    status: "active" as const,
    agent_name: "Codex",
    last_heartbeat_at: "2024-04-03T09:00:00Z",
  };
  expect(needsReason(stale, now)).toBe("Codex went quiet 3h ago: check on it");
  expect(
    needsReason({ ...stale, agent_name: null, created_by: "agent" }, now),
  ).toBe("Agent went quiet 3h ago: check on it");
  expect(needsReason({ ...stale, last_heartbeat_at: null }, now)).toBe(
    "Codex stopped reporting: check on it",
  );
  const handoff = { ...base, handoff: 1 as const, handoff_note: null };
  expect(needsReason({ ...handoff, agent_name: "claude-code" }, now)).toBe(
    "claude-code is waiting for your review",
  );
  expect(
    needsReason({ ...handoff, agent_name: null, created_by: "human" }, now),
  ).toBe("Waiting for your review");
  expect(needsReason({ ...handoff, handoff_note: "  " }, now)).not.toBeNull();
  // A question says why itself; work that doesn't need the user says nothing.
  expect(needsReason({ ...handoff, handoff_note: "Which one?" }, now)).toBe(
    null,
  );
  expect(
    needsReason({ ...stale, last_heartbeat_at: "2024-04-03T11:55:00Z" }, now),
  ).toBeNull();
  expect(needsReason(base, now)).toBeNull();
});

it("counts every hidden entry the popover lists, shown or not", () => {
  const parked: Project = {
    ...project,
    id: "parked",
    name: "Parked",
    hidden: 1,
  };
  const items: CanvasItem[] = [
    { ...base, id: "visible" },
    { ...base, id: "hidden", hidden: 1 },
    // Hidden twice over: inside a hidden project.
    { ...base, id: "in-parked", project_id: parked.id, hidden: 1 },
    // Hidden in Backlog, off today's lists.
    { ...base, id: "backlog", hidden: 1, scheduled_on: null },
    // Not counted: hidden sub-items show with their parent, and finished
    // items aren't shown anyway.
    { ...base, id: "sub", parent_id: "visible", depth: 2, hidden: 1 },
    { ...base, id: "done", hidden: 1, status: "done" },
  ];
  const view = workspaceOf(items, [project, parked]);
  expect(view.hidden).toEqual(
    hiddenEntries({
      items: byId(items),
      projects: new Map([project, parked].map((p) => [p.id, p])),
    }),
  );
  expect(view.hidden.projects.map(({ id }) => id)).toEqual(["parked"]);
  expect(view.hidden.items.map(({ id }) => id).sort()).toEqual([
    "backlog",
    "hidden",
    "in-parked",
  ]);
  expect(view.counts.hidden).toBe(
    view.hidden.projects.length + view.hidden.items.length,
  );
  // None of them is shown.
  for (const { id } of view.hidden.items)
    expect(view.visibleIds.has(id)).toBe(false);
});

it("counts the live 0.4.39 workspace: done items are done, not hidden", () => {
  // Eight Today items at priority 5, one done today and one with a single
  // done child; nine backlog items across seven projects; an empty Inbox.
  const projects: Project[] = Array.from({ length: 7 }, (_, n) => ({
    ...project,
    id: `p${n}`,
    name: `Project ${n}`,
    sort: n + 1,
  }));
  const inbox: Project = { ...project, id: "inbox", name: "Inbox", sort: 0 };
  const today: CanvasItem[] = Array.from({ length: 8 }, (_, n) => ({
    ...base,
    id: `t${n}`,
    project_id: `p${n % 7}`,
    priority: 5,
    // Five carried over from earlier days.
    scheduled_on: n < 5 ? "2024-03-20" : "2024-04-03",
  }));
  today[7] = {
    ...today[7],
    project_id: "p6",
    status: "done",
    completed_at: "2024-04-03T09:00:00Z",
  };
  const child: CanvasItem = {
    ...base,
    id: "child",
    project_id: "p0",
    parent_id: "t0",
    depth: 2,
    status: "done",
    completed_at: "2024-04-01T09:00:00Z",
  };
  const backlog: CanvasItem[] = Array.from({ length: 9 }, (_, n) => ({
    ...base,
    id: `b${n}`,
    project_id: `p${n % 7}`,
    scheduled_on: null,
  }));
  const items = [...today, child, ...backlog];
  const view = workspaceOf(items, [inbox, ...projects]);
  expect(view.counts).toMatchObject({
    today: 7,
    needs: 0,
    upNext: 7,
    done: 1,
    hidden: 0,
    rolledOver: 5,
  });
  const parts = countParts(view.counts);
  expect(
    [parts.today, parts.done, parts.hidden, parts.rolledOver]
      .filter(Boolean)
      .join(" · "),
  ).toBe("7 left today · 1 done · 5 rolled over");
  // Each number once: no "7 today: 7 up next".
  expect(Object.values(parts).join(" ")).not.toMatch(/up next/);
});

it("omits zero counts in the live 0.4.40 header: no '0 done'", () => {
  // The real workspace: seven Today items, none done, one hidden item and
  // five rolled over.
  const parts = countParts({
    today: 7,
    needs: 0,
    upNext: 7,
    done: 0,
    hidden: 1,
    rolledOver: 5,
  });
  expect(
    [parts.today, parts.done, parts.hidden, parts.rolledOver]
      .filter(Boolean)
      .join(" · "),
  ).toBe("7 left today · 1 hidden · 5 rolled over");
  expect(
    Object.values(
      countParts({
        today: 0,
        needs: 0,
        upNext: 0,
        done: 0,
        hidden: 0,
        rolledOver: 0,
      }),
    ).filter(Boolean),
  ).toEqual([]);
});

it("reads the needs count as part of what is left in the live 0.4.41 header", () => {
  // Nine left today, two of which need the person: never "2 need you · 9
  // left today", which reads as eleven.
  const parts = countParts({
    today: 9,
    needs: 2,
    upNext: 7,
    done: 0,
    hidden: 1,
    rolledOver: 5,
  });
  expect(Object.values(parts).filter(Boolean).join(" · ")).toBe(
    "9 left today (2 need you) · 1 hidden · 5 rolled over",
  );
  expect(Object.keys(parts)).not.toContain("needs");
});

describe("mentionDimming", () => {
  const items = new Map(
    [
      { id: "goal", parent_id: null },
      { id: "step", parent_id: "goal" },
      { id: "other", parent_id: null },
    ].map((item) => [item.id, item]),
  );

  it("dims every item but the named ones and the items they sit in", () => {
    expect([...mentionDimming(["step"], items)!]).toEqual(["other"]);
    expect([...mentionDimming(["other"], items)!]).toEqual(["goal", "step"]);
  });

  it("dims nothing when no named item is on screen", () => {
    expect(mentionDimming([], items)).toBeUndefined();
    expect(mentionDimming(["gone"], items)).toBeUndefined();
  });
});
