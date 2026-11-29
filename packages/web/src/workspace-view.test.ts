import { expect, it } from "vitest";
import type { CanvasItem, Dependency } from "@heedwork/core";
import { dependencyNotes, selectWorkspace } from "./workspace-view";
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
  // The child nests under the parent, so only one Ready root row.
  expect(view.groups.ready).toHaveLength(1);
  expect(view.groups.ready[0].children.map(({ item }) => item.id)).toEqual([
    child.id,
  ]);
  expect(view.sentence.attention).toContain("Two things are ready.");
});
