import { expect, it } from "vitest";
import {
  previewProjectOrder,
  rimDropSector,
  rimMove,
  rimStep,
  rotationStepsAfterReorder,
  sectorAtAngle,
  topSector,
} from "./radar-project-order";

const ids = (...names: string[]) => names.map((id) => ({ id }));
const degrees = (value: number) => (value * Math.PI) / 180;

it("finds the sector under an angle on the turned globe", () => {
  // Four sectors start at the top and run clockwise.
  expect(sectorAtAngle(degrees(-80), 0, 4)).toMatchObject({ sector: 0 });
  expect(sectorAtAngle(degrees(45), 0, 4)).toMatchObject({ sector: 1 });
  expect(sectorAtAngle(degrees(225), 0, 4)).toMatchObject({ sector: 3 });
  // A quarter turn moves sector 0 to the right.
  expect(sectorAtAngle(degrees(45), 90, 4)).toMatchObject({ sector: 0 });
  expect(sectorAtAngle(degrees(45), -270, 4).sector).toBe(0);
});

it("never drops onto Inbox", () => {
  const order = ids("a", "inbox", "b", "c");
  expect(rimDropSector(order, degrees(10), 0)).toBe(0);
  expect(rimDropSector(order, degrees(80), 0)).toBe(2);
});

it("previews a move with Inbox fixed and the others shifting", () => {
  const order = ids("a", "inbox", "b", "c");
  expect(previewProjectOrder(order, "c", 0).map(({ id }) => id)).toEqual([
    "c",
    "inbox",
    "a",
    "b",
  ]);
  expect(previewProjectOrder(order, "a", 3).map(({ id }) => id)).toEqual([
    "b",
    "inbox",
    "c",
    "a",
  ]);
  expect(previewProjectOrder(order, "a", 0)).toBe(order);
});

it("sends one placement against the new neighbour, or nothing", () => {
  const order = ids("inbox", "a", "b", "c");
  expect(rimMove(order, ids("inbox", "c", "a", "b"), "c")).toEqual({
    before: "a",
  });
  expect(rimMove(order, ids("inbox", "b", "a", "c"), "a")).toEqual({
    after: "b",
  });
  expect(rimMove(order, order, "a")).toBeNull();
  expect(rimStep(order, "a", -1)).toBeNull();
  expect(rimStep(order, "a", 1)).toEqual({ after: "b" });
  expect(rimStep(order, "c", -1)).toEqual({ before: "b" });
});

it("adjusts rotation steps so the top sector keeps its project", () => {
  const before = ["inbox", "a", "b", "c"];
  // One step clockwise puts the last sector at the top.
  expect(topSector(1, 4)).toBe(3);
  expect(topSector(-1, 4)).toBe(1);
  expect(topSector(0, 4)).toBe(0);
  const after = ["inbox", "c", "a", "b"];
  const steps = rotationStepsAfterReorder(1, before, after);
  expect(after[topSector(steps, 4)]).toBe("c");
  expect(steps).toBe(3);
  // Steps stay near the old angle instead of spinning a full turn.
  expect(rotationStepsAfterReorder(-7, before, after)).toBe(-5);
  // Unrelated changes keep the steps.
  expect(rotationStepsAfterReorder(2, before, ["inbox", "a", "b"])).toBe(2);
  expect(rotationStepsAfterReorder(2, before, before)).toBe(2);
});
