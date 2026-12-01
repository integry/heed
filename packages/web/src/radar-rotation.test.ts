import { expect, it } from "vitest";
import {
  recordRotationSample,
  rotationAnimation,
  rotationRelease,
  rotationVelocity,
  type RotationSample,
} from "./radar-rotation";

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
