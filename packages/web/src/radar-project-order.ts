import { INBOX_PROJECT_ID } from "@heedwork/core";

const TAU = Math.PI * 2;
/** The sector order starts at the top of the globe and runs clockwise. */
const START = -Math.PI / 2;

type Identified = { id: string };
type Placement =
  { before: string; after?: undefined } | { after: string; before?: undefined };

/** Ignore a mouse press on a rim label until it moves this far. */
export const RIM_DRAG_THRESHOLD = 6;

/**
 * The sector under an angle on screen (radians, as `atan2` measures it in the
 * SVG) when the globe is turned by `rotation` degrees, and how far across that
 * sector it is (0 to 1, clockwise).
 */
export function sectorAtAngle(
  angle: number,
  rotation: number,
  sectors: number,
) {
  const span = TAU / sectors;
  const turned = angle - (rotation * Math.PI) / 180 - START;
  const unit = ((turned % TAU) + TAU) % TAU;
  const sector = Math.min(sectors - 1, Math.floor(unit / span));
  return { sector, fraction: unit / span - sector };
}

/**
 * The sector a dragged project would take with the pointer at `angle`. Inbox
 * is never a drop target: over it, the nearer neighbouring sector wins.
 */
export function rimDropSector(
  order: readonly Identified[],
  angle: number,
  rotation: number,
) {
  const sectors = order.length;
  const { sector, fraction } = sectorAtAngle(angle, rotation, sectors);
  if (order[sector]?.id !== INBOX_PROJECT_ID) return sector;
  return (sector + (fraction < 0.5 ? -1 : 1) + sectors) % sectors;
}

/** Whether `after` keeps every project but `id` in the same cyclic order. */
function keepsNeighbours(
  before: readonly Identified[],
  after: readonly Identified[],
  id: string,
) {
  const a = before.filter((project) => project.id !== id);
  const b = after.filter((project) => project.id !== id);
  if (a.length !== b.length) return false;
  const start = b.findIndex((project) => project.id === a[0]?.id);
  return a.every(
    (project, index) => project.id === b[(start + index) % b.length]?.id,
  );
}

/**
 * The sector order with `id` moved to `sector`, Inbox staying where it is and
 * the projects between shifting one sector to open the gap.
 *
 * First and last among the other projects are the same gap on the ring: the
 * wrap between the last sector and the first. There the placement that keeps
 * every other project's neighbours wins, so a drop at the top of the globe
 * never pushes a project across Inbox.
 */
export function previewProjectOrder<T extends Identified>(
  order: readonly T[],
  id: string,
  sector: number,
): readonly T[] {
  const inbox = order.findIndex((project) => project.id === INBOX_PROJECT_ID);
  const others = order.filter((project) => project.id !== INBOX_PROJECT_ID);
  const from = others.findIndex((project) => project.id === id);
  if (from < 0 || id === INBOX_PROJECT_ID || order[sector]?.id === id)
    return order;
  const [moving] = others.splice(from, 1);
  const place = (at: number) => {
    const next = [...others];
    next.splice(at, 0, moving);
    if (inbox >= 0) next.splice(inbox, 0, order[inbox]);
    return next;
  };
  const to = Math.max(
    0,
    Math.min(others.length, sector - (inbox >= 0 && sector > inbox ? 1 : 0)),
  );
  let next = place(to);
  if (others.length && (to === 0 || to === others.length)) {
    const wrapped = place(to === 0 ? others.length : 0);
    if (
      !keepsNeighbours(order, next, id) &&
      keepsNeighbours(order, wrapped, id)
    )
      next = wrapped;
  }
  return next.every((project, index) => project.id === order[index].id)
    ? order
    : next;
}

/**
 * The move that turns `before` into `after` for project `id`, placed against
 * its new neighbour among the projects other than Inbox, or null when its
 * place is unchanged.
 */
export function rimMove(
  before: readonly Identified[],
  after: readonly Identified[],
  id: string,
): Placement | null {
  if (after.every((project, index) => project.id === before[index]?.id))
    return null;
  const others = after.filter((project) => project.id !== INBOX_PROJECT_ID);
  const at = others.findIndex((project) => project.id === id);
  if (at < 0 || others.length < 2) return null;
  return at === 0 ? { before: others[1].id } : { after: others[at - 1].id };
}

/**
 * Alt+ArrowLeft or Alt+ArrowRight: the project takes the next sector in that
 * direction, around the wrap at the ends, skipping Inbox and resolved as a
 * drop there. A sector that would leave it in place, such as the wrap gap it
 * already sits in, is passed over. Null when no other place exists.
 */
export function rimStep<T extends Identified>(
  order: readonly T[],
  id: string,
  step: -1 | 1,
): { move: Placement; order: readonly T[] } | null {
  const sectors = order.length;
  const from = order.findIndex((project) => project.id === id);
  if (from < 0 || id === INBOX_PROJECT_ID) return null;
  for (let turn = 1; turn < sectors; turn += 1) {
    const sector = (((from + step * turn) % sectors) + sectors) % sectors;
    if (order[sector].id === INBOX_PROJECT_ID) continue;
    const next = previewProjectOrder(order, id, sector);
    const move = rimMove(order, next, id);
    if (move) return { move, order: next };
  }
  return null;
}

/** Where a project sits among the projects other than Inbox, from 1. */
export function rimPosition(order: readonly Identified[], id: string) {
  const others = order.filter((project) => project.id !== INBOX_PROJECT_ID);
  return {
    position: others.findIndex((p) => p.id === id) + 1,
    count: others.length,
  };
}

/** The sector starting at the top of the globe after `steps` sector turns. */
export function topSector(steps: number, sectors: number) {
  return (((-steps % sectors) + sectors) % sectors) | 0;
}

/**
 * Rotation steps that keep the project at the top of the globe there after
 * the order changes from `before` to `after`. Unrelated changes, such as a
 * project appearing or disappearing, keep the steps.
 */
export function rotationStepsAfterReorder(
  steps: number,
  before: readonly string[],
  after: readonly string[],
) {
  const sectors = before.length;
  if (!sectors || sectors !== after.length) return steps;
  const top = topSector(steps, sectors);
  const next = after.indexOf(before[top]);
  if (next < 0) return steps;
  // Turn the short way, so a project crossing the wrap doesn't spin the globe.
  const turn = (((top - next) % sectors) + sectors) % sectors;
  return steps + (turn > sectors / 2 ? turn - sectors : turn);
}
