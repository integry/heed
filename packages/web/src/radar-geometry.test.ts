import { expect, it } from "vitest";
import { demoGoal, demoProjects, radarDemoItems } from "./radar-test-data.mjs";
import { radarBandsFor } from "@heedwork/core";
import {
  badgeCircle,
  bandBounds,
  bubbleRadius,
  cellPoint,
  cellPosition,
  CENTER,
  GOAL_RADIUS,
  layoutGoal,
  layoutRadar,
  polar,
  overlapsRingLabel,
  priorityForRadius,
  RADAR_BAND_SHARES,
  RADAR_BANDS,
  RADAR_RADIUS,
  radarBoundaries,
  radarDrop,
  radarVisibility,
  radarViewport,
  readRadarPosition,
  seedPosition,
  labelBox,
  RADAR_CLEARANCE,
  RADAR_EMPTY_BAND_SHARE,
  ringLabel,
  sliceEdges,
  sliceMiddle,
  sliceWeight,
  snapStart,
  targetCell,
  tierRadius,
  type Cell,
  type LabelSize,
} from "./radar-geometry";
import {
  circleGap,
  circleRectGap,
  rectGap,
  type Circle,
  type Rect,
} from "./radar-packing";
import { goal, now } from "./workspace-fixtures";

it("keeps stored fractions when an existing radar position has only one coordinate", () => {
  expect(readRadarPosition('{"radar":{"radius":0.5}}', "goal")).toEqual({
    angle: seedPosition("goal").angle,
    radius: 0.5,
  });
  expect(readRadarPosition("{}", "goal")).toBeUndefined();
});

it("round-trips polar cell positions through every ring and sector", () => {
  for (const band of RADAR_BANDS) {
    for (let sector = 0; sector < 4; sector++) {
      const cell = { band, sector, sectors: 4 };
      const point = cellPoint(cell, { angle: 0.35, radius: 0.68 });
      expect(targetCell(point, 4)).toEqual(cell);
      expect(cellPosition(cell, point).angle).toBeCloseTo(0.35);
      expect(cellPosition(cell, point).radius).toBeCloseTo(0.68);
    }
  }
  expect(targetCell(polar(0, 400), 4)).toBeNull();
});

it("normalises globe widths and keeps all bands hittable throughout a turn", () => {
  for (const focus of [0, 0.5, 1, 1.5, 2, 2.5, 3]) {
    const edges = radarBoundaries(focus);
    expect(edges[0]).toBe(0);
    expect(edges[4]).toBe(RADAR_RADIUS);
    const weightedWidths = RADAR_BANDS.map((band, index) => {
      const radial = bandBounds(band, edges);
      const width = radial.outer - radial.inner;
      expect(width).toBeGreaterThan(0);
      const position = { angle: 0.3, radius: 0.7 };
      const cell = { band, radial, sector: 2, sectors: 4 };
      const point = cellPoint(cell, position);
      expect(targetCell(point, 4, edges)).toEqual(cell);
      expect(cellPosition(cell, point).radius).toBeCloseTo(position.radius);
      // The base shares, widened by the depth curve around the focus.
      const depth = (from: number) =>
        1 / (1 + 0.96 * Math.abs(index - from) ** 1.15);
      return width / ((RADAR_BAND_SHARES[index] * depth(focus)) / depth(0));
    });
    for (const width of weightedWidths)
      expect(width).toBeCloseTo(weightedWidths[0]);
  }
  expect(radarVisibility(0, 0)).toBe(1);
  expect(radarVisibility(0, 0.5)).toBeCloseTo(0.89);
  expect(radarVisibility(3, 0)).toBeCloseTo(0.67);
});

it("maps drops to the first day of a ring in the workspace timezone and moves top-level projects", () => {
  const projects = ["inbox", "work"];
  const source = { band: "today", project: "inbox", topLevel: true } as const;
  const drop = (band: Cell["band"]) =>
    radarDrop(
      cellPoint({ band, sector: 1, sectors: 2 }, { angle: 0.3, radius: 0.5 }),
      projects,
      source,
      now,
      "Pacific/Honolulu",
    );
  expect(drop("today")).toMatchObject({
    scheduled_on: undefined,
    project: "work",
  });
  expect(drop("this-week")).toMatchObject({
    scheduled_on: "2024-04-04",
    project: "work",
  });
  expect(drop("later")).toMatchObject({
    band: "later",
    scheduled_on: "2024-04-08",
  });
  expect(drop("backlog")).toMatchObject({ scheduled_on: null });
  const point = cellPoint(
    { band: "today", sector: 1, sectors: 2 },
    { angle: 0.3, radius: 0.5 },
  );
  expect(
    radarDrop(point, projects, { ...source, topLevel: false }, now, "UTC"),
  ).toBeNull();
  expect(
    radarDrop(
      point,
      projects,
      { ...source, project: "work", topLevel: false },
      now,
      "UTC",
    ),
  ).toMatchObject({ scheduled_on: undefined, project: undefined });
});

it("resolves radii to a whole priority between 1 and 10", () => {
  for (let priority = 1; priority <= 10; priority++) {
    expect(priorityForRadius(bubbleRadius(priority))).toBe(priority);
  }
  expect(priorityForRadius(-30)).toBe(1);
  expect(priorityForRadius(200)).toBe(10);
});

it("places automatic bubbles deterministically in their cell and pins stored positions", () => {
  const cell: Cell = { band: "later", sector: 3, sectors: 4 };
  const position = { angle: 0.3, radius: 0.5 };
  const nodes = [
    { id: "fixed", cell, priority: 8, position },
    ...Array.from({ length: 8 }, (_, i) => ({
      id: `auto-${i}`,
      cell,
      priority: 5,
    })),
  ];
  const { placements: result } = layoutRadar(nodes);
  expect(layoutRadar([...nodes].reverse()).placements).toEqual(result);
  expect(result.get("fixed")?.position).toEqual(position);
  for (const placement of result.values()) {
    expect(targetCell(cellPoint(cell, placement.position), 4)).toEqual(cell);
  }
  expect(
    new Set(
      [...result.values()].map(({ position }) => JSON.stringify(position)),
    ).size,
  ).toBe(nodes.length);
  expect(layoutGoal(nodes)).toEqual(layoutGoal([...nodes].reverse()));
});

it.each([false, true])(
  "packs the radar demo at desktop and phone sizes (dense = %s)",
  (dense) => {
    const projectNames = {
      inbox: "Inbox",
      engineering: "Engineering",
      product: "Product",
      customer: "Customer Success",
    };
    const demo = [
      ["reliability", demoGoal] as const,
      ...radarDemoItems(dense, projectNames),
    ];
    const items = demo.map(
      ([id, [project, title, priority, ring, options]]) => ({
        ...goal,
        id: `radar-demo-${id}`,
        project_id: project,
        title,
        priority,
        scheduled_on: ["2024-04-03", "2024-04-04", "2024-04-17", null][ring],
        status: options?.status ?? ("queued" as const),
        time_type: options?.time_type ?? ("flexible" as const),
        time_at: options?.time ? `2024-04-03T${options.time}:00.000Z` : null,
      }),
    );
    const itemMap = new Map(items.map((item) => [item.id, item]));
    const bands = radarBandsFor(items, itemMap, now, "UTC");
    const nodes = items.map(({ id, project_id, priority }) => ({
      id,
      priority,
      cell: {
        band: bands.get(id)!,
        sectors: demoProjects.length,
        sector: demoProjects.indexOf(project_id),
      },
    }));
    for (const [width, height] of [
      [800, 655],
      [360, 545],
      [390, 545],
      [410, 715],
    ]) {
      const { scale } = radarViewport(width, height, false);
      expect(2 * RADAR_RADIUS * scale).toBeCloseTo(
        Math.min(width, height) - 50,
      );
      const layout = layoutRadar(nodes, scale);
      expect(layout.placements.size).toBe(dense ? 300 : 17);
      // Today's ring label always fits; a crowded cell may push others out.
      if (!dense) expect(layout.visibleBands).toContain("today");
      expect(layoutRadar([...nodes].reverse(), scale)).toEqual(layout);
      const bubbles = nodes.map(({ id, cell, priority }) => {
        const placement = layout.placements.get(id)!;
        const point = cellPoint(cell, placement.position);
        const radius = bubbleRadius(priority) * placement.scale;
        expect(targetCell(point, demoProjects.length)).toEqual(cell);
        expect(
          Math.hypot(point.x - CENTER.x, point.y - CENTER.y) + radius,
        ).toBeLessThanOrEqual(RADAR_RADIUS);
        expect(
          overlapsRingLabel(point, radius, scale, layout.visibleBands),
        ).toBe(false);
        return { id, point, radius };
      });
      for (const [i, bubble] of bubbles.entries()) {
        for (const other of bubbles.slice(i + 1)) {
          if (
            Math.hypot(
              bubble.point.x - other.point.x,
              bubble.point.y - other.point.y,
            ) <
            bubble.radius + other.radius
          ) {
            throw Error(`${bubble.id} overlaps ${other.id} at ${width}px`);
          }
        }
      }
    }
  },
);

it("makes the largest priority three times the smallest", () => {
  expect(bubbleRadius(10)).toBe(3 * bubbleRadius(1));
});

it("packs colliding manual positions around the stored anchor", () => {
  const cell: Cell = { band: "later", sector: 1, sectors: 4 };
  const position = { angle: 0.45, radius: 0.5 };
  const { placements } = layoutRadar([
    { id: "a", priority: 10, cell, position },
    { id: "b", priority: 10, cell, position },
  ]);
  expect(placements.get("a")?.position).toEqual(position);
  expect(placements.get("b")?.position).not.toEqual(position);
});

it.each([
  // On a short phone the thin bands are strips without ring labels.
  [16, 280, ["today"]],
  [2048, 225, []],
] as const)(
  "packs colliding items in a narrow cell with %i projects",
  (sectors, height, expectedBands) => {
    const cell: Cell = { band: "this-week", sector: 0, sectors };
    const position = { angle: 0.5, radius: 0.5 };
    const items = ["a", "b"].map((id) => ({
      id,
      priority: 10,
      cell,
      position,
    }));
    const { scale } = radarViewport(360, height, false);
    const layout = layoutRadar(items, scale);
    expect(layoutRadar([...items].reverse(), scale)).toEqual(layout);
    expect(layout.visibleBands).toEqual(expectedBands);
    const [a, b] = items.map(({ id, priority }) => {
      const placement = layout.placements.get(id)!;
      const point = cellPoint(cell, placement.position);
      const radius = bubbleRadius(priority) * placement.scale;
      expect(radius).toBeGreaterThan(0);
      expect(targetCell(point, sectors)).toEqual(cell);
      expect(overlapsRingLabel(point, radius, scale, layout.visibleBands)).toBe(
        false,
      );
      return { point, radius };
    });
    expect(
      Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y),
    ).toBeGreaterThanOrEqual(a.radius + b.radius);
  },
);

it("snaps a new item's placeholder so a default bubble fits inside its cell", () => {
  const size = bubbleRadius(5);
  const cell: Cell = { band: "this-week", sector: 2, sectors: 5 };
  const band = bandBounds("this-week");
  const inside = cellPoint(cell, { angle: 0.5, radius: 0.5 });
  expect(snapStart(inside, cell)).toEqual({ point: inside, radius: size });

  // Points at the ring and sector edges move inwards until the bubble fits.
  for (const position of [
    { angle: 0, radius: 0 },
    { angle: 1, radius: 1 },
    { angle: 0.02, radius: 0.5 },
  ]) {
    const { point, radius } = snapStart(cellPoint(cell, position), cell);
    const from = Math.hypot(point.x - CENTER.x, point.y - CENTER.y);
    expect(radius).toBe(size);
    expect(from - radius).toBeGreaterThanOrEqual(band.inner - 1e-9);
    expect(from + radius).toBeLessThanOrEqual(band.outer + 1e-9);
    const angle = cellPosition(cell, point).angle;
    const edge = Math.min(angle, 1 - angle) * ((2 * Math.PI) / 5) * from;
    expect(edge).toBeGreaterThanOrEqual(radius - 1e-6);
  }

  // A thin wedge at the centre takes a smaller bubble that still fits.
  const wedge: Cell = { band: "today", sector: 0, sectors: 48 };
  const { point, radius } = snapStart(CENTER, wedge);
  const from = Math.hypot(point.x - CENTER.x, point.y - CENTER.y);
  expect(radius).toBeLessThan(size);
  expect(from * Math.sin(Math.PI / 48)).toBeGreaterThanOrEqual(radius - 1e-6);
  expect(from + radius).toBeLessThanOrEqual(bandBounds("today").outer + 1e-6);

  // Inside an item the bubble stays within the item's circle.
  const outside = { x: CENTER.x + 400, y: CENTER.y };
  expect(snapStart(outside, null)).toEqual({
    point: { x: CENTER.x + GOAL_RADIUS - size, y: CENTER.y },
    radius: size,
  });
});

it("gives Today about 60% of the radius and shrinks an empty band to a strip", () => {
  const width = (edges: readonly number[], index: number) =>
    edges[index + 1] - edges[index];
  const all = radarBoundaries(0);
  expect(all[1] / RADAR_RADIUS).toBeCloseTo(0.6);
  RADAR_BAND_SHARES.forEach((share, index) =>
    expect(width(all, index) / RADAR_RADIUS).toBeCloseTo(share),
  );
  // Nothing This week: it shrinks to a strip and the others share the rest.
  const strip = radarBoundaries(0, [true, false, true, true]);
  const total = 0.6 + RADAR_EMPTY_BAND_SHARE + 0.12 + 0.13;
  expect(width(strip, 1) / RADAR_RADIUS).toBeCloseTo(
    RADAR_EMPTY_BAND_SHARE / total,
  );
  expect(strip[1] / RADAR_RADIUS).toBeCloseTo(0.6 / total);
  // A strip is too thin on screen to carry its ring label.
  expect(ringLabel("this-week", strip, 0.8).fits).toBe(false);
  expect(ringLabel("this-week", all, 0.8).fits).toBe(true);
  // Focus still widens a band on top of these base radii.
  expect(width(radarBoundaries(1), 1)).toBeGreaterThan(width(all, 1));
  expect(radarBoundaries(1)[1]).toBeLessThan(all[1]);
  expect(radarBoundaries(3)[4]).toBe(RADAR_RADIUS);
});

it("widens slices with their Today load and centres the first on twelve o'clock", () => {
  expect(sliceWeight(0)).toBe(1);
  expect(sliceWeight(3)).toBeCloseTo(3.7);
  const weights = [0, 3, 1, 0].map(sliceWeight);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const edges = sliceEdges(4, weights);
  weights.forEach((weight, sector) =>
    expect(edges[sector + 1] - edges[sector]).toBeCloseTo(
      (2 * Math.PI * weight) / total,
    ),
  );
  expect(edges[4] - edges[0]).toBeCloseTo(2 * Math.PI);
  // The busy slice takes the clicks over its wider span.
  const busy = cellPoint(
    { band: "today", sector: 1, sectors: 4, weights },
    { angle: 0.9, radius: 0.5 },
  );
  expect(targetCell(busy, 4, undefined, weights)?.sector).toBe(1);
  expect(targetCell(busy, 4)?.sector).not.toBe(1);

  for (const shares of [[1], [1, 1], [1, 1, 1], [3.7, 1, 1.9], weights]) {
    const sectors = shares.length;
    const middle = sliceMiddle(0, sectors, shares);
    expect(Math.cos(middle)).toBeCloseTo(0);
    expect(Math.sin(middle)).toBeCloseTo(-1);
    // The upward axis is never along a divider.
    if (sectors > 1)
      for (const edge of sliceEdges(sectors, shares)) {
        const fromTop = Math.abs(
          Math.atan2(
            Math.sin(edge + Math.PI / 2),
            Math.cos(edge + Math.PI / 2),
          ),
        );
        expect(fromTop).toBeGreaterThan(0.1);
      }
    expect(
      targetCell({ x: CENTER.x, y: CENTER.y - 50 }, sectors, undefined, shares)
        ?.sector,
    ).toBe(0);
  }
});

it("sizes bubbles in three rigid tiers, larger in Today", () => {
  expect([1, 3, 4, 6, 7, 10].map((p) => tierRadius(p, "today"))).toEqual([
    11, 11, 16, 16, 23, 23,
  ]);
  expect([1, 3, 4, 6, 7, 10].map((p) => tierRadius(p, "later"))).toEqual([
    8, 8, 10, 10, 13, 13,
  ]);
});

/** Rebuilds what the packer placed, in scene units, as drawn at rest. */
/** Every corner of a label box inside its band, never across into another. */
function expectInBand(rect: Rect, band: (typeof RADAR_BANDS)[number]) {
  const { inner, outer } = bandBounds(band);
  const eps = 1e-6;
  for (const x of [rect.left, rect.right])
    for (const y of [rect.top, rect.bottom])
      expect(Math.hypot(x - CENTER.x, y - CENTER.y)).toBeLessThanOrEqual(
        outer + eps,
      );
  // The box's nearest point to the centre stays outside the band's inner edge.
  const nearX = Math.min(Math.max(CENTER.x, rect.left), rect.right);
  const nearY = Math.min(Math.max(CENTER.y, rect.top), rect.bottom);
  expect(Math.hypot(nearX - CENTER.x, nearY - CENTER.y)).toBeGreaterThanOrEqual(
    inner - eps,
  );
}

/** An outer-ring label sits beside its bubble, on the side away from the axis. */
function expectOutward(item: ReturnType<typeof drawn>[number]) {
  for (const rect of item.rects) {
    if (item.point.x >= CENTER.x) {
      expect(item.placement.label!.side).toBe("right");
      expect(rect.left).toBeGreaterThan(item.point.x + item.radius);
    } else {
      expect(item.placement.label!.side).toBe("left");
      expect(rect.right).toBeLessThan(item.point.x - item.radius);
    }
  }
}

function drawn(
  items: readonly {
    id: string;
    priority: number;
    cell: Cell;
    label?: Record<"full" | "short" | "tight", LabelSize>;
    badge?: boolean;
  }[],
  layout: ReturnType<typeof layoutRadar>,
  scale: number,
  edges = radarBoundaries(0),
) {
  return items.map((item) => {
    const placement = layout.placements.get(item.id)!;
    const cell = { ...item.cell, radial: bandBounds(item.cell.band, edges) };
    const point = cellPoint(cell, placement.position);
    const radius = bubbleRadius(item.priority) * placement.scale;
    const circles: Circle[] = [{ ...point, r: radius }];
    if (item.badge) circles.push(badgeCircle(point, radius, 1 / scale));
    const rects: Rect[] =
      placement.label && item.label
        ? [
            labelBox(
              point,
              radius,
              item.label[placement.label.variant],
              placement.label.side,
              1 / scale,
            ),
          ]
        : [];
    return { id: item.id, cell, point, radius, circles, rects, placement };
  });
}

it("keeps labels clear of every other bubble and label in a crowded slice", () => {
  const scale = 0.8;
  const unit = 1 / scale;
  // Fifteen Today items in one project, which widens its slice.
  const weights = [0, 15, 0].map(sliceWeight);
  const titles = [
    [118, 28],
    [96, 28],
    [64, 14],
    [120, 28],
    [80, 14],
  ] as const;
  const items = Array.from({ length: 15 }, (_, index) => {
    const [width, height] = titles[index % titles.length];
    return {
      id: `crowded-${index}`,
      priority: (index % 10) + 1,
      cell: { band: "today" as const, sector: 1, sectors: 3, weights },
      label: {
        full: { width, height },
        short: { width, height: 14 },
        tight: { width: Math.min(width, 64), height: 14 },
      },
      badge: index % 3 === 0,
    };
  });
  const layout = layoutRadar(items, scale);
  expect(layoutRadar([...items].reverse(), scale)).toEqual(layout);
  const placed = drawn(items, layout, scale);
  // The packer keeps labels: most items show one.
  expect(placed.filter(({ rects }) => rects.length).length).toBeGreaterThan(10);
  const eps = 1e-6;
  for (const [index, item] of placed.entries()) {
    // Every bubble stays in its band and slice; its label in the circle.
    const { inner, outer, start, span } = {
      ...bandBounds("today"),
      ...(() => {
        const edges = sliceEdges(3, weights);
        return { start: edges[1], span: edges[2] - edges[1] };
      })(),
    };
    const distance = Math.hypot(
      item.point.x - CENTER.x,
      item.point.y - CENTER.y,
    );
    expect(distance + item.radius).toBeLessThanOrEqual(outer + eps);
    expect(distance - item.radius).toBeGreaterThanOrEqual(inner - eps);
    for (const rect of item.rects) {
      expect(item.placement.label!.side).toBe("below");
      expectInBand(rect, "today");
      for (const [x, y] of [
        [rect.left, rect.top],
        [rect.right, rect.top],
        [rect.left, rect.bottom],
        [rect.right, rect.bottom],
      ]) {
        expect(Math.hypot(x - CENTER.x, y - CENTER.y)).toBeLessThanOrEqual(
          RADAR_RADIUS + eps,
        );
        const angle =
          (((Math.atan2(y - CENTER.y, x - CENTER.x) - start) % (2 * Math.PI)) +
            2 * Math.PI) %
          (2 * Math.PI);
        expect(angle).toBeLessThanOrEqual(span + eps);
      }
    }
    for (const other of placed.slice(index + 1)) {
      for (const a of item.circles)
        for (const b of other.circles)
          expect(circleGap(a, b)).toBeGreaterThanOrEqual(
            RADAR_CLEARANCE.circle * unit - eps,
          );
      // Label box against the neighbour's circle, not only circle to circle.
      for (const [own, theirs] of [
        [item, other],
        [other, item],
      ])
        for (const rect of own.rects) {
          for (const circle of theirs.circles)
            expect(circleRectGap(circle, rect)).toBeGreaterThanOrEqual(
              RADAR_CLEARANCE.labelCircle * unit - eps,
            );
          for (const box of theirs.rects)
            expect(rectGap(rect, box)).toBeGreaterThanOrEqual(
              RADAR_CLEARANCE.label * unit - eps,
            );
        }
    }
  }
});

it("cuts a label to one line before giving up its place", () => {
  const scale = 1;
  // A narrow slice, so a two-line label is too wide for most of it.
  const weights = [1, 1, 1, 1, 1, 1];
  const item = {
    id: "only",
    priority: 5,
    cell: { band: "today" as const, sector: 2, sectors: 6, weights },
    label: {
      full: { width: 150, height: 28 },
      short: { width: 90, height: 14 },
      tight: { width: 60, height: 14 },
    },
  };
  const { placements } = layoutRadar([item], scale);
  expect(placements.get("only")?.label?.variant).not.toBe("full");
  expect(placements.get("only")?.label).toBeTruthy();
});

it("puts outer-ring labels beside their bubble on the outer side", () => {
  const scale = 1;
  // Four slices; the third is centred at six o'clock.
  const weights = [1, 1, 1, 1];
  const label = {
    full: { width: 44, height: 13 },
    short: { width: 44, height: 13 },
    tight: { width: 40, height: 13 },
  };
  const items = [
    { angle: 0.25, radius: 0.5 },
    { angle: 0.8, radius: 0.5 },
  ].map((position, index) => ({
    id: `outer-${index}`,
    priority: 2,
    position,
    cell: { band: "later" as const, sector: 2, sectors: 4, weights },
    label,
  }));
  const layout = layoutRadar(items, scale);
  const placed = drawn(items, layout, scale);
  // Clockwise at the bottom runs right to left: the first sits right of the
  // axis, the second left of it.
  expect(placed[0].point.x).toBeGreaterThan(CENTER.x);
  expect(placed[1].point.x).toBeLessThan(CENTER.x);
  for (const item of placed) {
    const [rect] = item.rects;
    expect(rect).toBeTruthy();
    expectOutward(item);
    // One line, level with the bubble, inside its own band.
    expect((rect.top + rect.bottom) / 2).toBeCloseTo(item.point.y);
    expectInBand(rect, "later");
  }

  // At three o'clock the band is too thin for a line on the outer side. The
  // label never turns inward or crosses into another band: it goes instead.
  const side = {
    id: "side",
    priority: 2,
    cell: {
      band: "backlog" as const,
      sector: 2,
      sectors: 8,
      weights: Array.from({ length: 8 }, () => 1),
    },
    label,
  };
  const [east] = drawn([side], layoutRadar([side], scale), scale);
  expect(east.point.x).toBeGreaterThan(CENTER.x);
  expect(east.placement.label?.side).not.toBe("left");
  expectOutward(east);
  for (const rect of east.rects) expectInBand(rect, "backlog");

  // Today's labels hang under their bubble instead.
  const today = layoutRadar(
    [{ ...items[0], cell: { ...items[0].cell, band: "today" as const } }],
    scale,
  );
  expect(today.placements.get("outer-0")?.label?.side).toBe("below");
});

it("keeps labels in neighbouring cells clear of each other", () => {
  const scale = 1;
  const unit = 1 / scale;
  const weights = [1, 1, 1, 1];
  const label = {
    full: { width: 70, height: 13 },
    short: { width: 70, height: 13 },
    tight: { width: 40, height: 13 },
  };
  // Side by side across two outer bands, both near six o'clock.
  const items = (["this-week", "later", "backlog"] as const).flatMap((band) =>
    [0.3, 0.7].map((angle) => ({
      id: `${band}-${angle}`,
      priority: 5,
      position: { angle, radius: 0.5 },
      cell: { band, sector: 2, sectors: 4, weights },
      label,
    })),
  );
  const placed = drawn(items, layoutRadar(items, scale), scale);
  for (const item of placed) {
    expectOutward(item);
    for (const rect of item.rects) expectInBand(rect, item.cell.band);
  }
  for (const [index, item] of placed.entries())
    for (const other of placed.slice(index + 1)) {
      for (const rect of item.rects) {
        for (const circle of other.circles)
          expect(circleRectGap(circle, rect)).toBeGreaterThanOrEqual(
            RADAR_CLEARANCE.labelCircle * unit - 1e-6,
          );
        for (const box of other.rects)
          expect(rectGap(rect, box)).toBeGreaterThanOrEqual(
            RADAR_CLEARANCE.label * unit - 1e-6,
          );
      }
      for (const rect of other.rects)
        for (const circle of item.circles)
          expect(circleRectGap(circle, rect)).toBeGreaterThanOrEqual(
            RADAR_CLEARANCE.labelCircle * unit - 1e-6,
          );
    }
});
