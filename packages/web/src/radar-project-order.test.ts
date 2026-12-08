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
  // Four sectors run clockwise from the one centred at the top.
  expect(sectorAtAngle(degrees(-80), 0, 4)).toMatchObject({ sector: 0 });
  expect(sectorAtAngle(degrees(-90), 0, 4).fraction).toBeCloseTo(0.5);
  expect(sectorAtAngle(degrees(0), 0, 4)).toMatchObject({ sector: 1 });
  expect(sectorAtAngle(degrees(180), 0, 4)).toMatchObject({ sector: 3 });
  // A quarter turn moves sector 0 to the right.
  expect(sectorAtAngle(degrees(10), 90, 4)).toMatchObject({ sector: 0 });
  expect(sectorAtAngle(degrees(10), -270, 4).sector).toBe(0);
});

it("finds sectors of different widths", () => {
  // The first slice is three times as wide, and still centred at the top.
  const weights = [3, 1, 1, 1];
  expect(sectorAtAngle(degrees(-90), 0, 4, weights).fraction).toBeCloseTo(0.5);
  expect(sectorAtAngle(degrees(-20), 0, 4, weights).sector).toBe(0);
  expect(sectorAtAngle(degrees(10), 0, 4, weights).sector).toBe(1);
  expect(sectorAtAngle(degrees(-170), 0, 4, weights).sector).toBe(0);
  expect(sectorAtAngle(degrees(150), 0, 4, weights).sector).toBe(3);
  expect(rimDropSector(ids("a", "b", "c", "d"), degrees(10), 0, weights)).toBe(
    1,
  );
});

it("never drops onto Inbox", () => {
  const order = ids("a", "inbox", "b", "c");
  expect(rimDropSector(order, degrees(-35), 0)).toBe(0);
  expect(rimDropSector(order, degrees(80), 0)).toBe(2);
});

it("previews a move with Inbox fixed and the others shifting", () => {
  const order = ids("a", "inbox", "b", "c", "d");
  expect(previewProjectOrder(order, "d", 2).map(({ id }) => id)).toEqual([
    "a",
    "inbox",
    "d",
    "b",
    "c",
  ]);
  // Crossing Inbox shifts the project beside it across.
  expect(previewProjectOrder(order, "a", 3).map(({ id }) => id)).toEqual([
    "b",
    "inbox",
    "c",
    "a",
    "d",
  ]);
  expect(previewProjectOrder(order, "a", 0)).toBe(order);
});

it("resolves a drop at the wrap so no other project changes neighbours", () => {
  const order = ids("clients", "goforex", "heed", "inbox", "mcptest");
  const seeded = [...order, ...ids("propr", "zupaflow")];
  const names = (list: readonly { id: string }[]) => list.map(({ id }) => id);
  // Propr over Clients' sector or Zupaflow's: both mean the gap between them.
  for (const sector of [0, 6])
    expect(names(previewProjectOrder(seeded, "propr", sector))).toEqual([
      "clients",
      "goforex",
      "heed",
      "inbox",
      "mcptest",
      "zupaflow",
      "propr",
    ]);
  expect(
    rimMove(seeded, previewProjectOrder(seeded, "propr", 0), "propr"),
  ).toEqual({ after: "zupaflow" });
  // A project before Inbox goes first instead of last.
  expect(names(previewProjectOrder(seeded, "goforex", 6))).toEqual([
    "goforex",
    "clients",
    "heed",
    "inbox",
    "mcptest",
    "propr",
    "zupaflow",
  ]);
  // Already in the wrap gap: nothing moves.
  expect(previewProjectOrder(order, "mcptest", 0)).toBe(order);
  expect(previewProjectOrder(order, "clients", 4)).toBe(order);
  // Without Inbox in the middle, both ends keep the ring; the pointer wins.
  const edge = ids("inbox", "a", "b", "c");
  expect(names(previewProjectOrder(edge, "c", 1))).toEqual([
    "inbox",
    "c",
    "a",
    "b",
  ]);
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
  expect(rimStep(order, "a", 1)?.move).toEqual({ after: "b" });
  expect(rimStep(order, "c", -1)?.move).toEqual({ after: "a" });
  expect(rimStep(ids("inbox", "a"), "a", 1)).toBeNull();
});

it("steps around the wrap with Alt+Arrow, keeping the other neighbours", () => {
  const names = (list: readonly { id: string }[]) => list.map(({ id }) => id);
  // First, after Inbox: one sector back passes Inbox to the last sector.
  const edge = ids("inbox", "a", "b", "c");
  expect(rimStep(edge, "a", -1)?.move).toEqual({ after: "c" });
  expect(names(rimStep(edge, "c", 1)!.order)).toEqual(["inbox", "c", "a", "b"]);
  // Inbox in the middle: the wrap gap goes to whichever end keeps Inbox's
  // neighbours, and the end already in that gap passes on to the next sector.
  const order = ids("a", "b", "inbox", "c", "d");
  expect(rimStep(order, "b", -1)?.move).toEqual({ before: "a" });
  expect(rimStep(order, "c", 1)?.move).toEqual({ after: "d" });
  expect(names(rimStep(order, "d", 1)!.order)).toEqual([
    "a",
    "d",
    "inbox",
    "b",
    "c",
  ]);
  expect(names(rimStep(order, "a", -1)!.order)).toEqual([
    "b",
    "c",
    "inbox",
    "a",
    "d",
  ]);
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
  // A top project crossing the wrap turns the globe the short way, not by
  // nearly a full turn.
  const ring = ["a", "b", "inbox", "c", "d"];
  expect(topSector(1, 5)).toBe(4);
  expect(
    rotationStepsAfterReorder(1, ring, ["d", "a", "inbox", "b", "c"]),
  ).toBe(0);
  expect(rotationStepsAfterReorder(0, ["a", "b", "c"], ["b", "c", "a"])).toBe(
    1,
  );
  // Unrelated changes keep the steps.
  expect(rotationStepsAfterReorder(2, before, ["inbox", "a", "b"])).toBe(2);
  expect(rotationStepsAfterReorder(2, before, before)).toBe(2);
});
