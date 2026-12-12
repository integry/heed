import { describe, expect, it } from "vitest";
import { radarBandsFor } from "@heedwork/core";
import { demoGoal, demoProjects, radarDemoItems } from "./radar-test-data.mjs";
import {
  cellPoint,
  CENTER,
  layoutRadar,
  radarViewport,
  type Position,
} from "./radar-geometry";
import { holdsLayout, packingCell, seedFromPacking } from "./radar-layout-hold";
import { goal, now } from "./workspace-fixtures";

describe("holdsLayout", () => {
  it("keeps the packing through a reply opening, not a much smaller chart", () => {
    const desktop = { width: 900, height: 640 };
    // A reply under the radar takes some of its height.
    expect(holdsLayout(desktop, { width: 900, height: 470 })).toBe(true);
    expect(holdsLayout({ width: 900, height: 470 }, desktop)).toBe(true);
    // Only the longer side changed: the radar's scale did not.
    expect(holdsLayout(desktop, { width: 700, height: 640 })).toBe(true);
    expect(holdsLayout(desktop, { width: 390, height: 320 })).toBe(false);
  });
});

describe("seedFromPacking", () => {
  const entry = (
    id: string,
    band: string,
    project_id: string,
  ): {
    id: string;
    position?: Position;
    cell: { band: string };
    item: { project_id: string };
  } => ({ id, cell: { band }, item: { project_id } });
  it("starts each bubble at its last place while it stays in its cell", () => {
    const a = entry("a", "today", "work");
    const stored = {
      ...entry("b", "today", "work"),
      position: { angle: 0.1, radius: 0.1 },
    };
    const moved = entry("c", "later", "work");
    const previous = new Map([
      ["a", { position: { angle: 0.4, radius: 0.6 }, cell: packingCell(a) }],
      ["b", { position: { angle: 0.9, radius: 0.9 }, cell: "today:work" }],
      ["c", { position: { angle: 0.2, radius: 0.2 }, cell: "today:work" }],
    ]);
    const [seededA, seededB, seededC] = seedFromPacking(
      [a, stored, moved],
      previous,
    );
    expect(seededA.position).toEqual({ angle: 0.4, radius: 0.6 });
    expect(seededA).toHaveProperty("seeded", true);
    expect(seededB).not.toHaveProperty("seeded");
    // A stored place is the person's: it stays.
    expect(seededB.position).toEqual(stored.position);
    // Moved to another ring: packed afresh there.
    expect(seededC).toBe(moved);
  });
});

/** The demo workspace's overview, as `layoutRadar` takes it. */
function demoNodes() {
  const names = {
    inbox: "Inbox",
    engineering: "Engineering",
    product: "Product",
    customer: "Customer Success",
  };
  const items = [
    ["reliability", demoGoal] as const,
    ...radarDemoItems(false, names),
  ].map(([id, [project, title, priority, ring]]) => ({
    ...goal,
    id: `radar-demo-${id}`,
    project_id: project,
    title,
    priority,
    scheduled_on: ["2024-04-03", "2024-04-04", "2024-04-17", null][ring],
  }));
  const bands = radarBandsFor(
    items,
    new Map(items.map((item) => [item.id, item])),
    now,
    "UTC",
  );
  return items.map((item) => ({
    id: item.id,
    priority: item.priority,
    item,
    cell: {
      band: bands.get(item.id)!,
      sectors: demoProjects.length,
      sector: demoProjects.indexOf(item.project_id),
    },
  }));
}

describe("the overview at two sizes", () => {
  it("keeps every bubble's angular order and place in its cell", () => {
    const nodes = demoNodes();
    const pack = (
      height: number,
      previous?: ReadonlyMap<string, { position: Position; cell: string }>,
    ) => {
      const { scale } = radarViewport(800, height, false);
      const { placements } = layoutRadar(
        seedFromPacking(nodes, previous),
        scale,
      );
      return new Map(
        nodes.map((node) => [
          node.id,
          {
            position: placements.get(node.id)!.position,
            cell: packingCell(node),
          },
        ]),
      );
    };
    // The full chart, then a reply opening under it, then the reply closing.
    const full = pack(655);
    const open = pack(480, full);
    const closed = pack(655, open);
    /** Each cell's bubbles in clockwise order around the centre. */
    const order = (packing: typeof full) => {
      const cells = new Map<string, { id: string; angle: number }[]>();
      for (const node of nodes) {
        const point = cellPoint(node.cell, packing.get(node.id)!.position);
        const angle = Math.atan2(point.y - CENTER.y, point.x - CENTER.x);
        const key = packingCell(node);
        cells.set(key, [...(cells.get(key) ?? []), { id: node.id, angle }]);
      }
      return [...cells.values()].map((bubbles) =>
        bubbles.sort((a, b) => a.angle - b.angle).map(({ id }) => id),
      );
    };
    expect(order(open)).toEqual(order(full));
    expect(order(closed)).toEqual(order(full));
    // Each bubble keeps about its place in its cell.
    for (const node of nodes) {
      const before = full.get(node.id)!.position;
      for (const packing of [open, closed]) {
        const after = packing.get(node.id)!.position;
        expect(Math.abs(after.angle - before.angle)).toBeLessThan(0.15);
        expect(Math.abs(after.radius - before.radius)).toBeLessThan(0.25);
      }
    }
  });
});
