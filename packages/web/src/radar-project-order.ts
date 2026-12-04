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

/**
 * The sector order with `id` moved to `sector`, Inbox staying where it is and
 * the projects between shifting one sector to open the gap.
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
  const to = Math.max(
    0,
    Math.min(others.length, sector - (inbox >= 0 && sector > inbox ? 1 : 0)),
  );
  others.splice(to, 0, moving);
  if (inbox >= 0) others.splice(inbox, 0, order[inbox]);
  return others;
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

/** Alt+ArrowLeft or Alt+ArrowRight: one place among the other projects. */
export function rimStep(
  order: readonly Identified[],
  id: string,
  step: -1 | 1,
): Placement | null {
  const others = order.filter((project) => project.id !== INBOX_PROJECT_ID);
  const at = others.findIndex((project) => project.id === id);
  const neighbour = at < 0 ? undefined : others[at + step];
  if (!neighbour) return null;
  return step < 0 ? { before: neighbour.id } : { after: neighbour.id };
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
  return next < 0 ? steps : steps + top - next;
}
