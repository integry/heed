import { expect, it } from "vitest";
import { CENTER, RADAR_RADIUS, labelReach } from "./radar-geometry";
import { footprintsClear } from "./radar-packing";
import {
  PHONE_EDGES,
  phoneLayout,
  phoneSelection,
  phoneTodayTag,
} from "./radar-phone";

function day(count: number, sectors: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: String(i),
    priority: 5,
    attention: i < 5 ? 3 : 0,
    label: {
      full: { width: 96, height: 14 },
      short: { width: 62, height: 14 },
    },
    cell: { band: "today" as const, sector: i % sectors, sectors },
  }));
}

it.each([1, 3, 5, 8])(
  "protects the five questions and their badges on a heavy day across %i projects",
  (sectors) => {
    const scale = (390 - 24) / 2 / RADAR_RADIUS;
    for (const angle of [0, 45, 177]) {
      const { placements, footprints } = phoneLayout(
        day(20, sectors),
        scale,
        angle,
      );
      expect(placements.size).toBe(20);
      const shapes = [...footprints.values()];
      for (const [i, shape] of shapes.entries()) {
        expect(shape.circles.length).toBe(i < 5 ? 2 : 1);
        expect(shape.rects.length).toBe(i < 5 ? 1 : 0);
        for (const rect of shape.rects)
          expect(labelReach(rect)).toBeLessThan(PHONE_EDGES[1]);
        for (const { x, y, r } of shape.circles)
          expect(Math.hypot(x - CENTER.x, y - CENTER.y) + r).toBeLessThan(
            PHONE_EDGES[1],
          );
        for (const other of shapes.slice(0, i))
          expect(
            footprintsClear(shape, other, {
              circle: 2 / scale,
              label: 2 / scale,
              labelCircle: 2 / scale,
              pill: 0,
            }),
          ).toBe(true);
      }
    }
  },
);
it.each([320, 390])(
  "leaves room for Today, question outlines and text on %ipx phones",
  (width) => {
    const scale = (width - 24) / 2 / RADAR_RADIUS;
    const gap = {
      circle: 5 / scale,
      label: 4 / scale,
      labelCircle: 7 / scale,
      pill: 0,
    };
    for (const angle of [0, 45, 177]) {
      const layout = phoneLayout(day(22, 5), scale, angle);
      const shapes = [...layout.footprints.values()];
      const tag = { circles: [], rects: [phoneTodayTag(scale)] };
      for (const shape of shapes.slice(0, 5)) {
        expect(shape.rects).toHaveLength(1);
        expect(labelReach(shape.rects[0])).toBeLessThanOrEqual(
          PHONE_EDGES[1] - 9 / scale,
        );
        expect(footprintsClear(shape, tag, gap)).toBe(true);
        for (const other of shapes)
          if (other !== shape)
            expect(footprintsClear(shape, other, gap)).toBe(true);
      }
    }
  },
);

it("keeps ordinary labels on a sparse phone", () => {
  const { placements } = phoneLayout(
    day(2, 2).map((item) => ({ ...item, attention: 0 })),
    0.54,
    0,
  );
  expect([...placements.values()].map(({ label }) => label?.variant)).toEqual([
    "full",
    "full",
  ]);
});

it("keeps a queued question's badge in the rims and its title inside Today", () => {
  const scale = 183 / RADAR_RADIUS;
  const items = day(3, 3).map((entry, i) => ({
    ...entry,
    cell: {
      ...entry.cell,
      band: (["this-week", "later", "backlog"] as const)[i],
    },
  }));
  const { footprints } = phoneLayout(items, scale, 0);
  for (const { circles, rects } of footprints.values()) {
    const badge = circles[1];
    const radius = Math.hypot(badge.x - CENTER.x, badge.y - CENTER.y);
    expect(radius - badge.r).toBeGreaterThan(PHONE_EDGES[1]);
    expect(radius + badge.r).toBeLessThan(RADAR_RADIUS);
    expect(labelReach(rects[0])).toBeLessThan(PHONE_EDGES[1]);
  }
});

it("does not collapse saturated rim dots at one angle", () => {
  const items = day(50, 15).map((entry) => ({
    ...entry,
    attention: 0,
    cell: { ...entry.cell, sector: 0, band: "backlog" as const },
  }));
  const { placements } = phoneLayout(items, 0.55, 0);
  expect(
    new Set([...placements.values()].map(({ position }) => position.angle))
      .size,
  ).toBe(50);
});

it("makes room for the full selected title without moving dots or hiding questions", () => {
  const scale = (390 - 24) / 2 / RADAR_RADIUS;
  const layout = phoneLayout(day(20, 5), scale, 0);
  const size = { width: 85, height: 15 };
  for (const id of ["15", "10", "5", "0"]) {
    const point = layout.footprints.get(id)!.circles[0];
    const slot = phoneSelection(layout, id, size, scale);
    expect(slot).toBeDefined();
    const left = point.x + (slot!.offsetX - size.width / 2) / scale;
    const top = point.y + slot!.top / scale;
    const print = {
      circles: [],
      rects: [
        {
          left,
          top,
          right: left + size.width / scale,
          bottom: top + size.height / scale,
        },
      ],
    };
    for (const [other, shape] of layout.footprints)
      expect(
        footprintsClear(
          print,
          other === id ? { circles: shape.circles, rects: [] } : shape,
          { circle: 0, label: 2 / scale, labelCircle: 2 / scale, pill: 0 },
        ),
      ).toBe(true);
  }
});

it("sizes phone dots by priority rank without changing the equal-priority default", () => {
  const items = day(20, 5);
  const radius = (priority: number) =>
    phoneLayout(
      items.map((entry, i) => (i === 8 ? { ...entry, priority } : entry)),
      0.55,
      0,
    ).footprints.get("8")!.circles[0].r;
  expect(radius(3)).toBeLessThan(radius(5));
  expect(radius(8)).toBeGreaterThan(radius(5));
});
