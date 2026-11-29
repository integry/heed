import { expect, it } from "vitest";
import { demoGoal, demoProjects, radarDemoItems } from "./radar-test-data.mjs";
import { radarBandsFor } from "@heedwork/core";
import {
  bubbleRadius,
  cellPoint,
  cellPosition,
  CENTER,
  GOAL_RADIUS,
  labelWidth,
  layoutGoal,
  layoutRadar,
  polar,
  overlapsRingLabel,
  priorityForRadius,
  RADAR_BANDS,
  RADAR_LABEL_FONT,
  RADAR_RADIUS,
  radarDrop,
  radarViewport,
  readRadarPosition,
  seedPosition,
  snapStart,
  targetCell,
  type Cell,
} from "./radar-geometry";
import {
  bubbleLabel,
  outsideLabels,
  radarTimeBadge,
  wrapLines,
} from "./radar-labels";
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
  const position = { angle: 0.3, radius: 0.75 };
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
    const formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone: "UTC",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });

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
      expect(layout.visibleBands).toEqual(RADAR_BANDS);
      expect(layoutRadar([...nodes].reverse(), scale)).toEqual(layout);
      const bubbles = nodes.map(({ id, cell, priority }) => {
        const placement = layout.placements.get(id)!;
        const point = cellPoint(cell, placement.position);
        const radius = bubbleRadius(priority) * placement.scale;
        expect(targetCell(point, demoProjects.length)).toEqual(cell);
        expect(
          Math.hypot(point.x - CENTER.x, point.y - CENTER.y) + radius,
        ).toBeLessThanOrEqual(RADAR_RADIUS);
        expect(overlapsRingLabel(point, radius, scale * 0.65)).toBe(false);
        const item = itemMap.get(id)!;
        return {
          id,
          point,
          radius,
          title: item.title,
          ...radarTimeBadge(item, formatter),
        };
      });
      const callouts = outsideLabels(bubbles, scale, layout.visibleBands);
      expect(
        outsideLabels([...bubbles].reverse(), scale, layout.visibleBands),
      ).toEqual(callouts);
      if (!dense) expect(callouts.size).toBeGreaterThan(0);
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
      for (const { x, y, halfWidth, halfHeight, lines } of callouts.values()) {
        expect(lines.length).toBeLessThanOrEqual(2);
        for (const { point, radius } of bubbles) {
          if (
            Math.hypot(
              Math.max(0, Math.abs(point.x - x) - halfWidth),
              Math.max(0, Math.abs(point.y - y) - halfHeight),
            ) < radius
          ) {
            throw Error(`Callout covers a bubble at ${width}px`);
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
  [16, 280, ["today", "later", "backlog"]],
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
      expect(
        overlapsRingLabel(point, radius, scale * 0.65, layout.visibleBands),
      ).toBe(false);
      return { point, radius };
    });
    expect(
      Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y),
    ).toBeGreaterThanOrEqual(a.radius + b.radius);
  },
);

it.each([
  "Katja onboarding",
  "Broker research",
  "Reddit launch posts",
  "Trading game integration API",
])("shows a readable title for %s at overview and detail scales", (title) => {
  const item = {
    id: "title",
    title,
    point: { x: CENTER.x - 50, y: CENTER.y },
    radius: 18,
    stamp: null,
    badge: null,
  };
  for (const scale of [0.45, 1, 2]) {
    const callout = outsideLabels([item], scale, []).get(item.id);
    const lines =
      callout?.lines ??
      bubbleLabel(title, null, null, item.radius, scale).lines;
    expect(lines.join(" ")).toBe(title);
    if (scale < 2) expect(callout?.lines.length).toBeGreaterThan(0);
  }
});

it.each([
  {
    title: "Katja onboarding",
    boundary: RADAR_RADIUS,
    expected: "Fixed 09:00",
  },
  { title: "Review", boundary: 305, expected: "Fixed" },
])(
  "keeps the standalone $expected callout for $title",
  ({ title, boundary, expected }) => {
    const item = {
      id: "timed",
      title,
      point: { x: 400, y: 665 },
      radius: 10,
      stamp: "Fixed 09:00",
      badge: "Fixed",
    };
    const neighbor = {
      id: "neighbor",
      title: "Ops",
      point: { x: 400, y: 605 },
      radius: 40,
      stamp: null,
      badge: null,
    };
    expect(
      bubbleLabel(title, item.stamp, item.badge, item.radius, 1).visibleBadge,
    ).toBeUndefined();
    expect(
      outsideLabels([item, neighbor], 1, RADAR_BANDS, [], boundary).get(
        item.id,
      ),
    ).toMatchObject({ lines: [], stamp: expected });
  },
);

it("truncates callouts at word boundaries and keeps at least ten letters", () => {
  const title = "Review payment reconciliation alerts and retry behavior";
  const item = {
    id: "long",
    title,
    point: CENTER,
    radius: 12,
    stamp: null,
    badge: null,
  };
  const lines = outsideLabels([item], 1, []).get(item.id)!.lines;
  const shortened = lines.join(" ");
  expect(lines).toHaveLength(2);
  expect(shortened).toMatch(/…$/u);
  const prefix = shortened.slice(0, -1);
  expect(title.startsWith(prefix + " ")).toBe(true);
  expect(prefix.replace(/ /gu, "").length).toBeGreaterThanOrEqual(10);
});

it.each([
  "abcdefghijklmnopqrstuvwxyz0123456789",
  "Build abcdefghijklmnopqrstuvwxyz0123456789",
])(
  "keeps a visible callout when a long token blocks wrapping in %s",
  (title) => {
    const item = {
      id: "long-token",
      title,
      point: CENTER,
      radius: 18,
      stamp: null,
      badge: null,
    };
    expect(bubbleLabel(title, null, null, item.radius, 1).lines).toEqual([]);
    const callout = outsideLabels([item], 1, []).get(item.id);
    expect(callout).toBeDefined();
    const shortened = callout!.lines.join(" ");
    expect(shortened).toMatch(/…$/u);
    const prefix = shortened.slice(0, -1);
    expect(title.startsWith(prefix)).toBe(true);
    expect(prefix.replace(/ /gu, "").length).toBeGreaterThanOrEqual(10);
    for (const line of callout!.lines) {
      expect(labelWidth(line, RADAR_LABEL_FONT)).toBeLessThanOrEqual(145);
    }
  },
);

it("places a callout clear of reserved badge space regardless of item order", () => {
  const item = {
    id: "parent",
    title: "Katja onboarding",
    point: CENTER,
    radius: 20,
    stamp: null,
    badge: null,
  };
  const reserved = [
    { x: CENTER.x + 90, y: CENTER.y, halfWidth: 50, halfHeight: 5 },
    { x: CENTER.x - 90, y: CENTER.y, halfWidth: 50, halfHeight: 5 },
    { x: CENTER.x, y: CENTER.y - 30, halfWidth: 15, halfHeight: 7 },
  ];
  const childBadge = {
    x: CENTER.x,
    y: CENTER.y + 30,
    halfWidth: 15,
    halfHeight: 7,
  };
  const below = outsideLabels([item], 1, [], reserved).get(item.id)!;
  expect(below.x).toBe(CENTER.x);
  expect(below.y).toBeGreaterThan(CENTER.y);
  const badges = [...reserved, childBadge];
  const unrelated = {
    ...item,
    id: "other",
    point: { x: 520, y: 195 },
    title: "API",
  };
  const labels = outsideLabels([item, unrelated], 1, [], badges);
  const label = labels.get(item.id)!;
  expect(Math.abs(label.x - childBadge.x)).toBeGreaterThanOrEqual(
    label.halfWidth + childBadge.halfWidth,
  );
  expect(labels).toEqual(
    outsideLabels([{ ...unrelated, title: "Ops" }, item], 1, [], badges),
  );
});

it("lets a bubble callout use space reserved only by a hidden ring label", () => {
  const item = {
    id: "a",
    title: "Review payment reconciliation",
    point: { x: 330, y: 240 },
    radius: 10,
    stamp: null,
    badge: null,
  };
  expect(outsideLabels([item], 1, RADAR_BANDS).get(item.id)!.x).toBeLessThan(
    item.point.x,
  );
  expect(
    outsideLabels([item], 1, ["today", "later", "backlog"]).get(item.id)!.x,
  ).toBeGreaterThan(item.point.x);
});

it("wraps a long title onto three lines in a large bubble", () => {
  expect(wrapLines("Plan the quarterly review", 75, 11, 3)).toEqual([
    "Plan the",
    "quarterly",
    "review",
  ]);
  const fitted = bubbleLabel("Plan the quarterly review", null, null, 36, 1);
  expect(fitted.lines.join(" ")).toBe("Plan the quarterly review");
});

it("snaps a new item's placeholder so a default bubble fits inside its cell", () => {
  const size = bubbleRadius(5);
  const cell: Cell = { band: "later", sector: 2, sectors: 5 };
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
    expect(from - radius).toBeGreaterThanOrEqual(177 - 1e-9);
    expect(from + radius).toBeLessThanOrEqual(251 + 1e-9);
    const angle = cellPosition(cell, point).angle;
    const edge = Math.min(angle, 1 - angle) * ((2 * Math.PI) / 5) * from;
    expect(edge).toBeGreaterThanOrEqual(radius - 1e-6);
  }

  // A thin wedge at the centre takes a smaller bubble that still fits.
  const wedge: Cell = { band: "today", sector: 0, sectors: 12 };
  const { point, radius } = snapStart(CENTER, wedge);
  const from = Math.hypot(point.x - CENTER.x, point.y - CENTER.y);
  expect(radius).toBeLessThan(size);
  expect(from * Math.sin(Math.PI / 12)).toBeGreaterThanOrEqual(radius - 1e-6);
  expect(from + radius).toBeLessThanOrEqual(103 + 1e-6);

  // Inside an item the bubble stays within the item's circle.
  const outside = { x: CENTER.x + 400, y: CENTER.y };
  expect(snapStart(outside, null)).toEqual({
    point: { x: CENTER.x + GOAL_RADIUS - size, y: CENTER.y },
    radius: size,
  });
});
