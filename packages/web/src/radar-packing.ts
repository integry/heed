/**
 * Distances between the shapes the radar packer keeps apart: bubble circles,
 * label boxes and the slice dividers. Positive values are clear space,
 * negative values overlap. All in the same units as the inputs.
 */
export type Rect = { left: number; top: number; right: number; bottom: number };
export type Circle = { x: number; y: number; r: number };
type Point = { x: number; y: number };

/** What one bubble occupies: its outline and state badge, and its label. */
export type Footprint = { circles: Circle[]; rects: Rect[] };

/** The clearances the packer enforces, in the footprint's units. */
export type Clearance = {
  /** Between two bubbles (or badges). */
  circle: number;
  /** Between a label box and another item's bubble. */
  labelCircle: number;
  /** Between two label boxes, sub-lines included. */
  label: number;
  /** Between a ring label pill and a bubble, badge or label box. */
  pill: number;
};

/** The gap between two boxes along the axis that separates them most. */
export function rectGap(a: Rect, b: Rect) {
  return Math.max(
    a.left - b.right,
    b.left - a.right,
    a.top - b.bottom,
    b.top - a.bottom,
  );
}

export function pointRectDistance(point: Point, rect: Rect) {
  const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
  const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
  return Math.hypot(dx, dy);
}

export function circleRectGap(circle: Circle, rect: Rect) {
  return pointRectDistance(circle, rect) - circle.r;
}

export function circleGap(a: Circle, b: Circle) {
  return Math.hypot(a.x - b.x, a.y - b.y) - a.r - b.r;
}

function pointSegmentDistance(point: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length
    ? Math.max(
        0,
        Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length),
      )
    : 0;
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** Whether a segment crosses a box (Liang–Barsky clipping). */
function segmentHitsRect(a: Point, b: Point, rect: Rect) {
  let low = 0;
  let high = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const edges: [number, number][] = [
    [-dx, a.x - rect.left],
    [dx, rect.right - a.x],
    [-dy, a.y - rect.top],
    [dy, rect.bottom - a.y],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) low = Math.max(low, t);
    else high = Math.min(high, t);
    if (low > high) return false;
  }
  return true;
}

/** The clear space between a segment and a box; zero when they touch. */
export function segmentRectGap(a: Point, b: Point, rect: Rect) {
  if (segmentHitsRect(a, b, rect)) return 0;
  const corners = [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.left, y: rect.bottom },
    { x: rect.right, y: rect.bottom },
  ];
  return Math.min(
    pointRectDistance(a, rect),
    pointRectDistance(b, rect),
    ...corners.map((corner) => pointSegmentDistance(corner, a, b)),
  );
}

/** The box around everything a footprint occupies. */
export function footprintBox({ circles, rects }: Footprint): Rect {
  const box = {
    left: Infinity,
    top: Infinity,
    right: -Infinity,
    bottom: -Infinity,
  };
  for (const { x, y, r } of circles) {
    box.left = Math.min(box.left, x - r);
    box.top = Math.min(box.top, y - r);
    box.right = Math.max(box.right, x + r);
    box.bottom = Math.max(box.bottom, y + r);
  }
  for (const rect of rects) {
    box.left = Math.min(box.left, rect.left);
    box.top = Math.min(box.top, rect.top);
    box.right = Math.max(box.right, rect.right);
    box.bottom = Math.max(box.bottom, rect.bottom);
  }
  return box;
}

/** Whether two items' footprints keep every required clearance. */
export function footprintsClear(a: Footprint, b: Footprint, gap: Clearance) {
  for (const circle of a.circles) {
    for (const other of b.circles)
      if (circleGap(circle, other) < gap.circle) return false;
    for (const rect of b.rects)
      if (circleRectGap(circle, rect) < gap.labelCircle) return false;
  }
  for (const rect of a.rects) {
    for (const other of b.circles)
      if (circleRectGap(other, rect) < gap.labelCircle) return false;
    for (const other of b.rects)
      if (rectGap(rect, other) < gap.label) return false;
  }
  return true;
}
