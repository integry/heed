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

/**
 * The resting angles of the globe, in degrees. Step `k` turns the globe so
 * that sector `-k` (mod the sector count) sits centred at the top; with slices
 * of different widths the steps are not evenly spaced.
 */
export type RotationGrid = {
  /** How many sectors the steps walk through in one turn. */
  sectors: number;
  angleOf(steps: number): number;
  /** The last step at or before an angle. */
  floor(angle: number): number;
  /** The first step at or after an angle. */
  ceil(angle: number): number;
  /** The step nearest an angle. */
  nearest(angle: number): number;
};

/**
 * The grid for slices with these weights (sector order, clockwise from the
 * top), or for `sectors` equal slices.
 */
export function rotationGrid(
  weights: readonly number[] | number,
): RotationGrid {
  const shares =
    typeof weights === "number"
      ? Array.from({ length: Math.max(1, weights) }, () => 1)
      : weights.length
        ? weights
        : [1];
  const sectors = shares.length;
  const total = shares.reduce((sum, share) => sum + share, 0);
  // Centre of each slice, clockwise from the first slice's centre.
  const centres = [0];
  for (let index = 1; index < sectors; index++)
    centres.push(
      centres[index - 1] +
        (TURN * (shares[index - 1] + shares[index])) / (2 * total),
    );
  // A turn of `angles[r]` brings slice `-r` to the top; ascending to 360.
  const angles = [
    0,
    ...Array.from(
      { length: sectors - 1 },
      (_, index) => TURN - centres[sectors - 1 - index],
    ),
    TURN,
  ];
  const angleOf = (steps: number) => {
    const turns = Math.floor(steps / sectors);
    return turns * TURN + angles[steps - turns * sectors];
  };
  const floor = (angle: number) => {
    const turns = Math.floor(angle / TURN);
    const rest = angle - turns * TURN;
    let step = 0;
    while (step < sectors && angles[step + 1] <= rest + BOUNDARY_EPSILON)
      step++;
    return turns * sectors + step;
  };
  const ceil = (angle: number) => {
    const step = floor(angle);
    return angleOf(step) >= angle - BOUNDARY_EPSILON ? step : step + 1;
  };
  return {
    sectors,
    angleOf,
    floor,
    ceil,
    nearest(angle) {
      const below = floor(angle);
      return angle - angleOf(below) <= angleOf(below + 1) - angle
        ? below
        : below + 1;
    },
  };
}

const gridFor = (grid: RotationGrid | number) =>
  typeof grid === "number" ? rotationGrid(Math.round(TURN / grid)) : grid;

/**
 * Where a released turn rests: at least one step past where the drag started
 * and past the current angle, in the turning direction, and further for a
 * flick. `grid` is the rotation grid, or the angle of equal sectors.
 */
export function rotationRelease(
  start: number,
  angle: number,
  grid: RotationGrid | number,
  direction: number,
  velocity: number,
) {
  const steps = gridFor(grid);
  const forward = direction > 0;
  const minimum = forward
    ? Math.max(steps.ceil(start) + 1, steps.floor(angle) + 1)
    : Math.min(steps.floor(start) - 1, steps.ceil(angle) - 1);
  const speed = velocity * direction;
  if (speed < FLICK_SPEED)
    return { steps: minimum, coastDistance: 0, speed: 0 };

  const projection = Math.min(TURN, speed * FLICK_PROJECTION_MS);
  const target = forward
    ? Math.max(
        minimum,
        Math.min(
          steps.floor(angle + TURN),
          steps.floor(angle + projection) + 1,
        ),
      )
    : Math.min(
        minimum,
        Math.max(steps.ceil(angle - TURN), steps.ceil(angle - projection) - 1),
      );
  return {
    steps: target,
    coastDistance: Math.min(
      projection * 0.75,
      Math.abs(steps.angleOf(target) - angle) * 0.8,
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
