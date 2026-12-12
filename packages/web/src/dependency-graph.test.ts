import { expect, it } from "vitest";
import type { CanvasItem } from "@heedwork/core";
import {
  blockerCounts,
  CARD_HEIGHT,
  layoutDependencies,
  scopeChain,
  scopeDependencies,
} from "./dependency-graph";
import { child, goal, tomorrow } from "./workspace-fixtures";

function itemMap(...items: CanvasItem[]) {
  return new Map(items.map((item) => [item.id, item]));
}

function edge(blocked_by_id: string, item_id: string) {
  return { item_id, blocked_by_id };
}

it("includes nested descendants and direct external neighbors in both directions", () => {
  const nested = { ...child, id: "nested", parent_id: child.id, depth: 3 };
  const upstream = { ...goal, id: "upstream" };
  const downstream = { ...goal, id: "downstream" };
  const unrelated = { ...goal, id: "unrelated" };
  const hidden = { ...goal, id: "hidden", hidden: 1 as const };
  const outsideEdges = [
    edge(upstream.id, nested.id),
    edge(child.id, downstream.id),
  ];
  const items = itemMap(
    goal,
    child,
    nested,
    upstream,
    downstream,
    unrelated,
    hidden,
  );
  const visible = itemMap(goal, child, nested, upstream, downstream, unrelated);
  const scoped = scopeDependencies(goal.id, items, visible, [
    ...outsideEdges,
    edge(unrelated.id, upstream.id),
    edge(unrelated.id, downstream.id),
    edge(hidden.id, downstream.id),
    edge(upstream.id, downstream.id),
    edge(hidden.id, child.id),
    edge(child.id, "archived"),
  ]);

  expect(scoped.descendants).toEqual(new Set([child.id, nested.id]));
  expect(new Set(scoped.nodes.keys())).toEqual(
    new Set([child.id, nested.id, upstream.id, downstream.id]),
  );
  expect(scoped.edges).toEqual(outsideEdges);
  expect(scoped.otherNeeds).toEqual(
    new Map([
      [upstream.id, [unrelated.id]],
      [downstream.id, [unrelated.id]],
    ]),
  );
});

it("uses the longest path for layers and reserves waypoints for edges that skip layers", () => {
  const complete = { ...child, id: "complete", status: "done" as const };
  const nodes = itemMap(goal, child, tomorrow, complete);
  const shortcut = edge(complete.id, tomorrow.id);
  const layout = layoutDependencies(nodes, [
    edge(complete.id, goal.id),
    edge(goal.id, child.id),
    edge(child.id, tomorrow.id),
    shortcut,
  ]);

  expect(
    [complete.id, goal.id, child.id, tomorrow.id].map(
      (id) => layout.positions.get(id)?.layer,
    ),
  ).toEqual([0, 1, 2, 3]);
  const route = layout.routes.find(({ edge }) => edge === shortcut)!;
  expect(route.waypoints.map(({ layer }) => layer)).toEqual([0, 1, 2, 3]);
  expect(route.waypoints[1].y).not.toBe(layout.positions.get(goal.id)?.y);
  expect(route.waypoints[2].y).not.toBe(layout.positions.get(child.id)?.y);
});

it("aligns connected pairs across layers to reduce crossings", () => {
  const nodes = itemMap(
    ...["A", "B", "C", "D"].map((id) => ({ ...child, id, title: id })),
  );
  const { positions } = layoutDependencies(nodes, [
    edge("A", "D"),
    edge("B", "C"),
  ]);

  expect(positions.get("D")?.y).toBe(positions.get("A")?.y);
  expect(positions.get("C")?.y).toBe(positions.get("B")?.y);
});

it("counts each unfinished downstream item once and stops at completed work", () => {
  const nodes = itemMap(
    ...["source", "left", "right", "shared", "queued"].map((id) => ({
      ...child,
      id,
    })),
    { ...child, id: "done", status: "done" },
  );
  const counts = blockerCounts(nodes, [
    edge("source", "left"),
    edge("source", "right"),
    edge("left", "shared"),
    edge("right", "shared"),
    edge("source", "done"),
    edge("done", "queued"),
  ]);

  expect(counts).toEqual(
    new Map([
      ["source", 3],
      ["left", 1],
      ["right", 1],
    ]),
  );
});

it("scopes an item's chain upstream and downstream, across projects", () => {
  const [a, b, c, d, side, other] = ["a", "b", "c", "d", "side", "other"].map(
    (id, index) => ({ ...goal, id, project_id: `project-${index % 3}` }),
  );
  // a → b → c → d, with side also feeding c and other unrelated.
  const edges = [
    edge(a.id, b.id),
    edge(b.id, c.id),
    edge(c.id, d.id),
    edge(side.id, c.id),
  ];
  const chain = scopeChain(b.id, itemMap(a, b, c, d, side, other), edges);
  expect([...chain.nodes.keys()].sort()).toEqual(["a", "b", "c", "d"]);
  // Another prerequisite of a downstream item is not part of b's chain.
  expect(chain.edges).toEqual([
    edge(a.id, b.id),
    edge(b.id, c.id),
    edge(c.id, d.id),
  ]);
  expect(scopeChain("missing", itemMap(a), edges).nodes.size).toBe(0);
});

it("counts only visible unfinished side prerequisites without expanding the chain", () => {
  const [a, b, c, side, done, cancelled] = [
    "a",
    "b",
    "c",
    "side",
    "done",
    "cancelled",
  ].map((id) => ({ ...goal, id }));
  const nodes = itemMap(
    a,
    b,
    c,
    side,
    { ...done, status: "done" },
    { ...cancelled, status: "cancelled" },
  );
  const graph = scopeChain(a.id, nodes, [
    edge(a.id, b.id),
    edge(b.id, c.id),
    edge(side.id, b.id),
    edge("hidden", b.id),
    edge(done.id, b.id),
    edge(cancelled.id, b.id),
  ]);
  expect(graph.otherNeeds).toEqual(new Map([[b.id, [side.id]]]));
  expect(graph.nodes.has(side.id)).toBe(false);
});

it("stacks every narrow graph layer without overlapping siblings or widening the canvas", () => {
  const nodes = itemMap(goal, child, tomorrow);
  const graph = layoutDependencies(
    nodes,
    [edge(goal.id, tomorrow.id), edge(child.id, tomorrow.id)],
    true,
  );
  const target = graph.positions.get(tomorrow.id)!;
  expect(graph.width).toBeLessThan(320);
  const ys = [...graph.positions.values()]
    .map((point) => point.y)
    .sort((a, b) => a - b);
  expect(ys.at(-1)).toBe(target.y);
  expect(ys[1] - ys[0]).toBeGreaterThan(CARD_HEIGHT);
  expect(ys[2] - ys[1]).toBeGreaterThan(CARD_HEIGHT);
});
