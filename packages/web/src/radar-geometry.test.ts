import { describe, expect, it } from "vitest";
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
  drawnSizeCount,
  hasFullLabels,
  layoutGoal,
  layoutRadar,
  polar,
  overlapsRingLabel,
  priorityForRadius,
  RADAR_BAND_SHARES,
  RADAR_BANDS,
  RADAR_RADIUS,
  RIM_LABEL_INSET,
  RIM_STROKE_INSIDE,
  radarBoundaries,
  radarDrop,
  radarVisibility,
  radarViewport,
  readRadarPosition,
  seedPosition,
  labelBox,
  labelBounds,
  outerLabelFits,
  ringLabelBands,
  RING_PILL_MIN_BAND,
  TODAY_DISC_PX,
  todayDiscFloor,
  usedBandFloor,
  RADAR_CLEARANCE,
  RADAR_EMPTY_BAND_SHARE,
  RADAR_FULL_BAND_ITEMS,
  radarBandShares,
  TIER_MIN_STEP,
  TIER_RADIUS_RANGE,
  BUBBLE_TIER_SCALE,
  tierRadii,
  rankedTiers,
  bandRankedTiers,
  DOT_OUTLINE,
  ringLabel,
  ringLabelRect,
  labelSideInLayout,
  sliceEdges,
  sliceMiddle,
  sliceWeight,
  EMPTY_SLICE_WEIGHT,
  overviewSliceNeed,
  reserveSliceWeights,
  reservedSliceWeights,
  sliceNeed,
  snapStart,
  targetCell,
  tierRadius,
  type Cell,
  type LabelSize,
  type LabelVariant,
  type Position,
} from "./radar-geometry";
import {
  circleGap,
  circleRectGap,
  rectGap,
  type Circle,
  type Rect,
} from "./radar-packing";
import {
  itemLabelVariants,
  MIN_LABEL_CHARS,
  radarRimViewport,
  type Measure,
} from "./radar-labels";
import { goal, now } from "./workspace-fixtures";

it("checks the outer title's nearest edge, farthest corner and neighbouring dots at render scale", () => {
  const rim = 195;
  const x = CENTER.x,
    y = CENTER.y;
  // A line spanning This week and Later is fine. Same-item dots are exempt.
  const box = { left: x + 201, right: x + 286, top: y - 7, bottom: y + 7 };
  const dot = { id: "own", x: x + 194, y, r: 5 };
  expect(outerLabelFits(box, rim, 1, "own", [dot])).toBe(true);
  expect(outerLabelFits(box, rim, 1, "other", [dot])).toBe(false);
  // Nearest point on an edge, although all four corners clear Today.
  expect(
    outerLabelFits(
      { ...box, left: x + 197, top: y - 40, bottom: y + 40 },
      rim,
      1,
      "own",
      [],
    ),
  ).toBe(false);
  // A corner crosses the rim even when the middle of the line fits.
  expect(
    outerLabelFits(
      { ...box, right: x + 319, top: y - 70, bottom: y + 70 },
      rim,
      1,
      "own",
      [],
    ),
  ).toBe(false);
  expect(outerLabelFits(box, rim, 2, "own", [])).toBe(false);
});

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
  // Every band of a busy workspace, packed for each focus: a heavy layout.
  20_000,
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
  // Nothing This week: it shrinks to a strip and Today takes what it frees.
  const strip = radarBoundaries(0, [true, false, true, true]);
  expect(width(strip, 1) / RADAR_RADIUS).toBeCloseTo(RADAR_EMPTY_BAND_SHARE);
  expect(strip[1] / RADAR_RADIUS).toBeCloseTo(
    0.6 + 0.15 - RADAR_EMPTY_BAND_SHARE,
  );
  expect(width(strip, 2) / RADAR_RADIUS).toBeCloseTo(0.12);
  expect(width(strip, 3) / RADAR_RADIUS).toBeCloseTo(0.13);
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
  // A project with nothing in the overview keeps a quarter of that.
  expect(EMPTY_SLICE_WEIGHT / sliceWeight(0)).toBe(0.25);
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

it("narrows nearly empty bands, Backlog too, and gives Today what they free", () => {
  const width = (edges: readonly number[], index: number) =>
    (edges[index + 1] - edges[index]) / RADAR_RADIUS;
  const full = RADAR_FULL_BAND_ITEMS;
  // Counts from a full band on take the full shares; `true` is a full band.
  expect(radarBoundaries(0, [5, full, 9, full])).toEqual(radarBoundaries(0));
  expect(radarBandShares([true, false, 0, false])).toEqual(
    radarBandShares([4, 0, 0, 0]),
  );
  // One Backlog item: a third of the way from the strip to its full share.
  const one = radarBoundaries(0, [6, full, full, 1]);
  expect(width(one, 3)).toBeCloseTo(
    RADAR_EMPTY_BAND_SHARE + (0.13 - RADAR_EMPTY_BAND_SHARE) / 3,
  );
  // Each band widens with its items, up to its full share (the bands
  // further out empty, so none lifts it).
  for (const index of [1, 2, 3]) {
    const widths = [0, 1, 2, 3, 4].map((count) => {
      const used = [6, full, full, full].map((value, band) =>
        band > index ? 0 : value,
      );
      used[index] = count;
      return width(radarBoundaries(0, used), index);
    });
    expect(widths[0]).toBeCloseTo(RADAR_EMPTY_BAND_SHARE);
    expect(widths[1]).toBeGreaterThan(widths[0]);
    expect(widths[2]).toBeGreaterThan(widths[1]);
    expect(widths[3]).toBeCloseTo(RADAR_BAND_SHARES[index]);
    expect(widths[4]).toBeCloseTo(RADAR_BAND_SHARES[index]);
  }
  // Thin outer bands: Today takes the rest, never less than its 60%.
  const thin = radarBandShares([8, 1, 0, 2]);
  expect(thin.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1);
  // This week's one item would make it thinner than Backlog's two, so it
  // takes Backlog's share.
  const backlogTwo =
    RADAR_EMPTY_BAND_SHARE + ((0.13 - RADAR_EMPTY_BAND_SHARE) * 2) / 3;
  expect(thin[1]).toBeCloseTo(backlogTwo);
  expect(thin[0]).toBeCloseTo(1 - 2 * backlogTwo - RADAR_EMPTY_BAND_SHARE);
  expect(thin[3]).toBeLessThan(RADAR_BAND_SHARES[3]);
  // An empty Today is a strip as well, and the shares renormalise.
  const noToday = radarBandShares([0, full, full, full]);
  expect(noToday[0] / noToday[1]).toBeCloseTo(RADAR_EMPTY_BAND_SHARE / 0.15);
  expect(noToday.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1);
});

it("keeps the normal Today-dominant shares on a radar with no items", () => {
  // A new workspace's empty radar is not four equal strips.
  expect(radarBandShares([0, 0, 0, 0])).toEqual([...RADAR_BAND_SHARES]);
  expect(radarBandShares([false, false, false, false])).toEqual([
    ...RADAR_BAND_SHARES,
  ]);
  expect(radarBoundaries(0, [0, 0, 0, 0])).toEqual(radarBoundaries(0));
});

it("never draws a band with items thinner than one further out", () => {
  const width = (edges: readonly number[], index: number) =>
    (edges[index + 1] - edges[index]) / RADAR_RADIUS;
  // One item each in This week and Later under a full Backlog: they are not
  // thin strips beside a wide Backlog.
  const edges = radarBoundaries(0, [6, 1, 1, 9]);
  expect(width(edges, 3)).toBeCloseTo(RADAR_BAND_SHARES[3]);
  expect(width(edges, 2)).toBeCloseTo(RADAR_BAND_SHARES[2]);
  expect(width(edges, 1)).toBeGreaterThanOrEqual(width(edges, 3) - 1e-9);
  // An empty band in between stays a strip and does not hold the rule back.
  const gap = radarBoundaries(0, [6, 1, 0, 9]);
  expect(width(gap, 2)).toBeCloseTo(RADAR_EMPTY_BAND_SHARE);
  expect(width(gap, 1)).toBeGreaterThanOrEqual(width(gap, 3) - 1e-9);
  // Today takes what is left and stays the largest band.
  expect(width(edges, 0)).toBeGreaterThan(0.55);
});

it("sizes bubbles in three rigid tiers, larger in Today", () => {
  // At or below the smallest radar, the smallest sizes: 15% under the sizes
  // drawn before tokens went inside the bubbles, all three tiers together.
  expect(BUBBLE_TIER_SCALE).toBe(0.85);
  expect([1, 3, 4, 6, 7, 10].map((p) => tierRadius(p, "today"))).toEqual(
    [9.35, 9.35, 14.49, 14.49, 22.21, 22.21].map((r) => expect.closeTo(r, 2)),
  );
  expect([1, 3, 4, 6, 7, 10].map((p) => tierRadius(p, "later"))).toEqual(
    [5.92, 5.92, 8.59, 8.59, 12.45, 12.45].map((r) => expect.closeTo(r, 2)),
  );
  // The ratios between the tiers stay as they were.
  const [low, mid, high] = tierRadii("today", 640);
  expect(mid / low).toBeCloseTo(0.062 / 0.04);
  expect(high / low).toBeCloseTo(0.095 / 0.04);
  expect(tierRadii("today", 200)).toEqual(tierRadii("today"));
});

it("scales the bubble tiers with the radar's radius, clamped and distinct", () => {
  // A 2560 px screen: about 3.4%, 5.3% and 8.1% of the radius in Today.
  const wide = tierRadii("today", 640);
  expect(wide[0]).toBeCloseTo(0.034 * 640);
  expect(wide[1]).toBeCloseTo(0.0527 * 640);
  expect(wide[2]).toBeCloseTo(0.08075 * 640);
  // The outer rings scale with the radius too.
  const outer = tierRadii("backlog", 640);
  expect(outer[0]).toBeCloseTo(0.01615 * 640);
  // A 1920 × 1080 screen at 2× (a radar about 360 px in radius): Today's
  // three tiers are clearly apart, high more than twice low.
  const hd = tierRadii("today", 360);
  expect(hd[0]).toBeGreaterThanOrEqual(12);
  expect(hd[2] / hd[0]).toBeGreaterThan(2);
  // Very large radars stop growing.
  expect(tierRadii("today", 5000)).toEqual(
    tierRadii("today", TIER_RADIUS_RANGE.max),
  );
  expect(tierRadii("today", 5000)[2]).toBeLessThan(75);
  for (const band of RADAR_BANDS)
    for (const radius of [0, 150, 300, 367, 500, 760, 1200, Infinity]) {
      const [low, mid, high] = tierRadii(band, radius);
      // Never below the smallest sizes, and each tier visibly larger.
      expect(low).toBeGreaterThanOrEqual(tierRadii(band)[0] - 1e-9);
      expect(mid / low).toBeGreaterThanOrEqual(TIER_MIN_STEP - 1e-9);
      expect(high / mid).toBeGreaterThanOrEqual(TIER_MIN_STEP - 1e-9);
      expect(tierRadius(8, band, radius)).toBe(high);
    }
  // Bubbles grow on a large screen: the packer sizes them from the radar's
  // radius on screen (RADAR_RADIUS CSS pixels at scale 1).
  const item = {
    id: "big",
    priority: 9,
    cell: { band: "today" as const, sector: 0, sectors: 1 },
  };
  const size = (scale: number) => {
    const { scale: shrink } = layoutRadar([item], scale).placements.get("big")!;
    return bubbleRadius(9) * shrink * scale;
  };
  // A lone item has no other priority to rank against: the mid tier.
  expect(size(1)).toBeCloseTo(tierRadii("today", RADAR_RADIUS)[1]);
  expect(size(2)).toBeCloseTo(tierRadii("today", 2 * RADAR_RADIUS)[1]);
  expect(size(2) / size(1)).toBeGreaterThan(1.5);
});

it("ranks bubble sizes by priority within a band, in thirds", () => {
  const items = (priorities: number[]) =>
    priorities.map((priority, index) => ({ id: `i${index}`, priority }));
  const tiers = (priorities: number[]) => {
    const ranked = rankedTiers(items(priorities));
    return priorities.map((_, index) => ranked.get(`i${index}`));
  };
  // Tertiles: the top third large, the middle mid, the bottom small, and
  // the highest priority above every other.
  expect(tiers([9, 8, 7, 6, 5, 4, 3, 2, 1])).toEqual([
    2, 1, 1, 1, 1, 1, 0, 0, 0,
  ]);
  expect(tiers([1, 2, 3])).toEqual([0, 1, 2]);
  expect(tiers([9, 1])).toEqual([2, 0]);
  // Ties share the tier of the third their middle falls in.
  expect(tiers([8, 8, 5, 5, 3, 3])).toEqual([2, 2, 1, 1, 0, 0]);
  expect(tiers([5, 5, 5, 5, 5, 3])).toEqual([1, 1, 1, 1, 1, 0]);
  expect(tiers([8, 8, 8, 8, 5, 5, 5, 5, 5])).toEqual([
    2, 2, 2, 2, 0, 0, 0, 0, 0,
  ]);
  // A higher priority always shows: one item above a crowd of the default
  // is large and the crowd mid, never all large together.
  expect(tiers([8, 5, 5, 5, 5, 5])).toEqual([2, 1, 1, 1, 1, 1]);
  expect(tiers([8, 5, 5, 5, 3, 3])).toEqual([2, 1, 1, 1, 0, 0]);
  expect(tiers([10, 5, 5, 5, 5, 5, 5, 5, 5])).toEqual([
    2, 1, 1, 1, 1, 1, 1, 1, 1,
  ]);
  // All equal, whatever the priority: every bubble is mid.
  expect(tiers([5, 5, 5, 5])).toEqual([1, 1, 1, 1]);
  expect(tiers([10, 10])).toEqual([1, 1]);
  expect(tiers([2])).toEqual([1]);
  // Ranked per band: Today's priorities do not size the outer rings.
  const ranked = bandRankedTiers([
    { id: "a", priority: 9, cell: { band: "today" } },
    { id: "b", priority: 1, cell: { band: "today" } },
    { id: "c", priority: 1, cell: { band: "later" } },
    { id: "d", priority: 1, cell: { band: "later" } },
  ]);
  expect(Object.fromEntries(ranked)).toEqual({ a: 2, b: 0, c: 1, d: 1 });
  // The packer draws the ranks.
  const cell = { band: "today" as const, sector: 0, sectors: 1 };
  const layoutItems = [7, 6, 5, 5, 4, 3].map((priority, index) => ({
    id: `p${index}`,
    priority,
    cell,
  }));
  const layout = layoutRadar(layoutItems, 1);
  const [small, mid, large] = tierRadii("today", RADAR_RADIUS);
  expect(
    layoutItems.map(
      ({ id, priority }) =>
        bubbleRadius(priority) * layout.placements.get(id)!.scale,
    ),
  ).toEqual(
    [large, mid, mid, mid, small, small].map((radius) =>
      expect.closeTo(radius, 3),
    ),
  );
});

/** Rebuilds what the packer placed, in scene units, as drawn at rest. */
/**
 * Every corner of a label box inside its band: the focused band's inside it,
 * another band's inside the run of unfocused bands on its side (it may run
 * across them), never into the focused band. At Today's focus: Today's inside
 * Today, an outer ring's inside the outer rings.
 */
function expectInBand(
  rect: Rect,
  band: (typeof RADAR_BANDS)[number],
  edges = radarBoundaries(0),
  focus: (typeof RADAR_BANDS)[number] = "today",
) {
  const { inner, outer } = labelBounds(band, edges, focus);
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

/**
 * A compact label sits beside its bubble, level with it: on the outer side,
 * or with `inward` allowed, on the inner side where the outer one had no room.
 */
function expectOutward(item: ReturnType<typeof drawn>[number], inward = false) {
  for (const rect of item.rects) {
    const outward = item.point.x >= CENTER.x ? "right" : "left";
    const side = item.placement.label!.side;
    if (!inward) expect(side).toBe(outward);
    // Where neither side has room: centred above or below the bubble.
    if (side === "above" || side === "below") {
      expect((rect.left + rect.right) / 2).toBeCloseTo(item.point.x);
      if (side === "above")
        expect(rect.bottom).toBeLessThan(item.point.y - item.radius);
      else expect(rect.top).toBeGreaterThan(item.point.y + item.radius);
      continue;
    }
    if (side === "right")
      expect(rect.left).toBeGreaterThan(item.point.x + item.radius);
    else {
      expect(side).toBe("left");
      expect(rect.right).toBeLessThan(item.point.x - item.radius);
    }
    expect((rect.top + rect.bottom) / 2).toBeCloseTo(item.point.y);
  }
}

/**
 * The band edges the lens draws at `scale` CSS pixels per scene unit: bands
 * with items keep their floor, and a Today disc with items its own.
 */
function lensBoundaries(
  focus: number,
  used: readonly (boolean | number)[],
  scale: number,
) {
  const radarPx = RADAR_RADIUS * scale;
  return radarBoundaries(
    focus,
    used,
    usedBandFloor(radarPx),
    todayDiscFloor(radarPx),
  );
}

function drawn(
  items: readonly {
    id: string;
    priority: number;
    cell: Cell;
    label?: Partial<Record<LabelVariant, LabelSize>>;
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
              item.label[placement.label.variant]!,
              placement.label.side,
              1 / scale,
            ),
          ]
        : [];
    return { id: item.id, cell, point, radius, circles, rects, placement };
  });
}

/** A bubble's distance to the ray from the centre at `angle` across from it. */
function rayGap(distance: number, angle: number) {
  return angle < Math.PI / 2 ? distance * Math.sin(angle) : distance;
}

/**
 * Every clearance the packer promises, pair by pair, as drawn at rest:
 * - a label box 6 px from every other bubble and badge,
 * - a label box (sub-line included) 4 px from every other label box,
 * - labels, bubbles and badges 4 px from every ring label pill shown,
 * - each bubble and its label inside its band, its slice and the circle.
 */
function expectClearance(
  placed: ReturnType<typeof drawn>,
  layout: ReturnType<typeof layoutRadar>,
  scale: number,
  edges = radarBoundaries(0),
  focus: (typeof RADAR_BANDS)[number] = "today",
) {
  const unit = 1 / scale;
  const eps = 1e-6;
  const pills = layout.visibleBands.map((band) =>
    ringLabelRect(ringLabel(band, edges, scale), scale),
  );
  expect(layout.pills).toEqual(pills);
  for (const [index, item] of placed.entries()) {
    const { inner, outer } = bandBounds(item.cell.band, edges);
    const sliceStarts = sliceEdges(item.cell.sectors, item.cell.weights);
    const start = sliceStarts[item.cell.sector];
    const span = sliceStarts[item.cell.sector + 1] - start;
    const across = (x: number, y: number) =>
      (((Math.atan2(y - CENTER.y, x - CENTER.x) - start) % (2 * Math.PI)) +
        2 * Math.PI) %
      (2 * Math.PI);
    // The bubble: in its band, its slice and the circle.
    const distance = Math.hypot(
      item.point.x - CENTER.x,
      item.point.y - CENTER.y,
    );
    expect(distance + item.radius).toBeLessThanOrEqual(outer + eps);
    expect(distance - item.radius).toBeGreaterThanOrEqual(inner - eps);
    if (item.cell.sectors > 1) {
      const angle = across(item.point.x, item.point.y);
      expect(angle).toBeLessThanOrEqual(span + eps);
      expect(rayGap(distance, angle)).toBeGreaterThanOrEqual(item.radius - eps);
      expect(rayGap(distance, span - angle)).toBeGreaterThanOrEqual(
        item.radius - eps,
      );
    }
    // Its label: in its band, its slice and the circle.
    for (const rect of item.rects) {
      expectInBand(rect, item.cell.band, edges, focus);
      for (const [x, y] of [
        [rect.left, rect.top],
        [rect.right, rect.top],
        [rect.left, rect.bottom],
        [rect.right, rect.bottom],
      ]) {
        expect(Math.hypot(x - CENTER.x, y - CENTER.y)).toBeLessThanOrEqual(
          RADAR_RADIUS + eps,
        );
        if (item.cell.sectors > 1)
          expect(across(x, y)).toBeLessThanOrEqual(span + eps);
      }
    }
    // The ring label pills: a tag is never drawn over a bubble or badge.
    for (const pill of pills) {
      for (const circle of item.circles)
        expect(circleRectGap(circle, pill)).toBeGreaterThanOrEqual(
          RADAR_CLEARANCE.pill * unit - eps,
        );
      for (const rect of item.rects)
        expect(rectGap(rect, pill)).toBeGreaterThanOrEqual(
          RADAR_CLEARANCE.pill * unit - eps,
        );
    }
    // Every other item, both ways round.
    for (const other of placed.slice(index + 1)) {
      for (const a of item.circles)
        for (const b of other.circles)
          expect(circleGap(a, b)).toBeGreaterThanOrEqual(
            RADAR_CLEARANCE.circle * unit - eps,
          );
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
}

/** An item with its label variants measured as the lens measures them. */
function titled(
  id: string,
  title: string,
  priority: number,
  cell: Cell,
  sub?: string,
  position?: { angle: number; radius: number },
  focus: (typeof RADAR_BANDS)[number] = "today",
  measure?: Measure,
) {
  const texts = itemLabelVariants(
    title,
    cell.band === focus ? "today" : "outer",
    cell.band === focus ? sub : undefined,
    measure,
  );
  return {
    id,
    title,
    priority,
    cell,
    ...(position && { position }),
    texts,
    label: Object.fromEntries(
      Object.entries(texts).map(([variant, { width, height }]) => [
        variant,
        { width, height },
      ]),
    ) as Partial<Record<LabelVariant, LabelSize>>,
    badge: priority % 3 === 0,
  };
}

/**
 * A bubble goes without a label only where none fits: not even its narrowest
 * variant has room beside it, as packed. Labels are never hidden to make room
 * for a count, and a slice's "+N" counts only items with no dot drawn, never
 * a dot left bare.
 */
function expectLabelledWhereRoom(
  items: readonly ReturnType<typeof titled>[],
  layout: ReturnType<typeof layoutRadar>,
  scale: number,
  options: { edges?: number[]; focus?: (typeof RADAR_BANDS)[number] } = {},
) {
  const counted = [...layout.more.values()].flatMap(({ ids }) => ids).sort();
  expect(counted).toEqual(
    items
      .filter((item) => !layout.placements.has(item.id))
      .map(({ id }) => id)
      .sort(),
  );
  for (const item of items) {
    if (layout.placements.get(item.id)?.label) continue;
    for (const variant of ["full", "short", "tight", "mini"] as const) {
      const size = item.label[variant];
      if (size)
        expect(
          labelSideInLayout(layout, item.id, item.cell, size, scale, options),
        ).toBeNull();
    }
  }
}

it("keeps labels clear of every other bubble and label in a crowded slice", () => {
  const scale = 0.8;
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
  expect(placed.filter(({ rects }) => rects.length).length).toBeGreaterThan(8);
  for (const item of placed)
    if (item.placement.label)
      expect(["below", "above"]).toContain(item.placement.label.side);
  expectClearance(placed, layout, scale);
});

it("packs a token's sub-line with a label whose bubble shrank too small for it", () => {
  // Each bubble's token fits at its tier's size, so its label packs as the
  // title alone, but not once the crowded cell shrinks the bubble: that label
  // then packs with the token on its sub-line, 13 px taller and wider than a
  // short title, and keeps every clearance with it.
  const scale = 0.8;
  const weights = [0, 15, 0].map(sliceWeight);
  const titles = [
    [118, 28],
    [96, 28],
    [30, 14],
    [120, 28],
    [36, 14],
  ] as const;
  const cell = { band: "today" as const, sector: 1, sectors: 3, weights };
  const base = Array.from({ length: 15 }, (_, index) => ({
    id: `timed-${index}`,
    priority: (index % 10) + 1,
    cell,
  }));
  const tiers = bandRankedTiers(base);
  const radii = tierRadii("today", RADAR_RADIUS * scale);
  const items = base.map((item, index) => {
    const [width, height] = titles[index % titles.length];
    const label = {
      full: { width, height },
      short: { width, height: 14 },
      tight: { width: Math.min(width, 64), height: 14 },
    };
    // The time is wider than a short title.
    const sub = (size: LabelSize) => ({
      width: Math.max(size.width, 40),
      height: size.height + 13,
    });
    return {
      ...item,
      label,
      badge: index % 3 === 0,
      token: {
        // Held at the tier's size, lost below 0.95 of it.
        radius: radii[tiers.get(item.id)!] * 0.95,
        label: {
          full: sub(label.full),
          short: sub(label.short),
          tight: sub(label.tight),
        },
      },
    };
  });
  const layout = layoutRadar(items, scale);
  const placed = drawn(
    items.map((item) => ({
      ...item,
      label:
        layout.placements.get(item.id)?.label?.sub === true
          ? item.token.label
          : item.label,
    })),
    layout,
    scale,
  );
  // The cell is crowded enough to shrink its bubbles below their tokens.
  expect(placed.some(({ placement }) => placement.label?.sub)).toBe(true);
  for (const item of placed) {
    const token = items.find(({ id }) => id === item.id)!.token;
    const label = item.placement.label;
    if (!label) continue;
    // The sub-line is packed exactly where the bubble is too small for it.
    expect(label.sub === true).toBe(item.radius * scale < token.radius - 1e-9);
  }
  expectClearance(placed, layout, scale);
});

it("keeps every pair clear with real titles, sub-lines and items at twelve o'clock", () => {
  const scale = 0.8;
  // A wide slice centred on twelve o'clock, then a busy project and a quiet one.
  const weights = [6, 15, 1].map(sliceWeight);
  const cell = (band: (typeof RADAR_BANDS)[number], sector: number): Cell => ({
    band,
    sector,
    sectors: 3,
    weights,
  });
  const crowded = [
    "Prepare the quarterly investor update deck",
    "Fix flaky login test",
    "Call Marta",
    "Review onboarding emails for the new pricing",
    "Ship 1.4",
    "Write the migration guide for self-hosters",
    "Plan offsite",
    "Renew the TLS certificates",
    "Draft the hiring brief",
    "Answer support backlog",
    "Pair on the sync engine",
    "Update the changelog",
    "Book flights",
    "Sketch the radar mock",
    "Expense report",
  ].map((title, index) =>
    titled(
      `crowded-${index}`,
      title,
      (index % 10) + 1,
      cell("today", 1),
      index % 3 === 0 ? "14:00" : index % 3 === 1 ? "1/3" : undefined,
    ),
  );
  // At twelve o'clock, in every band, right where the ring tags sit: Today's
  // near its outer edge, beside its tag, so a label below would run into it.
  const noon = RADAR_BANDS.flatMap((band) =>
    [0.3, 0.5, 0.7].map((angle, index) =>
      titled(
        `noon-${band}-${index}`,
        index === 1 ? "Katja onboarding" : "Inbox zero for the week",
        4 + index * 3,
        cell(band, 0),
        "14:00",
        { angle, radius: band === "today" ? 0.88 : 0.5 },
      ),
    ),
  );
  const outer = (["this-week", "later", "backlog"] as const).flatMap((band) =>
    ["Renew domain", "Refactor the billing module"].map((title, index) =>
      titled(`${band}-${index}`, title, 5, cell(band, 2)),
    ),
  );
  const items = [...crowded, ...noon, ...outer];
  const layout = layoutRadar(items, scale);
  const placed = drawn(items, layout, scale);
  expectClearance(placed, layout, scale);
  // A good share of the crowded slice keeps a label, and Today's tag stays.
  expect(
    placed.filter(({ id, rects }) => id.startsWith("crowded") && rects.length)
      .length,
  ).toBeGreaterThanOrEqual(5);
  expect(layout.visibleBands).toContain("today");
});

it("fits a long title in the narrow Inbox slice beside the BACKLOG tag", () => {
  const scale = 1;
  // Inbox is a thin slice at twelve o'clock, where the ring tags sit.
  const weights = [1, 6, 6, 6].map(sliceWeight);
  const inbox = (band: (typeof RADAR_BANDS)[number]): Cell => ({
    band,
    sector: 0,
    sectors: 4,
    weights,
  });
  const items = [
    titled("katja", "Katja onboarding", 5, inbox("backlog")),
    titled("today", "Read the board notes before Monday", 8, inbox("today")),
    titled("week", "Katja onboarding checklist", 2, inbox("this-week")),
    titled("later", "Katja onboarding follow-up", 2, inbox("later")),
  ];
  const layout = layoutRadar(items, scale);
  const placed = drawn(items, layout, scale);
  expectClearance(placed, layout, scale);
  // Where it is cut, a label is one line ending in "…" after a whole word,
  // and an outer one keeps at least 12 characters before it, never a stub
  // like "Katja…". A bubble goes without only where no variant has room.
  expectLabelledWhereRoom(items, layout, scale);
  for (const item of items) {
    const label = layout.placements.get(item.id)?.label;
    if (!label) continue;
    const { lines } = item.texts[label.variant]!;
    if (label.variant !== "full") expect(lines).toHaveLength(1);
    const shown = lines.join(" ");
    if (shown.endsWith("…")) {
      const kept = shown.slice(0, -1);
      expect(`${item.title} `.startsWith(`${kept} `)).toBe(true);
      if (item.cell.band !== "today")
        expect(kept.length).toBeGreaterThanOrEqual(MIN_LABEL_CHARS);
    } else expect(shown).toBe(item.title);
  }
  // Where the BACKLOG tag has no room beside the label, the tag gives way
  // rather than overlap; where it stays, expectClearance holds it 4 px clear.
});

const OPEN_TITLES = [
  "Twitter publish release notes",
  "add google analytics",
  "trading game + zupaflow integration",
];

it.each(RADAR_BANDS)(
  "shows whole titles in an otherwise empty cell of the focused band (%s)",
  (focus) => {
    const scale = 1;
    const used = [3, 3, 3, 3];
    const edges = lensBoundaries(RADAR_BANDS.indexOf(focus), used, scale);
    const base = lensBoundaries(0, used, scale);
    const weights = [3, 1, 1].map(sliceWeight);
    const items = OPEN_TITLES.map((title, index) =>
      titled(
        `open-${index}`,
        title,
        [3, 5, 8][index],
        { band: focus, sector: 0, sectors: 3, weights },
        undefined,
        undefined,
        focus,
      ),
    );
    // Two lines of about 22 characters hold each title whole.
    for (const { texts, title } of items)
      expect(texts.full!.lines.join(" ")).toBe(title);
    const layout = layoutRadar(items, scale, { edges, base, focus });
    // Nothing near them, so nothing is cut.
    for (const { id } of items)
      expect(layout.placements.get(id)?.label?.variant).toBe("full");
    expectClearance(
      drawn(items, layout, scale, edges),
      layout,
      scale,
      edges,
      focus,
    );
  },
);

it("keeps whole titles in an open Today cell beside crowded ones", () => {
  const scale = 1;
  // The open slice, half the circle, between two crowded ones.
  const weights = [1, 2, 1];
  const open = OPEN_TITLES.map((title, index) =>
    titled(`open-${index}`, title, [3, 5, 8][index], {
      band: "today",
      sector: 1,
      sectors: 3,
      weights,
    }),
  );
  const crowded = [0, 2].flatMap((sector) =>
    Array.from({ length: 12 }, (_, index) =>
      titled(
        `crowd-${sector}-${index}`,
        "Reconcile the ledger batches for the quarter",
        (index % 10) + 1,
        { band: "today", sector, sectors: 3, weights },
        "1/3",
      ),
    ),
  );
  const items = [...open, ...crowded];
  const layout = layoutRadar(items, scale);
  expectLabelledWhereRoom(items, layout, scale);
  for (const { id } of open)
    expect(layout.placements.get(id)?.label?.variant).toBe("full");
  expectClearance(drawn(items, layout, scale), layout, scale);
  expectLabelledWhereRoom(items, layout, scale);
});

it("labels every outer bubble with room beside it, on the sides too", () => {
  const scale = 1;
  // Eight slices: outer bubbles at every hour, where a line outward soon
  // meets the rim.
  const weights = Array.from({ length: 8 }, () => 1);
  const titles = [
    "Client repo & builds",
    "Renew the domain",
    "Refactor the billing module",
    "Katja onboarding",
  ];
  const items = (["this-week", "later", "backlog"] as const).flatMap((band) =>
    weights.map((_, sector) =>
      titled(`${band}-${sector}`, titles[sector % titles.length], 5, {
        band,
        sector,
        sectors: 8,
        weights,
      }),
    ),
  );
  const layout = layoutRadar(items, scale);
  expectClearance(drawn(items, layout, scale), layout, scale);
  expectLabelledWhereRoom(items, layout, scale);
  // One quiet item a cell: all but the longest cut, which no straight line
  // of an eighth slice holds at three and nine o'clock, are named, some of
  // them inward where the rim leaves no room outward, or above or below.
  const named = items.filter(({ id }) => layout.placements.get(id)?.label);
  expect(named.length).toBeGreaterThanOrEqual(items.length - 6);
  for (const { id, title } of items)
    if (title !== "Refactor the billing module")
      expect(layout.placements.get(id)?.label).toBeTruthy();
  expect(
    named.some(({ id, cell }) => {
      const point = cellPoint(
        { ...cell, radial: bandBounds(cell.band) },
        layout.placements.get(id)!.position,
      );
      const side = layout.placements.get(id)!.label!.side;
      return side !== (point.x >= CENTER.x ? "right" : "left");
    }),
  ).toBe(true);
  // A bubble with no room for its label keeps its size: shrinking it would
  // not name it.
  for (const { id, priority, cell } of items)
    if (!layout.placements.get(id)?.label)
      expect(
        bubbleRadius(priority) * layout.placements.get(id)!.scale,
      ).toBeCloseTo(tierRadius(priority, cell.band, RADAR_RADIUS));
});

it("labels an outer bubble whose line would cut its title to a stub", () => {
  const cell: Cell = { band: "backlog", sector: 0, sectors: 2 };
  const items = [
    titled("stub", "Add reconciliation checks", 5, cell),
    titled("named", "Renew domain", 5, cell),
  ];
  // Its cut at the line's width would be "Add…": it takes the shortest
  // readable cut instead, and with room beside it shows it.
  expect(items[0].texts.tight?.lines).toEqual(["Add reconciliation…"]);
  const layout = layoutRadar(items, 1);
  expect(layout.placements.get("stub")?.label).toBeTruthy();
  expect(layout.placements.get("named")?.label).toBeTruthy();
  expectLabelledWhereRoom(items, layout, 1);
  // The cell is not crowded, so the bubbles keep their full size.
  for (const { id, priority } of items)
    expect(
      bubbleRadius(priority) * layout.placements.get(id)!.scale,
    ).toBeCloseTo(tierRadii("backlog", RADAR_RADIUS)[1]);
  expectClearance(drawn(items, layout, 1), layout, 1);
});

it("grows the selected label only where it keeps every clearance", () => {
  const scale = 1;
  const weights = [1, 6, 6, 6].map(sliceWeight);
  const roomy = titled(
    "roomy",
    "Katja onboarding",
    5,
    // At six o'clock, with Today's width below it.
    { band: "today", sector: 2, sectors: 4, weights },
    undefined,
    { angle: 0.5, radius: 0.5 },
  );
  const tight = titled("tight", "Katja onboarding", 5, {
    band: "backlog",
    sector: 0,
    sectors: 4,
    weights,
  });
  const layout = layoutRadar([roomy, tight], scale);
  const big = { width: 160, height: 42 };
  expect(labelSideInLayout(layout, "roomy", roomy.cell, big, scale)).toBe(
    "below",
  );
  // Asked for a side, it answers only with that side: the selected label
  // tries every variant under its bubble before any above it.
  expect(
    labelSideInLayout(layout, "roomy", roomy.cell, big, scale, {}, ["below"]),
  ).toBe("below");
  expect(
    labelSideInLayout(layout, "roomy", roomy.cell, big, scale, {}, ["above"]),
  ).not.toBe("below");
  // A thin Backlog band in a thin slice has no room for three lines.
  expect(labelSideInLayout(layout, "tight", tight.cell, big, scale)).toBeNull();
  // Whatever the packer kept there still fits.
  const kept = layout.placements.get("tight")?.label;
  if (kept)
    expect(
      labelSideInLayout(
        layout,
        "tight",
        tight.cell,
        tight.label[kept.variant]!,
        scale,
      ),
    ).toBe(kept.side);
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
  const label = placements.get("only")?.label;
  expect(label).toBeTruthy();
  // Whole only above the bubble, where the slice is wider; never under it.
  if (label?.variant === "full") expect(label.side).toBe("above");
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

  // At three o'clock the band is too thin for a line on the outer side, which
  // soon meets the rim: the label turns inward, across the unfocused bands
  // inside it, rather than leave its bubble unnamed.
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
  expect(east.placement.label?.side).toBe("left");
  expectOutward(east, true);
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
    expectOutward(item, true);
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

it("labels the most important items in crowded slices, a Today title never counted in +N", () => {
  // 20 Goforex and 14 Zupaflow items for Today, beside a quiet Inbox.
  const weights = [1, 20, 14].map(sliceWeight);
  const titles = [
    "Review the broker spread report",
    "Fix deploy alerts",
    "Migrate the billing ledger",
    "Call the partner about refunds",
    "Audit pricing",
    "Sync onboarding copy with the dashboard",
    "Draft invoice reminders",
    "Chart weekly signups",
  ];
  const crowded = [1, 2].flatMap((sector) =>
    Array.from({ length: sector === 1 ? 20 : 14 }, (_, index) => {
      const item = titled(
        `${sector}-${index}`,
        titles[(index + sector) % titles.length],
        (index * 7) % 10,
        { band: "today", sector, sectors: 3, weights },
        index % 3 === 0 ? "1/3 · due 14:00" : undefined,
      );
      // Two low-priority items need the user, one has an agent working.
      const attention = index === 4 || index === 11 ? 2 : index === 7 ? 1 : 0;
      return { ...item, badge: attention > 0, attention };
    }),
  );
  const inbox = titled("inbox", "Read vendor notes", 5, {
    band: "today",
    sector: 0,
    sectors: 3,
    weights,
  });
  const items = [...crowded, inbox];
  for (const scale of [0.8, 1]) {
    const layout = layoutRadar(items, scale);
    const placed = drawn(items, layout, scale);
    // No label overlaps another label, bubble, badge or ring tag.
    expectClearance(placed, layout, scale);
    // A label goes only where none fits; an outer dot left bare counts in
    // its slice's "+N", a Today bubble never.
    expectLabelledWhereRoom(items, layout, scale);
    for (const sector of [1, 2]) {
      const cell = crowded.filter((item) => item.cell.sector === sector);
      const labelled = cell.filter(
        ({ id }) => layout.placements.get(id)?.label,
      );
      const top = [...cell]
        .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
        .slice(0, 3);
      const needs = cell.filter(({ attention }) => attention === 2);
      for (const { id } of [...top, ...needs])
        expect(layout.placements.get(id)?.label).toBeTruthy();
      // At a desktop's scale most of each slice keeps its label.
      if (scale >= 1)
        expect(labelled.length).toBeGreaterThanOrEqual(cell.length / 2);
      // No item that needs the user or has an agent working loses its label.
      for (const item of cell)
        if (!layout.placements.get(item.id)?.label)
          expect(item.attention).toBe(0);
    }
  }
});

it.each(RADAR_BANDS)(
  "gives the band in focus (%s) the full labels and keeps every clearance",
  (focus) => {
    const scale = 0.8;
    // Every band holds items in every slice, as in a busy workspace.
    const used = [12, 6, 6, 8];
    const edges = lensBoundaries(RADAR_BANDS.indexOf(focus), used, scale);
    const base = lensBoundaries(0, used, scale);
    const weights = [3, 4, 3, 3, 2].map(sliceWeight);
    const titles = [
      "Review onboarding emails",
      "Call Marta",
      "Renew the TLS certificates",
      "Ship 1.4",
    ];
    // Within what a band squeezed by another focus can hold apart: a 9 px
    // state badge each needs room, however small the band.
    const counts = { today: 2, "this-week": 2, later: 2, backlog: 2 };
    const items = RADAR_BANDS.flatMap((band) =>
      weights.flatMap((_, sector) =>
        Array.from({ length: counts[band] }, (_, index) =>
          titled(
            `${band}-${sector}-${index}`,
            titles[(sector + index) % titles.length],
            // Every other slice has a high priority with a state badge.
            [5, sector % 2 ? 9 : 7][index],
            { band, sector, sectors: weights.length, weights },
            index === 0 ? "14:00" : undefined,
            undefined,
            focus,
          ),
        ),
      ),
    );
    const layout = layoutRadar(items, scale, { edges, base, focus });
    expect(
      layoutRadar([...items].reverse(), scale, { edges, base, focus }),
    ).toEqual(layout);
    const placed = drawn(items, layout, scale, edges);
    expectClearance(placed, layout, scale, edges, focus);
    const focused = placed.filter(({ cell }) => cell.band === focus);
    // The focused band labels its items under their bubbles, as Today does,
    // and keeps most of them.
    const labelled = focused.filter(({ placement }) => placement.label);
    expect(labelled.length).toBeGreaterThanOrEqual(0.6 * focused.length);
    for (const item of labelled) {
      // Under the bubble, or above it where only that keeps it whole.
      expect(["below", "above"]).toContain(item.placement.label!.side);
      const { texts } = items.find(({ id }) => id === item.id)!;
      expect(texts[item.placement.label!.variant]!.kind).toBe("today");
    }
    // A bubble goes without a label only where none fits beside it.
    expectLabelledWhereRoom(items, layout, scale, { edges, focus });
    // The others' labels are compact: one line beside the bubble, outward or,
    // where that side has no room, inward.
    for (const item of placed)
      if (item.cell.band !== focus && item.placement.label) {
        expectOutward(item, true);
        const { texts } = items.find(({ id }) => id === item.id)!;
        const text = texts[item.placement.label.variant]!;
        expect(text.lines).toHaveLength(1);
        expect(text.sub).toBeUndefined();
      }
    // Bubbles never grow past their size at Today's focus.
    for (const item of placed)
      expect(item.radius).toBeLessThanOrEqual(
        tierRadius(10, item.cell.band, RADAR_RADIUS * scale) / scale + 1e-6,
      );
    // Today's tag stays wherever Today is thick enough for it, however
    // crowded its cells, and so does the focused band's.
    if (ringLabel("today", edges, scale).fits)
      expect(layout.visibleBands).toContain("today");
    if (ringLabel(focus, edges, scale).fits)
      expect(layout.visibleBands).toContain(focus);
  },
  // Every band of a busy workspace, packed for each focus: a heavy layout.
  20_000,
);

it.each([0.6, 0.8, 1.2, 2])(
  "draws ring tags only where their band is thick enough, never touching (scale %s)",
  (scale) => {
    for (const used of [
      [true, true, true, true],
      [12, 1, 2, 8],
      [12, 0, 0, 3],
      [0, 3, 3, 3],
    ] as const)
      for (const focus of RADAR_BANDS.keys()) {
        const edges = lensBoundaries(focus, [...used], scale);
        const bands = ringLabelBands(edges, scale);
        for (const band of RADAR_BANDS) {
          const { inner, outer } = bandBounds(band, edges);
          // A band thinner than the tag and 3 px either side has none.
          if ((outer - inner) * scale < RING_PILL_MIN_BAND)
            expect(bands).not.toContain(band);
          else expect(bands).toContain(band);
        }
        // Every tag inside its band, 3 px clear of its edges.
        for (const band of bands) {
          const rect = ringLabelRect(ringLabel(band, edges, scale), scale);
          const { inner, outer } = bandBounds(band, edges);
          const margin = 3 / scale - 1e-6;
          expect(CENTER.y - rect.top).toBeLessThanOrEqual(outer - margin);
          const corner = Math.hypot(rect.right - CENTER.x, rect.top - CENTER.y);
          // Today's corners stay inside the disc, unless the disc is too
          // small for that: then the pill sits as low as it goes.
          if (band === "today" && corner > outer - margin)
            expect((CENTER.y - rect.bottom) * scale).toBeCloseTo(3, 6);
          expect(CENTER.y - rect.bottom).toBeGreaterThanOrEqual(inner + margin);
        }
        // No two tags overlap, and each keeps 4 px from the next.
        const rects = bands.map((band) =>
          ringLabelRect(ringLabel(band, edges, scale), scale),
        );
        for (const [index, rect] of rects.entries())
          for (const other of rects.slice(index + 1))
            expect(rectGap(rect, other) * scale).toBeGreaterThanOrEqual(
              RADAR_CLEARANCE.pill - 1e-6,
            );
      }
  },
);

it.each([25, 28, 30, 33, 36])(
  "keeps the TODAY tag on a %s px Today disc, too small for its corners",
  (today) => {
    const scale = 1;
    const edges = [0, today, today + 40, today + 80, today + 120].map(
      (edge) => edge / scale,
    );
    const label = ringLabel("today", edges, scale);
    expect(label.fits).toBe(true);
    expect(ringLabelBands(edges, scale)).toContain("today");
    const rect = ringLabelRect(label, scale);
    // On the axis, 3 px clear of the centre and of Today's edge.
    expect((CENTER.y - rect.bottom) * scale).toBeGreaterThanOrEqual(3 - 1e-6);
    expect((CENTER.y - rect.top) * scale).toBeLessThanOrEqual(today - 3 + 1e-6);
    // And 4 px clear of THIS WEEK's tag.
    const week = ringLabelRect(ringLabel("this-week", edges, scale), scale);
    expect(rectGap(rect, week) * scale).toBeGreaterThanOrEqual(
      RADAR_CLEARANCE.pill - 1e-6,
    );
  },
);

it.each(RADAR_BANDS)(
  "never drops a thicker band's tag while a thinner one keeps its own (focus %s)",
  (focus) => {
    const scale = 0.8;
    // A crowded slice centred on twelve o'clock, under every tag.
    const weights = [14, 1, 1].map(sliceWeight);
    const used = [14, 14, 14, 14];
    const edges = lensBoundaries(RADAR_BANDS.indexOf(focus), used, scale);
    const base = lensBoundaries(0, used, scale);
    const items = RADAR_BANDS.flatMap((band) =>
      Array.from({ length: 14 }, (_, index) =>
        titled(
          `${band}-${index}`,
          "Prepare the quarterly investor update deck",
          (index % 10) + 1,
          { band, sector: 0, sectors: 3, weights },
          "1/3",
          { angle: 0.5, radius: (index + 0.5) / 14 },
          focus,
        ),
      ),
    );
    const layout = layoutRadar(items, scale, { edges, base, focus });
    expectClearance(
      drawn(items, layout, scale, edges),
      layout,
      scale,
      edges,
      focus,
    );
    const thickness = (band: (typeof RADAR_BANDS)[number]) => {
      const { inner, outer } = bandBounds(band, edges);
      return outer - inner;
    };
    const fitting = ringLabelBands(edges, scale);
    // Today's tag and the focused band's stay, however crowded the slice.
    if (fitting.includes("today"))
      expect(layout.visibleBands).toContain("today");
    if (fitting.includes(focus)) expect(layout.visibleBands).toContain(focus);
    // Every tag shown is thicker than every tag hidden, Today's and the
    // focused band's included.
    for (const hidden of fitting.filter(
      (band) => !layout.visibleBands.includes(band),
    ))
      for (const shown of layout.visibleBands)
        expect(thickness(shown)).toBeGreaterThan(thickness(hidden));
  },
  // Four bands of 14 items crowded under every tag: the heaviest packing.
  20_000,
);

/** The compressed Today of a busy workspace with Backlog in focus. */
function squeezedToday(edges: (scale: number) => number[]) {
  const scale = 0.8;
  const weights = [3, 4, 3, 3, 2].map(sliceWeight);
  const items = weights.flatMap((_, sector) =>
    [5, 9].map((priority, index) =>
      titled(
        `today-${sector}-${index}`,
        "Review onboarding emails",
        priority,
        { band: "today", sector, sectors: weights.length, weights },
        "14:00",
        undefined,
        "backlog",
      ),
    ),
  );
  return { scale, items, edges: edges(scale) };
}

const SQUEEZED_USED = [12, 6, 6, 8];

it("keeps the TODAY tag clear of a Today disc squeezed by another focus", () => {
  const { scale, items, edges } = squeezedToday((scale) =>
    lensBoundaries(RADAR_BANDS.indexOf("backlog"), SQUEEZED_USED, scale),
  );
  const base = lensBoundaries(0, SQUEEZED_USED, scale);
  // Backlog's focus squeezes Today, which keeps room around its tag.
  expect(edges[1]).toBeLessThan(base[1]);
  expect(edges[1] * scale).toBeCloseTo(TODAY_DISC_PX, 6);
  expect(ringLabel("today", edges, scale).fits).toBe(true);
  const layout = layoutRadar(items, scale, {
    edges,
    base,
    focus: "backlog",
  });
  // The tag stays, with every tag at least as thick as Today's.
  expect(layout.visibleBands).toContain("today");
  expect(layout.visibleBands).toContain("backlog");
  // And no tag is drawn over a bubble or badge: every clearance holds, the
  // pills' included, in every cell.
  expectClearance(
    drawn(items, layout, scale, edges),
    layout,
    scale,
    edges,
    "backlog",
  );
});

it("never draws a kept tag over a cell with no room beside it", () => {
  // Without its floor, the disc is too small to hold the slice under its
  // tag at any size beside the tag.
  const { scale, items, edges } = squeezedToday((scale) =>
    radarBoundaries(
      RADAR_BANDS.indexOf("backlog"),
      SQUEEZED_USED,
      usedBandFloor(RADAR_RADIUS * scale),
    ),
  );
  expect(edges[1] * scale).toBeLessThan(TODAY_DISC_PX);
  expect(ringLabel("today", edges, scale).fits).toBe(true);
  const layout = layoutRadar(items, scale, {
    edges,
    base: radarBoundaries(
      0,
      SQUEEZED_USED,
      usedBandFloor(RADAR_RADIUS * scale),
    ),
    focus: "backlog",
  });
  // The tag in the way gives way rather than covering the cell's bubbles.
  expect(layout.visibleBands).not.toContain("today");
  const unit = 1 / scale;
  for (const item of drawn(items, layout, scale, edges))
    for (const pill of layout.pills)
      for (const circle of item.circles)
        expect(circleRectGap(circle, pill)).toBeGreaterThanOrEqual(
          RADAR_CLEARANCE.pill * unit - 1e-6,
        );
});

it.each(RADAR_BANDS)(
  "keeps a Today disc with items at least its floor with %s in focus",
  (band) => {
    const focus = RADAR_BANDS.indexOf(band);
    const floor = todayDiscFloor(RADAR_RADIUS * 0.8);
    for (const used of [
      [12, 6, 6, 8],
      [true, true, true, true],
      [3, 14, 14, 14],
    ]) {
      const plain = radarBoundaries(focus, used, 0.15);
      const edges = radarBoundaries(focus, used, 0.15, floor);
      const base = radarBoundaries(0, used, 0.15);
      expect(edges[1]).toBeCloseTo(Math.max(plain[1], floor * RADAR_RADIUS));
      // Never more than its share at Today's focus.
      expect(edges[1]).toBeLessThanOrEqual(base[1] + 1e-9);
      // The outer bands give up the room in proportion, in order.
      expect(edges[4]).toBe(RADAR_RADIUS);
      const outer = (list: readonly number[], index: number) =>
        (list[index + 1] - list[index]) / (RADAR_RADIUS - list[1]);
      for (const index of [1, 2, 3]) {
        expect(edges[index + 1]).toBeGreaterThan(edges[index]);
        expect(outer(edges, index)).toBeCloseTo(outer(plain, index), 9);
      }
    }
    // An empty Today is a strip at every focus.
    expect(radarBoundaries(focus, [0, 6, 6, 8], 0.15, floor)).toEqual(
      radarBoundaries(focus, [0, 6, 6, 8], 0.15),
    );
  },
);

it("keeps a title whole on two lines with its sub-line in an empty cell", () => {
  // "trading game + zupaflow integration" with its "1/1" progress: the
  // sub-line has its own room in the label box and costs no title line.
  // The overview's scale at 1920×1080: a radar about 357 px in radius.
  const scale = 1.1;
  const used = [8, 0, 0, 9];
  const edges = lensBoundaries(0, used, scale);
  const weights = [2, 1, 2, 1, 2, 1, 1].map(sliceWeight);
  const title = "trading game + zupaflow integration";
  for (const sector of weights.keys())
    for (const position of [
      undefined,
      // Placed by Today's edge.
      { angle: 0.5, radius: 0.95 },
    ]) {
      const item = titled(
        "tg",
        title,
        5,
        { band: "today", sector, sectors: weights.length, weights },
        "1/1",
        position,
      );
      expect(item.texts.full!.lines).toEqual([
        "trading game +",
        "zupaflow integration",
      ]);
      const layout = layoutRadar([item], scale, { edges });
      const label = layout.placements.get("tg")?.label;
      expect(["full", "narrow"]).toContain(label?.variant);
      const text = item.texts[label!.variant]!;
      expect(text.lines).toHaveLength(2);
      expect(text.lines.join(" ")).toBe(title);
      expect(text.sub).toBe("1/1");
      expect(text.height).toBe(2 * 14 + 13);
      expectClearance(
        drawn([item], layout, scale, edges),
        layout,
        scale,
        edges,
      );
    }
});

it("labels every outer bubble in the live 0.4.39 overview", () => {
  // Seven projects, eight Today items at priority 5 and nine backlog items:
  // Goforex one, mcptest and dig.vin two each, the others one. Titles are
  // measured about as Hanken Grotesk sets them, not with the wider estimate.
  const scale = 1.1;
  const hanken: Measure = (text, size) => text.length * size * 0.52;
  const edges = lensBoundaries(0, [8, 0, 0, 9], scale);
  // Slices clockwise from twelve o'clock, as drawn: dig.vin, Goforex, Heed,
  // mcptest, ProPR, Trading Game and Zupaflow, one open Today item each
  // (ProPR's second is done) and the backlog spread over all seven.
  const today = [1, 1, 1, 1, 1, 1, 1];
  const backlog = [2, 1, 1, 2, 1, 1, 1];
  const weights = today.map(sliceWeight);
  const titles = [
    "Scrape auction data",
    "Price history chart",
    "Broker API migration",
    "Export to CSV",
    "Fuzz the transport",
    "Document the fixtures",
    "Billing page",
    "Leaderboard",
    "SSO login",
  ];
  const cell = (band: (typeof RADAR_BANDS)[number], sector: number): Cell => ({
    band,
    sector,
    sectors: weights.length,
    weights,
  });
  let next = 0;
  const items = [
    ...today.flatMap((count, sector) =>
      Array.from({ length: count }, (_, index) =>
        titled(
          `t-${sector}-${index}`,
          `Today work ${sector}.${index}`,
          5,
          cell("today", sector),
          undefined,
          undefined,
          "today",
          hanken,
        ),
      ),
    ),
    ...backlog.flatMap((count, sector) =>
      Array.from({ length: count }, (_, index) =>
        titled(
          `b-${sector}-${index}`,
          titles[next++],
          5,
          cell("backlog", sector),
          undefined,
          undefined,
          "today",
          hanken,
        ),
      ),
    ),
  ];
  for (const rotation of [0]) {
    const layout = layoutRadar(items, scale, { edges, rotation });
    const outer = items.filter(({ cell }) => cell.band === "backlog");
    expect(outer).toHaveLength(9);
    expect([
      rotation,
      outer
        .filter(({ id }) => !layout.placements.get(id)?.label)
        .map(({ id }) => id),
    ]).toEqual([rotation, []]);
    // Some only above or below their bubble, where neither side has room.
    expect(
      outer.some(({ id }) =>
        ["above", "below"].includes(layout.placements.get(id)!.label!.side),
      ),
    ).toBe(true);
    if (rotation === 0)
      expectClearance(drawn(items, layout, scale, edges), layout, scale, edges);
  }
});

describe("the live 0.4.43 Today, measured in Chromium", () => {
  // Nine Today items at priority 5 across five slices, as `RadarLens` hands
  // them to the packer in headless Chromium: label sizes in CSS pixels as
  // the label font sets them, and "Set up hosted propr for Katja" fixed at
  // 14:00, its token inside the bubble where it fits. Slices clockwise from
  // twelve o'clock: Goforex, mcptest, Heed (both empty in Today), ProPR,
  // solv.chat, dig.vin and Trading Game.
  const weights = [2.8, 1, 1, 2.8, 1.9, 1.9, 3.7];
  const cell = (sector: number): Cell => ({
    band: "today",
    sector,
    sectors: weights.length,
    weights,
  });
  const size = (width: number, height: number) => ({ width, height });
  /** One line of `width` whole, or two of `narrow` (a long one-line title). */
  const oneLine = (width: number, narrow?: number, tight = width) => ({
    full: size(width, 14),
    ...(narrow && { narrow: size(narrow, 28) }),
    short: size(width, 14),
    tight: size(tight, 14),
  });
  /** A title wrapped on two lines, `short` and `tight` cut to one. */
  const twoLines = (width: number, short: number, tight: number, sub = 0) => ({
    full: size(width, 28 + sub),
    short: size(short, 14 + sub),
    tight: size(tight, 14 + sub),
  });
  const items = [
    ["russian", 0, oneLine(115, 71, 50)],
    ["handoff-goforex", 0, oneLine(108, 61, 69), true],
    ["twitter", 3, twoLines(81, 132, 46)],
    ["katja", 3, twoLines(81, 116, 43), false, [15, twoLines(81, 116, 43, 13)]],
    ["solv-admin", 4, twoLines(85, 129, 41)],
    ["analytics", 5, oneLine(112, 60, 68)],
    ["ios", 6, oneLine(68)],
    ["handoff-trading", 6, oneLine(108, 61, 69), true],
    [
      "zupaflow",
      6,
      twoLines(111, 141, 80),
      false,
      [8.5, twoLines(111, 141, 80, 13)],
    ],
  ] as const;
  const today = items.map(([id, sector, label, needs, token]) => ({
    id,
    priority: 5,
    cell: cell(sector),
    label,
    badge: Boolean(needs),
    attention: needs ? 2 : 0,
    ...(token && { token: { radius: token[0], label: token[1] } }),
  }));
  const edges = [0, 250.25, 266.5, 282.75, 325];
  /** Each Today bubble's radius on screen, in CSS pixels. */
  const radii = (layout: ReturnType<typeof layoutRadar>, scale: number) =>
    today.map(
      ({ id }) =>
        Math.round(layout.footprints.get(id)!.circles[0].r * scale * 100) / 100,
    );

  it.each([
    ["1250×850", 0.6841],
    ["1280×800", 0.6349],
    ["1400×990", 0.9214],
  ])(
    "draws every same-rank Today bubble at one size, with no size key (%s)",
    (_, scale) => {
      // The slices that had to shrink their bubbles to keep their titles
      // whole drew them a third smaller than the others, which looked like a
      // rank with no key to read it by. Size means rank alone.
      const layout = layoutRadar(today, scale, { edges });
      expect(new Set(radii(layout, scale)).size).toBe(1);
      expect(drawnSizeCount(today, true, (band) => hasFullLabels(band))).toBe(
        1,
      );
    },
  );

  it("keeps Twitter's title whole on two lines in the ProPR slice beside Katja's", () => {
    // At 1250×850 the packer cut "Twitter publish release…" to one line at
    // the bottom of the slice under "Set up hosted / propr for Katja": the
    // spread that fits both titles whole lay between the spots its first
    // sweep tried.
    const scale = 0.6841;
    const layout = layoutRadar(today, scale, { edges });
    for (const id of ["twitter", "katja"])
      expect(layout.placements.get(id)!.label?.variant, id).toBe("full");
    // Nothing else in Today is cut either.
    for (const { id } of today)
      expect(
        ["full", "narrow"].includes(layout.placements.get(id)!.label!.variant),
        id,
      ).toBe(true);
  });

  it("draws the whole band at a crowded slice's size, however small it goes", () => {
    // Twelve more priority-5 items crowd the Goforex slice past 0.6 of their
    // size. Before, the rest of Today stopped at 0.6 while that slice went
    // smaller on its own: one rank, two sizes, and no key to read them by.
    const crowd = Array.from({ length: 12 }, (_, index) => ({
      id: `crowd-${index}`,
      priority: 5,
      cell: cell(0),
      label: twoLines(96, 120, 52),
      badge: false,
      attention: 0,
    }));
    const crowded = [...today, ...crowd];
    const scale = 0.6841;
    const open = Math.max(
      ...radii(layoutRadar(today, scale, { edges }), scale),
    );
    const layout = layoutRadar(crowded, scale, { edges });
    const drawnRadii = crowded.map(
      ({ id }) =>
        Math.round(layout.footprints.get(id)!.circles[0].r * scale * 100) / 100,
    );
    // The crowded slice went below the old floor of 0.6 …
    expect(Math.min(...drawnRadii)).toBeLessThan(0.6 * open);
    // … and every other slice of Today went with it.
    expect(new Set(drawnRadii).size).toBe(1);
    for (const { id } of crowded)
      expect(layout.placements.get(id)!.scale).toBeCloseTo(
        layout.placements.get(crowded[0].id)!.scale,
        6,
      );
    expect(drawnSizeCount(crowded, true, (band) => hasFullLabels(band))).toBe(
      1,
    );
  });

  it("shows the size key once a rank differs, every bubble of a rank still one size", () => {
    // "add google analytics" at a lower priority than the rest ranks small.
    const ranked = today.map((item) =>
      item.id === "analytics" ? { ...item, priority: 3 } : item,
    );
    const scale = 0.6841;
    const layout = layoutRadar(ranked, scale, { edges });
    const drawnRadii = radii(layout, scale);
    const small = drawnRadii[today.findIndex(({ id }) => id === "analytics")];
    const others = drawnRadii.filter(
      (_, index) => today[index].id !== "analytics",
    );
    expect(new Set(others).size).toBe(1);
    expect(small).toBeLessThan(others[0]);
    expect(drawnSizeCount(ranked, true, (band) => hasFullLabels(band))).toBe(2);
  });
});

/** Each slice's angle in degrees, for slice weights. */
const degrees = (weights: readonly number[]) => {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  return weights.map((weight) => (360 * weight) / total);
};

describe("slice weights that make room for Today's labels", () => {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;

  it("gives a slice short of its need that angle, and the rest by load", () => {
    // By load the second slice takes 90°, short of the 120° it needs.
    const loads = [1, 1, 2];
    const weights = reserveSliceWeights(loads, [0, rad(120), 0]);
    expect(degrees(weights).map(Math.round)).toEqual([80, 120, 160]);
    // The slice whose load share falls short takes its need; the others
    // share the rest by load.
    const crowded = reserveSliceWeights([2, 1, 1], [0, rad(120), rad(100)]);
    expect(degrees(crowded).map(Math.round)).toEqual([140, 120, 100]);
  });

  it("keeps the weights by load where they already cover every need, or the needs cannot fit", () => {
    const loads = [1, 1, 2];
    expect(reserveSliceWeights(loads, [rad(60), rad(60), rad(100)])).toBe(
      loads,
    );
    expect(reserveSliceWeights(loads, [rad(200), rad(200), 0])).toBe(loads);
    // Where every slice's Today bubbles do not fit together, each keeps room
    // for its widest one alone; where not even that fits, the loads stand.
    const needs = [
      { one: rad(100), all: rad(200) },
      { one: rad(100), all: rad(200) },
      { one: 0, all: 0 },
    ];
    expect(
      degrees(reservedSliceWeights([1, 1, 4], needs)).map(Math.round),
    ).toEqual([100, 100, 160]);
    expect(
      reservedSliceWeights(
        [1, 1, 4],
        needs.map(() => ({ one: rad(200), all: rad(200) })),
      ),
    ).toEqual([1, 1, 4]);
  });

  it("estimates a slice's need from its bubbles and labels", () => {
    const stack = (width: number, height = 28, radius = 14.5) => ({
      radius,
      labels: [{ width, height }],
    });
    // Nothing in Today needs nothing.
    expect(sliceNeed([], 177)).toEqual({ one: 0, all: 0 });
    // One bubble and label: the angle its box needs at Today's edge.
    const one = sliceNeed([stack(85)], 177);
    expect(one.one).toBe(one.all);
    // A wider label, a smaller Today or the Today pill need more.
    expect(sliceNeed([stack(120)], 177).one).toBeGreaterThan(one.one);
    expect(sliceNeed([stack(85)], 140).one).toBeGreaterThan(one.one);
    expect(sliceNeed([stack(85)], 177, true).one).toBeGreaterThan(one.one);
    // Two need more than the wider alone, and less than each alone added up.
    const two = sliceNeed([stack(85), stack(81)], 177);
    expect(two.one).toBeCloseTo(one.one, 6);
    expect(two.all).toBeGreaterThan(two.one);
    expect(two.all).toBeLessThan(one.one + sliceNeed([stack(81)], 177).one);
    // A label too wide for Today never fits.
    expect(sliceNeed([stack(400)], 177).one).toBe(Infinity);
  });
});

describe("the live 0.4.44 workspace, measured in Chromium", () => {
  // Seven projects clockwise from twelve o'clock, in the live order: dig.vin,
  // Trading Game, Goforex, mcptest, Heed, ProPR and solv.chat. Nine Today
  // items, all at the
  // default priority but "Set up hosted propr for Katja" at 10; mcptest and
  // Heed hold only backlog items, mcptest two of them. Label sizes in CSS
  // pixels as the label font sets them in headless Chromium.
  const loads = [1.9, 3.7, 2.8, 1, 1, 2.8, 1.9];
  const edges = [0, 250.25, 266.5, 282.75, 325];
  const size = (width: number, height: number) => ({ width, height });
  /** One line of `width` whole, or two of `narrow` (a long one-line title). */
  const oneLine = (width: number, narrow?: number, tight = width) => ({
    full: size(width, 14),
    ...(narrow && { narrow: size(narrow, 28) }),
    short: size(width, 14),
    tight: size(tight, 14),
  });
  /** A title wrapped on two lines, `short` and `tight` cut to one. */
  const twoLines = (width: number, short: number, tight: number, sub = 0) => ({
    full: size(width, 28 + sub),
    short: size(short, 14 + sub),
    tight: size(tight, 14 + sub),
  });
  const backlog = {
    full: size(73, 13),
    short: size(73, 13),
    tight: size(73, 13),
  };
  type Spec = [
    id: string,
    band: "today" | "backlog",
    sector: number,
    priority: number,
    label: Partial<Record<LabelVariant, LabelSize>>,
    needs?: boolean,
    token?: [number, Partial<Record<LabelVariant, LabelSize>>],
  ];
  const specs: Spec[] = [
    ["russian", "today", 2, 5, oneLine(115, 71, 50)],
    ["handoff-goforex", "today", 2, 5, oneLine(108, 61, 69), true],
    ["twitter", "today", 5, 5, twoLines(81, 132, 46)],
    [
      "katja",
      "today",
      5,
      10,
      twoLines(81, 116, 43),
      false,
      [15, twoLines(81, 116, 43, 13)],
    ],
    ["solv-admin", "today", 6, 5, twoLines(85, 129, 41)],
    ["analytics", "today", 0, 5, oneLine(112, 60, 68)],
    ["ios", "today", 1, 5, oneLine(68)],
    ["handoff-trading", "today", 1, 5, oneLine(108, 61, 69), true],
    [
      "zupaflow",
      "today",
      1,
      5,
      twoLines(111, 141, 80),
      false,
      [8.5, twoLines(111, 141, 80, 13)],
    ],
    ...(
      [
        [2, 5],
        [3, 7],
        [4, 3],
        [5, 5],
        [6, 8],
        [0, 5],
        [1, 2],
        [2, 5],
        [3, 6],
      ] as const
    ).map(([sector, priority], index): Spec => [
      `backlog-${index}`,
      "backlog",
      sector,
      priority,
      backlog,
    ]),
  ];
  const itemsWith = (weights: readonly number[]) =>
    specs.map(([id, band, sector, priority, label, needs, token]) => ({
      id,
      priority,
      cell: { band, sector, sectors: weights.length, weights } as Cell,
      label,
      badge: Boolean(needs),
      attention: needs ? 2 : 0,
      ...(token && { token: { radius: token[0], label: token[1] } }),
    }));
  /**
   * The slices' weights as `RadarLens` reserves them, from the view by load
   * alone at `loadScale`; the Today pill sits in dig.vin's slice.
   */
  const reserved = (loadScale: number) => {
    const items = itemsWith(loads);
    const tiers = bandRankedTiers(items);
    return reservedSliceWeights(
      loads,
      loads.map((_, sector) =>
        overviewSliceNeed(
          items.filter(({ cell }) => cell.sector === sector),
          tiers,
          loadScale,
          edges,
          sector === 0,
        ),
      ),
    );
  };
  // The radar's scale at each window size, by load and as reserved.
  const windows = [
    ["1400×850", 0.709432, 0.704211],
    ["2100×1330", 1.238823, 1.238823],
  ] as const;
  const todayIds = specs
    .filter(([, band]) => band === "today")
    .map(([id]) => id);
  /** Each Today bubble's share of its rank's size. */
  const shares = (
    items: ReturnType<typeof itemsWith>,
    layout: ReturnType<typeof layoutRadar>,
    scale: number,
  ) => {
    const tiers = bandRankedTiers(items);
    return todayIds.map(
      (id) =>
        (layout.footprints.get(id)!.circles[0].r * scale) /
        tierRadii("today", RADAR_RADIUS * scale)[tiers.get(id)!],
    );
  };

  it.each(windows)(
    "keeps every Today bubble at full size (%s)",
    (_, loadScale, scale) => {
      const items = itemsWith(reserved(loadScale));
      const layout = layoutRadar(items, scale, { edges });
      for (const share of shares(items, layout, scale))
        expect(share).toBeCloseTo(1, 6);
    },
  );

  it("gives the narrow slices room at 1400×850, the Today pill's slice too", () => {
    const [, loadScale, scale] = windows[0];
    // By load, ProPR's large Katja had no room for its title under it.
    const byLoad = layoutRadar(itemsWith(loads), scale, { edges });
    expect(byLoad.placements.get("katja")!.label?.side).toBe("above");
    // Reserved, ProPR, Goforex, Trading Game, solv.chat and dig.vin each
    // keep the angle their bubbles and labels need, dig.vin's below the
    // Today pill, mcptest the angle for its two dots side by side, and Heed,
    // with one small dot, the rest.
    const angles = degrees(reserved(loadScale)).map(Math.round);
    expect(degrees(loads).map(Math.round)).toEqual([
      45, 88, 67, 24, 24, 67, 45,
    ]);
    expect(angles).toEqual([47, 80, 70, 15, 11, 89, 48]);
  });

  it("keeps every Today title whole under its bubble at 1400×850", () => {
    // ProPR's "Twitter publish release notes" went above its bubble under
    // Katja's, and Goforex's "Client repo & builds" above "Russian
    // proofreading", though a spread with both under theirs had room. With
    // the Today pill reckoned too small, dig.vin's "add google analytics"
    // went above its bubble under the pill.
    const [, loadScale, scale] = windows[0];
    const layout = layoutRadar(itemsWith(reserved(loadScale)), scale, {
      edges,
    });
    for (const id of todayIds) {
      const label = layout.placements.get(id)!.label;
      expect([id, label?.side]).toEqual([id, "below"]);
      expect(["full", "narrow"]).toContain(label!.variant);
    }
  });

  it("keeps mcptest's two backlog dots apart, labelled where there is room", () => {
    for (const [name, loadScale, scale] of windows) {
      const items = itemsWith(reserved(loadScale));
      const layout = layoutRadar(items, scale, { edges });
      const [a, b] = ["backlog-1", "backlog-8"].map(
        (id) => layout.footprints.get(id)!.circles[0],
      );
      // Apart by the clearance, at their rank's size in the outer rings.
      expect(circleGap(a, b), name).toBeGreaterThanOrEqual(
        RADAR_CLEARANCE.circle / scale - 1e-9,
      );
      // At their rank's size in the outer rings: the rim's label inset
      // never steps a bubble down (a label that fits only without it takes
      // another side, a shorter cut, or goes).
      const tiers = bandRankedTiers(items);
      for (const [id, circle] of [
        ["backlog-1", a],
        ["backlog-8", b],
      ] as const)
        expect(circle.r * scale).toBeCloseTo(
          tierRadii("backlog", RADAR_RADIUS * scale)[tiers.get(id)!],
          6,
        );
    }
    // At 2100×1330 the slice has room for both labels.
    const [, loadScale, scale] = windows[1];
    const layout = layoutRadar(itemsWith(reserved(loadScale)), scale, {
      edges,
    });
    for (const id of ["backlog-1", "backlog-8"])
      expect([id, layout.placements.get(id)!.label?.variant]).toEqual([
        id,
        "full",
      ]);
  });

  describe("its outer dots at 1400×850, inside the circle", () => {
    // The project tags' widths in CSS pixels, in slice order, and the
    // outer labels as the live titles set them: mcptest's two, Heed's "Logo,
    // favicon & branding" cut to "Logo, favicon…" and ProPR's "Post
    // propr.dev…".
    const tagWidths = [102, 151, 113, 113, 94, 121, 119];
    const titles: Record<string, number> = {
      "backlog-1": 101,
      "backlog-8": 107,
      "backlog-2": 73,
      "backlog-3": 80,
    };
    const boxes = (weights: readonly number[]) =>
      tagWidths.map((width, sector) => ({
        angle: sliceMiddle(sector, weights.length, weights),
        width,
      }));
    /**
     * The overview as `RadarLens` lays it out in a radar field of this size:
     * the view by load, the slices as reserved on it, and the view on those.
     */
    const overview = (width: number, height: number) => {
      const byLoad = radarRimViewport(width, height, boxes(loads));
      const weights = reserved(byLoad.scale);
      const view = radarRimViewport(width, height, boxes(weights));
      const items = itemsWith(weights).map((item) =>
        titles[item.id]
          ? {
              ...item,
              label: {
                full: size(titles[item.id], 13),
                short: size(titles[item.id], 13),
                tight: size(titles[item.id], 13),
                // About 8 characters and "…" (see `miniLabelText`).
                mini: size(52, 13),
              },
            }
          : item,
      );
      return {
        scale: view.scale,
        items,
        layout: layoutRadar(items, view.scale, { edges }),
      };
    };
    const outerIds = specs
      .filter(([, band]) => band === "backlog")
      .map(([id]) => id);
    // The field the radar has in the app at 1400×850, a taller one, and the
    // panel at 2113×1339.
    const fields = [
      [938, 460],
      [938, 547],
      [1380, 1180],
    ] as const;

    it.each(fields)(
      "keeps mcptest's two dots the circle gap apart as drawn (%ix%i)",
      (width, height) => {
        // Live regression: the dots kept 3 px between their discs, so with
        // their outlines drawn they nearly touched.
        const { scale, layout } = overview(width, height);
        const [a, b] = ["backlog-1", "backlog-8"].map(
          (id) => layout.footprints.get(id)!.circles[0],
        );
        expect(circleGap(a, b) * scale).toBeGreaterThanOrEqual(
          RADAR_CLEARANCE.circle + DOT_OUTLINE - 1e-6,
        );
      },
    );

    it.each(fields)(
      "keeps every outer label inside the circle, clear of the others (%ix%i)",
      (width, height) => {
        // Live regression (0.4.45): "Post propr.dev…" hung almost wholly
        // outside the rim, and "Add random daily…" and "Logo, favicon…"
        // crossed it.
        const { scale, layout } = overview(width, height);
        for (const id of outerIds)
          for (const rect of layout.footprints.get(id)!.rects) {
            const far = Math.hypot(
              Math.max(
                Math.abs(rect.left - CENTER.x),
                Math.abs(rect.right - CENTER.x),
              ),
              Math.max(
                Math.abs(rect.top - CENTER.y),
                Math.abs(rect.bottom - CENTER.y),
              ),
            );
            // Live 0.4.47: "Post propr.dev…" and "Logo, favicon…" touched
            // the border. Every box keeps 4 px inside the drawn stroke.
            expect(far, id).toBeLessThanOrEqual(
              RADAR_RADIUS -
                (RIM_LABEL_INSET + RIM_STROKE_INSIDE) / scale +
                1e-6,
            );
          }
        // Labels never overlap, nor run over a bubble.
        const prints = [...layout.footprints];
        for (const [index, [id, print]] of prints.entries())
          for (const [other, theirs] of prints.slice(index + 1))
            for (const rect of print.rects) {
              for (const box of theirs.rects)
                expect(
                  rectGap(rect, box) * scale,
                  `${id}/${other}`,
                ).toBeGreaterThanOrEqual(RADAR_CLEARANCE.label - 1e-6);
              for (const circle of theirs.circles)
                expect(
                  circleRectGap(circle, rect) * scale,
                  `${id}/${other}`,
                ).toBeGreaterThanOrEqual(RADAR_CLEARANCE.labelCircle - 1e-6);
            }
      },
    );

    it.each(fields)(
      "counts only items with no dot in +N, chips inside the circle (%ix%i)",
      (width, height) => {
        // Live regression (#207 at 1400×850): ProPR's, Heed's and mcptest's
        // backlog dots were drawn without labels and counted as "+1", "+1"
        // and "+2" beside them, ProPR's chip outside the rim at 8 o'clock.
        // A "+N" counts only items with no dot drawn; a dot whose label has
        // no room keeps its dot, named by its accessible name and tooltip.
        const { scale, layout, items } = overview(width, height);
        const noDot = items
          .filter(({ id }) => !layout.placements.has(id))
          .map(({ id }) => id);
        const counted = [...layout.more.values()].flatMap(({ ids }) => ids);
        expect(counted.sort()).toEqual(noDot.sort());
        expect(
          [...layout.more.values()].reduce(
            (sum, { ids }) => sum + ids.length,
            0,
          ),
        ).toBe(noDot.length);
        // No dot drawn without a label is ever counted.
        for (const id of outerIds)
          if (layout.placements.has(id)) expect(counted, id).not.toContain(id);
        for (const entry of layout.more.values()) {
          // Each counted dot is in the slice the "+N" stands for.
          for (const id of entry.ids)
            expect(specs.find(([spec]) => spec === id)![2], id).toBe(
              entry.sector,
            );
          // Every chip is drawn, inside the outer circle and clear of every
          // bubble and label.
          expect(entry.position, `sector ${entry.sector}`).toBeDefined();
          expect(entry.size, `sector ${entry.sector}`).toBeDefined();
          expect(entry.rect, `sector ${entry.sector}`).toBeDefined();
          const rect = entry.rect!;
          expect(
            Math.hypot(
              Math.max(
                Math.abs(rect.left - CENTER.x),
                Math.abs(rect.right - CENTER.x),
              ),
              Math.max(
                Math.abs(rect.top - CENTER.y),
                Math.abs(rect.bottom - CENTER.y),
              ),
            ),
          ).toBeLessThanOrEqual(RADAR_RADIUS);
          for (const [id, print] of layout.footprints) {
            for (const box of print.rects)
              expect(rectGap(rect, box) * scale, id).toBeGreaterThanOrEqual(
                RADAR_CLEARANCE.label - 1e-6,
              );
            for (const circle of print.circles)
              expect(
                circleRectGap(circle, rect) * scale,
                id,
              ).toBeGreaterThanOrEqual(RADAR_CLEARANCE.labelCircle - 1e-6);
          }
        }
      },
    );
  });

  it("draws Katja's priority 10 larger than the eight 5s, and shows the size key", () => {
    const items = itemsWith(reserved(windows[0][1]));
    const tiers = bandRankedTiers(items);
    expect(tiers.get("katja")).toBe(2);
    for (const id of todayIds.filter((id) => id !== "katja"))
      expect([id, tiers.get(id)]).toEqual([id, 1]);
    expect(drawnSizeCount(items, true, (band) => hasFullLabels(band))).toBe(2);
    // All at one priority: all mid, and no key.
    const equal = items.map((item) => ({ ...item, priority: 5 }));
    expect(new Set(bandRankedTiers(equal).values())).toEqual(new Set([1]));
    expect(drawnSizeCount(equal, true, (band) => hasFullLabels(band))).toBe(1);
  });
});

describe("the live 0.4.45 workspace, every item at a stored place", () => {
  // The live slices clockwise from twelve o'clock: dig.vin, Trading Game,
  // Goforex, mcptest, Heed, ProPR (with a logo, which only changes its rim
  // tag) and solv.chat. Today as in 0.4.44; the backlog dig.vin 2, mcptest 2, Heed 1 and ProPR 1, the
  // hidden item left off the radar. Every item has a stored `layout_pos`,
  // which the seeded copies #204 checked did not.
  const loads = [1.9, 3.7, 2.8, 1, 1, 2.8, 1.9];
  const edges = [0, 250.25, 266.5, 282.75, 325];
  const size = (width: number, height: number) => ({ width, height });
  const oneLine = (width: number, narrow?: number, tight = width) => ({
    full: size(width, 14),
    ...(narrow && { narrow: size(narrow, 28) }),
    short: size(width, 14),
    tight: size(tight, 14),
  });
  const twoLines = (width: number, short: number, tight: number, sub = 0) => ({
    full: size(width, 28 + sub),
    short: size(short, 14 + sub),
    tight: size(tight, 14 + sub),
  });
  const backlog = {
    full: size(73, 13),
    short: size(73, 13),
    tight: size(73, 13),
  };
  type Spec = [
    id: string,
    band: "today" | "backlog",
    sector: number,
    priority: number,
    label: Partial<Record<LabelVariant, LabelSize>>,
    needs?: boolean,
    token?: [number, Partial<Record<LabelVariant, LabelSize>>],
  ];
  const specs: Spec[] = [
    ["russian", "today", 2, 5, oneLine(115, 71, 50)],
    ["handoff-goforex", "today", 2, 5, oneLine(108, 61, 69), true],
    ["twitter", "today", 5, 5, twoLines(81, 132, 46)],
    [
      "katja",
      "today",
      5,
      10,
      twoLines(81, 116, 43),
      false,
      [15, twoLines(81, 116, 43, 13)],
    ],
    ["solv-admin", "today", 6, 5, twoLines(85, 129, 41)],
    ["analytics", "today", 0, 5, oneLine(112, 60, 68)],
    ["ios", "today", 1, 5, oneLine(68)],
    ["handoff-trading", "today", 1, 5, oneLine(108, 61, 69), true],
    [
      "zupaflow",
      "today",
      1,
      5,
      twoLines(111, 141, 80),
      false,
      [8.5, twoLines(111, 141, 80, 13)],
    ],
    ...(
      [
        [0, 5],
        [0, 5],
        [3, 5],
        [3, 5],
        [4, 5],
        [5, 5],
      ] as const
    ).map(([sector, priority], index): Spec => [
      `backlog-${index}`,
      "backlog",
      sector,
      priority,
      backlog,
    ]),
  ];
  const itemsWith = (
    weights: readonly number[],
    place: (id: string) => Position | undefined,
  ) =>
    specs.map(([id, band, sector, priority, label, needs, token]) => ({
      id,
      priority,
      position: place(id),
      cell: { band, sector, sectors: weights.length, weights } as Cell,
      label,
      badge: Boolean(needs),
      attention: needs ? 2 : 0,
      ...(token && { token: { radius: token[0], label: token[1] } }),
    }));
  const scale = 0.704211;
  const weights = (() => {
    const items = itemsWith(loads, () => undefined);
    const tiers = bandRankedTiers(items);
    return reservedSliceWeights(
      loads,
      loads.map((_, sector) =>
        overviewSliceNeed(
          items.filter(({ cell }) => cell.sector === sector),
          tiers,
          0.709432,
          edges,
          sector === 0,
        ),
      ),
    );
  })();
  /** Stored places as an earlier layout or drag left them, one set a seed. */
  const storedPlaces = (seed: number) => {
    let state = seed;
    const next = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const places = new Map(
      specs.map(([id]) => [id, { angle: next(), radius: next() }]),
    );
    return (id: string) => places.get(id);
  };
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8];
  const todayIds = specs
    .filter(([, band]) => band === "today")
    .map(([id]) => id);

  it.each(seeds)(
    "keeps ProPR's labels, and every Today title, under their bubbles (stored places %i)",
    (seed) => {
      // Live regression (0.4.45): with a stored place on every item,
      // "Set up hosted propr for Katja" and "Twitter publish release notes"
      // flipped above their bubbles, though there was room below: a stored
      // place pinned each bubble wherever any label fitted, and the search
      // that spreads a slice's bubbles to keep their titles below only moved
      // bubbles without one.
      const layout = layoutRadar(
        itemsWith(weights, storedPlaces(seed)),
        scale,
        {
          edges,
        },
      );
      for (const id of todayIds) {
        const label = layout.placements.get(id)!.label;
        expect([id, label?.side]).toEqual([id, "below"]);
      }
      for (const id of ["twitter", "katja"])
        expect([id, layout.placements.get(id)!.label?.variant]).toEqual([
          id,
          "full",
        ]);
    },
  );

  it("keeps a stored place where every title still fits under its bubble", () => {
    // A bubble the user placed stays where it is unless that costs a title.
    const places = storedPlaces(1);
    const free = layoutRadar(
      itemsWith(weights, () => undefined),
      scale,
      {
        edges,
      },
    );
    const stored = (id: string) =>
      id === "solv-admin" ? free.placements.get(id)!.position : places(id);
    const layout = layoutRadar(itemsWith(weights, stored), scale, { edges });
    expect(layout.placements.get("solv-admin")!.position).toEqual(
      free.placements.get("solv-admin")!.position,
    );
  });

  it.each(seeds)(
    "keeps every line of a two-line label 6 px from every other bubble's outline (stored places %i)",
    (seed) => {
      // Live regression (0.4.45): "zupaflow integration", the second line
      // of Trading Game's two-line label, sat 2 to 3 px above the "Test iOS
      // app" bubble as drawn. Each line, the last one included, keeps the
      // clearance from the outline, half of whose stroke lies outside the
      // bubble's radius.
      const layout = layoutRadar(
        itemsWith(weights, storedPlaces(seed)),
        scale,
        {
          edges,
        },
      );
      for (const id of todayIds) {
        const [rect] = layout.footprints.get(id)!.rects;
        if (!rect) continue;
        const line = 14 / scale;
        for (let top = rect.top; top < rect.bottom - 1e-9; top += line) {
          const lineRect = {
            ...rect,
            top,
            bottom: Math.min(rect.bottom, top + line),
          };
          for (const [other, print] of layout.footprints) {
            if (other === id) continue;
            for (const circle of print.circles)
              expect(
                circleRectGap(circle, lineRect) * scale - DOT_OUTLINE / 2,
                `${id}/${other}`,
              ).toBeGreaterThanOrEqual(RADAR_CLEARANCE.labelCircle - 1e-6);
          }
        }
      }
    },
  );

  it.each(seeds)(
    "keeps 4 px between the ring labels and every outer dot's outline (stored places %i)",
    (seed) => {
      // Live regression (0.4.45): the BACKLOG ring label sat squeezed
      // between dig.vin's two dots.
      const layout = layoutRadar(
        itemsWith(weights, storedPlaces(seed)),
        scale,
        {
          edges,
        },
      );
      for (const [id, print] of layout.footprints) {
        if (!id.startsWith("backlog")) continue;
        for (const pill of layout.pills)
          expect(
            circleRectGap(print.circles[0], pill) * scale - DOT_OUTLINE / 2,
            id,
          ).toBeGreaterThanOrEqual(RADAR_CLEARANCE.pill - 1e-6);
      }
    },
  );
});
