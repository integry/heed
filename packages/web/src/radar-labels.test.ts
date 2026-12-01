import { expect, it } from "vitest";
import type { Bubble } from "./RadarBubble";
import { CENTER } from "./radar-geometry";
import { radarLabelBackings } from "./radar-labels";
import { goal } from "./workspace-fixtures";

function bubble(id: string, dx: number, radius: number): Bubble {
  return {
    item: { ...goal, id },
    point: { x: CENTER.x + dx, y: CENTER.y },
    radius,
    scale: 1,
    ring: null,
    rollup: null,
    opensGoal: false,
  };
}

it("backs a title only when its inset rectangle does not fit the bubble", () => {
  const bubbles = [bubble("short", 0, 25), bubble("wide", 90, 25)];
  const sizes = new Map([
    ["short", { width: 30, height: 13 }],
    ["wide", { width: 70, height: 13 }],
  ]);
  expect(radarLabelBackings(bubbles, sizes, 1, [])).toEqual(new Set(["wide"]));
  expect(radarLabelBackings(bubbles, sizes, 2, [])).toEqual(new Set());
});

it("accounts for the drawn bubble shape", () => {
  const diamond = bubble("short", 0, 25);
  diamond.item.tags = '["ops"]';
  const sizes = new Map([["short", { width: 36, height: 22 }]]);
  expect(
    radarLabelBackings([diamond], sizes, 1, [], { ops: "diamond" }),
  ).toEqual(new Set(["short"]));
  expect(
    radarLabelBackings([diamond], sizes, 1, [], { ops: "square" }),
  ).toEqual(new Set());
});

it("backs a title that crosses a ring or overlaps another bubble or title", () => {
  const own = bubble("own", 100, 25);
  const sizes = new Map([["own", { width: 30, height: 13 }]]);
  expect(radarLabelBackings([own], sizes, 1, [114])).toEqual(new Set(["own"]));
  expect(radarLabelBackings([own], sizes, 1, [121])).toEqual(new Set());
  expect(
    radarLabelBackings([own, bubble("other", 130, 16)], sizes, 1, []),
  ).toEqual(new Set(["own"]));
  const other = bubble("other", 150, 8);
  sizes.set("other", { width: 74, height: 13 });
  expect(radarLabelBackings([own, other], sizes, 1, [])).toEqual(
    new Set(["own", "other"]),
  );
  expect(
    radarLabelBackings([own, other], sizes, 1, [], undefined, "other"),
  ).toEqual(new Set());
});
