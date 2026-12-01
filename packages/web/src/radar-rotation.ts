const LEGACY_KEY = "heed.radarRotation";
const STEPS_KEY = "heed.radarRotationSteps";
const SAMPLE_WINDOW = 100;
const FLICK_SPEED = 0.35; // Degrees per millisecond.
const FLICK_PROJECTION_MS = 210;
const TURN = 360;
const BOUNDARY_EPSILON = 1e-9;

export function readRotationSteps(sectorAngle: number) {
  try {
    const saved = localStorage.getItem(STEPS_KEY);
    if (saved !== null && Number.isSafeInteger(Number(saved)))
      return Number(saved);
    const legacy = localStorage.getItem(LEGACY_KEY);
    const angle = Number(legacy);
    if (legacy !== null && Number.isFinite(angle)) {
      const steps = Math.round((angle % TURN) / sectorAngle);
      saveRotationSteps(steps);
      return steps;
    }
  } catch {
    // Rotation remains available when storage is disabled.
  }
  return 0;
}

export function saveRotationSteps(steps: number) {
  try {
    localStorage.setItem(STEPS_KEY, String(steps));
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    // Rotation remains available when storage is disabled.
  }
}

export type RotationSample = { angle: number; time: number };

export function recordRotationSample(
  samples: RotationSample[],
  angle: number,
  time: number,
) {
  samples.push({ angle, time });
  // Keep the sample just before the window so we can interpolate its start.
  while (samples.length > 2 && samples[1].time <= time - SAMPLE_WINDOW)
    samples.shift();
}

export function rotationVelocity(samples: readonly RotationSample[]) {
  const end = samples.at(-1)!;
  const start = samples[0];
  const elapsed = end.time - start.time;
  if (elapsed < 8) return 0;
  if (elapsed <= SAMPLE_WINDOW) return (end.angle - start.angle) / elapsed;
  const next = samples[1];
  const cutoff = end.time - SAMPLE_WINDOW;
  const fraction = (cutoff - start.time) / (next.time - start.time);
  const angle = start.angle + fraction * (next.angle - start.angle);
  return (end.angle - angle) / SAMPLE_WINDOW;
}

export function rotationRelease(
  start: number,
  angle: number,
  sectorAngle: number,
  direction: number,
  velocity: number,
) {
  // Work in the turning direction, where both the position and speed increase.
  const forward = angle * direction;
  const nextBoundary = (degrees: number) =>
    Math.floor(degrees / sectorAngle + BOUNDARY_EPSILON) + 1;
  const minimum = Math.max(
    Math.ceil((start * direction) / sectorAngle + 1 - BOUNDARY_EPSILON),
    nextBoundary(forward),
  );
  const speed = velocity * direction;
  if (speed < FLICK_SPEED)
    return { steps: direction * minimum, coastDistance: 0, speed: 0 };

  const projection = Math.min(TURN, speed * FLICK_PROJECTION_MS);
  const lastBoundary = Math.floor(
    (forward + TURN) / sectorAngle + BOUNDARY_EPSILON,
  );
  const target = Math.max(
    minimum,
    Math.min(lastBoundary, nextBoundary(forward + projection)),
  );
  return {
    steps: direction * target,
    coastDistance: Math.min(
      projection * 0.75,
      (target * sectorAngle - forward) * 0.8,
    ),
    speed,
  };
}

export function rotationAnimation(
  from: number,
  to: number,
  sectorAngle: number,
  coastDistance = 0,
  speed = 0,
) {
  const direction = Math.sign(to - from);
  const distance = Math.abs(to - from);
  const settleDuration = Math.min(
    450,
    250 + (200 * (distance - coastDistance)) / sectorAngle,
  );
  // A cubic with a flat end decelerates throughout when its initial tangent
  // is between 1.5 and 3 times the average speed. Coast farther if needed
  // so that the settle can decelerate within the allotted time.
  const exitSpeed = 0.75 * speed;
  const coast = coastDistance
    ? Math.max(coastDistance, distance - (exitSpeed * settleDuration) / 1.5)
    : 0;
  const settleDistance = distance - coast;
  const settleSpeed = Math.min(
    exitSpeed,
    (3 * settleDistance) / settleDuration,
  );
  const coastDuration = coast ? (2 * coast) / (speed + settleSpeed) : 0;
  const slope = coast ? (settleSpeed * settleDuration) / settleDistance : 3;

  return {
    duration: coastDuration + settleDuration,
    angleAt(elapsed: number) {
      if (elapsed < coastDuration) {
        const deceleration = (speed - settleSpeed) / coastDuration;
        return (
          from +
          direction * (speed * elapsed - (deceleration * elapsed ** 2) / 2)
        );
      }
      const t = Math.min(1, (elapsed - coastDuration) / settleDuration);
      // Cubic Hermite ease-out with the coast's final velocity as its initial
      // tangent and zero velocity at the resting boundary.
      const ease = t * t * (3 - 2 * t) + slope * t * (1 - t) ** 2;
      return from + direction * (coast + settleDistance * ease);
    },
  };
}
