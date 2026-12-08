import { expect, it } from "vitest";
import {
  recordRotationSample,
  rotationAnimation,
  rotationGrid,
  rotationRelease,
  rotationVelocity,
  type RotationSample,
} from "./radar-rotation";
import { sliceMiddle, sliceWeight } from "./radar-geometry";
import { topSector } from "./radar-project-order";

it.each([
  [0, 4, 1, 1],
  [0, -4, -1, -1],
  [0, 201, 1, 3],
  [0, -201, -1, -3],
  [90, 180, 1, 3],
  [27, 35, 1, 2],
  [27, 18, -1, -1],
])(
  "snaps from %i° through %i° in direction %i to step %i",
  (start, end, direction, steps) => {
    expect(rotationRelease(start, end, 90, direction, 0)).toEqual({
      steps,
      coastDistance: 0,
      speed: 0,
    });
  },
);

it("uses the last 100 ms of motion and drops momentum after a pause", () => {
  const samples: RotationSample[] = [];
  for (const [time, turn] of [
    [0, 0],
    [100, 30],
    [150, 70],
    [180, 100],
  ])
    recordRotationSample(samples, turn, time);
  expect(rotationVelocity(samples)).toBeCloseTo(0.76);
  recordRotationSample(samples, 100, 300);
  expect(rotationVelocity(samples)).toBe(0);
});

it.each([1, -1])(
  "adds momentum in direction %i and caps travel at one turn",
  (direction) => {
    expect(
      rotationRelease(0, 12 * direction, 60, direction, direction).steps,
    ).toBe(4 * direction);
    const release = rotationRelease(
      0,
      12 * direction,
      60,
      direction,
      10 * direction,
    );
    expect(release.steps).toBe(6 * direction);
    const animation = rotationAnimation(
      12 * direction,
      release.steps * 60,
      60,
      release.coastDistance,
      release.speed,
    );
    expect(animation.angleAt(0)).toBe(12 * direction);
    expect(animation.angleAt(animation.duration)).toBe(360 * direction);
    let prev = animation.angleAt(0) * direction;
    for (let ms = 1; ms < animation.duration; ms++) {
      const angle = animation.angleAt(ms) * direction;
      expect(angle).toBeGreaterThanOrEqual(prev);
      expect(angle).toBeLessThanOrEqual(360);
      prev = angle;
    }
  },
);

it("decelerates continuously through the transition from coast to settle", () => {
  const release = rotationRelease(0, 40, 90, 1, 0.36);
  const animation = rotationAnimation(
    40,
    release.steps * 90,
    90,
    release.coastDistance,
    release.speed,
  );
  const initialSpeed = animation.angleAt(0.01) - animation.angleAt(0);
  expect(initialSpeed / 0.01).toBeCloseTo(release.speed);
  let speed = animation.angleAt(1) - animation.angleAt(0);
  for (let ms = 1; ms < animation.duration - 1; ms++) {
    const nextSpeed = animation.angleAt(ms + 1) - animation.angleAt(ms);
    expect(nextSpeed).toBeLessThanOrEqual(speed);
    expect(speed - nextSpeed).toBeLessThan(0.006);
    speed = nextSpeed;
  }
  expect(speed).toBeLessThan(0.006);
});

it("rests on slices of different widths with each step centring a slice at the top", () => {
  const weights = [0, 3, 1].map(sliceWeight);
  const grid = rotationGrid(weights);
  let previous = -Infinity;
  for (let steps = -5; steps <= 5; steps++) {
    const angle = grid.angleOf(steps);
    expect(angle).toBeGreaterThan(previous);
    previous = angle;
    // The slice the steps name sits centred on twelve o'clock.
    const middle =
      sliceMiddle(topSector(steps, 3), 3, weights) + (angle * Math.PI) / 180;
    expect(Math.cos(middle)).toBeCloseTo(0);
    expect(Math.sin(middle)).toBeCloseTo(-1);
    expect(grid.floor(angle)).toBe(steps);
    expect(grid.ceil(angle)).toBe(steps);
    expect(grid.nearest(angle + 0.1)).toBe(steps);
    expect(grid.floor(angle + 0.1)).toBe(steps);
    expect(grid.ceil(angle + 0.1)).toBe(steps + 1);
  }
  expect(grid.angleOf(3)).toBe(360);
  // Equal slices keep the old even steps.
  expect(rotationGrid(4).angleOf(3)).toBeCloseTo(270);
});

it("snaps a release to the next slice boundary on the variable grid", () => {
  const grid = rotationGrid([0, 3, 1].map(sliceWeight));
  // A small turn either way moves one slice.
  expect(rotationRelease(0, 5, grid, 1, 0).steps).toBe(1);
  expect(rotationRelease(0, -5, grid, -1, 0).steps).toBe(-1);
  // Past the first boundary, the next one in the turning direction.
  const past = grid.angleOf(1) + 1;
  expect(rotationRelease(0, past, grid, 1, 0).steps).toBe(2);
  // A flick coasts further, but never more than a turn.
  const flick = rotationRelease(0, 5, grid, 1, 2);
  expect(flick.steps).toBeGreaterThan(1);
  expect(grid.angleOf(flick.steps)).toBeLessThanOrEqual(5 + 360);
  expect(flick.coastDistance).toBeGreaterThan(0);
});
