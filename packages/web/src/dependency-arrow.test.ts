import { expect, it } from "vitest";
import { dependencyArrow } from "./RadarLens";

function parse(d: string | undefined) {
  const values = d?.match(/-?\d+(\.\d+)?(e-?\d+)?/g)?.map(Number);
  expect(values).toHaveLength(6);
  const [sx, sy, cx, cy, ex, ey] = values!;
  return {
    start: { x: sx, y: sy },
    control: { x: cx, y: cy },
    end: { x: ex, y: ey },
  };
}

const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

it("keeps the arrow between nearby bubbles, with the curve clear of both outlines", () => {
  // Radius 20, centres 50 apart: the default control point sits ~26.9 from
  // either centre, inside the 31 the selected end needs.
  const source = { point: { x: 0, y: 0 }, reach: () => 20 + 8 };
  const target = { point: { x: 50, y: 0 }, reach: () => 20 };
  const { start, control, end } = parse(dependencyArrow(source, target, 3));
  expect(distance(start, source.point)).toBeCloseTo(31);
  expect(distance(end, target.point)).toBeCloseTo(26);
  expect(distance(control, source.point)).toBeGreaterThan(31);
  expect(distance(control, target.point)).toBeGreaterThan(26);
});

it("routes overlapping bubbles too, as long as their centres differ", () => {
  const reach = () => 20;
  const d = dependencyArrow(
    { point: { x: 0, y: 0 }, reach },
    { point: { x: 4, y: 3 }, reach },
    3,
  );
  const { control } = parse(d);
  expect(distance(control, { x: 0, y: 0 })).toBeGreaterThan(23);
  expect(distance(control, { x: 4, y: 3 })).toBeGreaterThan(26);
});

it("keeps the ordinary bend for bubbles far apart", () => {
  const reach = () => 20;
  const { control } = parse(
    dependencyArrow(
      { point: { x: 0, y: 0 }, reach },
      { point: { x: 300, y: 0 }, reach },
      3,
    ),
  );
  // Bend to the left of travel by a fifth of the length.
  expect(control.x).toBeCloseTo(150);
  expect(control.y).toBeCloseTo(-60);
});
