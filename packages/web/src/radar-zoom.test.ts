import { zoomIdentity } from "d3-zoom";
import { describe, expect, it } from "vitest";
import {
  bandBounds,
  bubbleRadius,
  cellPoint,
  CENTER,
  radarBoundaries,
  radarViewport,
  type Cell,
} from "./radar-geometry";
import { wrapRadarLabel } from "./radar-labels";
import {
  bubbleLimit,
  childOrbit,
  childScale,
  fitCell,
  layoutCell,
  placeLabels,
  rotatePoint,
  visibleCell,
  type Extent,
} from "./radar-zoom";

const viewport = radarViewport(800, 760, false);
const edges = radarBoundaries(0);
const cell: Cell = {
  band: "today",
  sector: 1,
  sectors: 6,
  radial: bandBounds("today", edges),
};
const box = (half: number, top: number, bottom: number): Extent => ({
  left: half,
  right: half,
  top,
  bottom,
});

it("wraps a whole title without losing any of it", () => {
  const title = "Reconcile an extraordinarilylongunbrokenidentifier today";
  const { lines } = wrapRadarLabel(title, 80, 11);
  expect(lines.length).toBeGreaterThan(2);
  expect(lines.join("").replace(/ /g, "")).toBe(title.replace(/ /g, ""));
});

it.each([0, 60, 135])(
  "fits a cell turned by %s° and finds it in view",
  (turn) => {
    const { k, transform } = fitCell(cell, turn, viewport);
    expect(k).toBeGreaterThan(3);
    expect(k).toBeLessThanOrEqual(16);
    for (const angle of [0, 0.5, 1])
      for (const radius of [0, 1]) {
        const { x, y } = rotatePoint(cellPoint(cell, { angle, radius }), turn);
        const [screenX, screenY] = transform.apply([x, y]);
        expect(screenX).toBeGreaterThanOrEqual(viewport.x);
        expect(screenX).toBeLessThanOrEqual(viewport.x + viewport.width);
        expect(screenY).toBeGreaterThanOrEqual(viewport.y);
        expect(screenY).toBeLessThanOrEqual(viewport.y + viewport.height);
      }
    expect(visibleCell(transform, turn, viewport, 6, edges)).toMatchObject({
      band: "today",
      sector: 1,
    });
  },
);

describe("the cell in view", () => {
  // The first zoom step from 1×: several cells are still in view.
  it.each([0, 60, 135, -100])(
    "is the one under the anchor on a globe turned by %s°",
    (turn) => {
      for (const band of ["today", "this-week"] as const)
        for (let sector = 0; sector < 6; sector++) {
          const aimed = {
            ...cell,
            band,
            sector,
            radial: bandBounds(band, edges),
          };
          const at = rotatePoint(
            cellPoint(aimed, { angle: 0.3, radius: 0.6 }),
            turn,
          );
          const k = 1.2;
          const zoom = zoomIdentity
            .translate(at.x * (1 - k), at.y * (1 - k))
            .scale(k);
          expect(visibleCell(zoom, turn, viewport, 6, edges, at)).toMatchObject(
            { band, sector },
          );
        }
    },
  );

  it("is in the middle of the view without an anchor on the globe", () => {
    const at = rotatePoint(cellPoint(cell, { angle: 0.5, radius: 0.6 }), 60);
    const zoom = zoomIdentity
      .translate(CENTER.x - at.x * 2, CENTER.y - at.y * 2)
      .scale(2);
    for (const anchor of [null, { x: viewport.x - 50, y: CENTER.y }])
      expect(visibleCell(zoom, 60, viewport, 6, edges, anchor)).toMatchObject({
        band: "today",
        sector: 1,
      });
  });
});

describe("layoutCell", () => {
  const entries = Array.from({ length: 12 }, (_, index) => ({
    id: `item-${index}`,
    priority: 1 + (index % 10),
    position: { angle: 0.5, radius: 0.6 },
  }));
  const fit = fitCell(cell, 30, viewport).k;
  const extentFor = (_: string, radius: number, width: number) =>
    box(Math.max(radius, width / 2), radius + 9, radius + 45);

  it("keeps items and their details apart inside the cell", () => {
    const layout = layoutCell(
      entries,
      cell,
      30,
      viewport.scale,
      fit * 0.75,
      extentFor,
    )!;
    expect(layout.items.size).toBe(entries.length);
    const pixels = layout.scale * viewport.scale;
    const placed = [...layout.items.values()].map(
      ({ position, radius, extent }) => ({
        point: rotatePoint(cellPoint(cell, position), 30),
        distance: Math.hypot(
          cellPoint(cell, position).x - CENTER.x,
          cellPoint(cell, position).y - CENTER.y,
        ),
        radius,
        extent,
      }),
    );
    for (const [index, a] of placed.entries()) {
      expect(a.distance * pixels + a.radius).toBeLessThanOrEqual(
        cell.radial!.outer * pixels,
      );
      for (const b of placed.slice(index + 1)) {
        const dx = Math.abs(a.point.x - b.point.x) * pixels;
        const dy = Math.abs(a.point.y - b.point.y) * pixels;
        const [upper, lower] = a.point.y < b.point.y ? [a, b] : [b, a];
        expect(
          dx >= a.extent.left + b.extent.right ||
            dy >= upper.extent.bottom + lower.extent.top,
        ).toBe(true);
      }
    }
    for (const { radius } of layout.items.values())
      expect(radius).toBeLessThanOrEqual(
        bubbleRadius(10) * viewport.scale * 1.4 + 1e-9,
      );
  });

  it("gives up on more items than the cap can hold", () => {
    const crowd = Array.from({ length: 400 }, (_, index) => ({
      ...entries[0],
      id: String(index),
    }));
    expect(
      layoutCell(crowd, cell, 0, 0.2, 12, () => box(90, 60, 90)),
    ).toBeNull();
  });
});

it("caps a bubble’s screen size", () => {
  expect(bubbleLimit(5, 8) * 8).toBeCloseTo(bubbleRadius(5) * 1.4);
});

it("moves labels out of each other’s way", () => {
  const request = (id: string, x: number) => ({
    id,
    point: { x, y: 0 },
    extent: box(10, 10, 10),
    width: 100,
    height: 24,
    priority: 5,
  });
  const placed = placeLabels([request("a", 0), request("b", 60)]);
  expect(placed.get("a")!.y).toBeGreaterThan(0);
  const a = placed.get("a")!;
  const b = placed.get("b")!;
  expect(Math.abs(60 + b.x - a.x) >= 100 || Math.abs(b.y - a.y) >= 24).toBe(
    true,
  );
});

it("leaves an optional label out when nothing is free", () => {
  const request = (id: string, optional: boolean, x = 0) => ({
    id,
    point: { x, y: 0 },
    extent: box(10, 10, 10),
    width: 400,
    height: 400,
    priority: 5,
    optional,
  });
  const crowd = [0, 4, 8, 12, 16, 20, 24, 28, 32, 36];
  const placed = placeLabels([
    request("a", true),
    ...crowd.map((x) => request(`crowd-${x}`, false, x)),
  ]);
  expect(placed.has("a")).toBe(false);
  expect(placed.size).toBe(crowd.length);
});

describe("children", () => {
  const child = box(46, 20, 44);

  it.each([1, 4, 9, 20])("sets %s children apart above the parent", (count) => {
    const parent = box(80, 50, 110);
    const { offsets, extent } = childOrbit(
      parent,
      Array.from({ length: count }, () => child),
    );
    expect(offsets).toHaveLength(count);
    for (const [index, a] of offsets.entries()) {
      expect(a.y).toBeLessThanOrEqual(1e-9);
      expect(extent.top).toBeGreaterThanOrEqual(child.top - a.y - 1e-9);
      for (const b of offsets.slice(index + 1))
        expect(
          Math.abs(a.x - b.x) >= 92 - 1e-6 || Math.abs(a.y - b.y) >= 64 - 1e-6,
        ).toBe(true);
    }
  });

  it("wait for the zoom that clears the next item, within the cap", () => {
    const extent = box(150, 150, 60);
    const near = [{ point: { x: 40, y: 0 }, extent: box(60, 50, 50) }];
    const at = { x: 0, y: 0 };
    expect(childScale(at, extent, [], 1, 3)).toBe(3);
    expect(childScale(at, extent, near, 1, 3)).toBeCloseTo(210 / 40);
    expect(
      childScale(at, extent, [{ ...near[0], point: { x: 1, y: 0 } }], 1, 3),
    ).toBe(16);
  });
});
