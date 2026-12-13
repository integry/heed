import {
  CENTER,
  RADAR_RADIUS,
  badgeCircle,
  bandRankedTiers,
  bandBounds,
  bubbleRadius,
  cellPoint,
  labelBox,
  labelReach,
  sliceMiddle,
  type PackedLabel,
  type LabelSize,
  type Position,
  type Point,
  type RadarLayout,
  type layoutRadar,
} from "./radar-geometry";
import { footprintsClear, type Footprint, type Rect } from "./radar-packing";
import { rotatePoint } from "./radar-zoom";

// The outer rings serve as context, not three more rows of titles.
export const PHONE_EDGES = [0, 0.84, 0.895, 0.95, 1].map(
  (x) => x * RADAR_RADIUS,
);
export const PHONE_BADGE_RADIUS = RADAR_RADIUS * 0.92;

// Inside the top of Today, clear of the project chips on the outer rings.
// Share the rectangle with the renderer and the selected-label search.
export function phoneTodayTag(scale: number): Rect {
  const top = CENTER.y - PHONE_EDGES[1] + 8 / scale;
  return {
    left: CENTER.x - 26 / scale,
    right: CENTER.x + 26 / scale,
    top,
    bottom: top + 16 / scale,
  };
}

type Entry = Parameters<typeof layoutRadar>[0][number];

// Try the saved location first. Then spread candidates over the slice, not
// just along the middle spoke: narrow sectors can share the space between
// their spokes for horizontal titles without ever sharing a bubble.
function* sites(
  entry: Entry,
  today: boolean,
  index: number,
): Generator<Position> {
  if (entry.position) yield entry.position;
  // Give successive items different starting radii and angles so a busy
  // project doesn't form a tight arc of dots around its first question.
  if (today && index > 0) {
    for (let i = 0; i < 8; i++) {
      const n = index + 7 * i;
      yield {
        radius: 0.24 + 0.63 * ((n * 0.618) % 1),
        angle: 0.14 + 0.72 * ((n * 0.382 + i * 0.37) % 1),
      };
    }
  }
  const rows = today
    ? [
        0.56, 0.73, 0.39, 0.84, 0.24, 0.64, 0.48, 0.12, 0.91, 0.32, 0.78, 0.18,
        0.69, 0.05,
      ]
    : [0.5, 0.3];
  for (const radius of rows) {
    yield { radius, angle: 0.5 };
    const steps = Math.ceil(8 + 36 / entry.cell.sectors);
    for (let i = 1; i <= steps; i++) {
      const offset = i / (2 * steps + 1);
      yield { radius, angle: 0.5 + offset };
      yield { radius, angle: 0.5 - offset };
    }
  }
}

function inside({ circles, rects }: Footprint, limit: number) {
  return (
    circles.every(
      ({ x, y, r }) => Math.hypot(x - CENTER.x, y - CENTER.y) + r <= limit,
    ) && rects.every((rect) => labelReach(rect) <= limit)
  );
}

// A queued handoff can be in any band. Keep its dot in the scheduled
// band, put its ! between the rims, and tuck the label just inside Today.
// The farthest corner of the text rectangle must still clear the circle.
function rimQuestion(
  point: Point,
  unit: number,
  size?: { width: number; height: number },
) {
  const angle = Math.atan2(point.y - CENTER.y, point.x - CENTER.x);
  const x = Math.cos(angle),
    y = Math.sin(angle);
  const badge = {
    x: CENTER.x + x * PHONE_BADGE_RADIUS,
    y: CENTER.y + y * PHONE_BADGE_RADIUS,
    r: badgeCircle(point, 0, unit).r,
  };
  let rect: Rect | undefined;
  if (size) {
    const w = (size.width * unit) / 2,
      h = (size.height * unit) / 2;
    const reach = PHONE_EDGES[1] - 9 * unit;
    const along = w * Math.abs(x) + h * Math.abs(y);
    const distance =
      Math.sqrt(Math.max(0, along ** 2 + reach ** 2 - w ** 2 - h ** 2)) - along;
    const cx = CENTER.x + x * distance,
      cy = CENTER.y + y * distance;
    rect = { left: cx - w, right: cx + w, top: cy - h, bottom: cy + h };
  }
  return { badge, rect };
}

/** Pack in screen orientation. A question owns its whole footprint before
 * ordinary dots get a turn, including the ! and the title's text halo. */
export function phoneLayout(
  items: readonly Entry[],
  scale: number,
  rotation: number,
): RadarLayout {
  const unit = 1 / scale;
  const gap = {
    // Include the white badge stroke, the question halo and text outlines.
    circle: 6 * unit,
    label: 5 * unit,
    labelCircle: 8 * unit,
    pill: 3 * unit,
  };
  const layout: RadarLayout = {
    placements: new Map(),
    footprints: new Map(),
    visibleBands: [],
    more: new Map(),
    pills: [],
  };
  const occupied: Footprint[] = [
    { circles: [], rects: [phoneTodayTag(scale)] },
  ];
  const sectors = new Set<number>();
  for (const { cell } of items) {
    if (sectors.has(cell.sector)) continue;
    sectors.add(cell.sector);
    const angle =
      sliceMiddle(cell.sector, cell.sectors, cell.weights) +
      (rotation * Math.PI) / 180;
    occupied.push({
      circles: [
        {
          x: CENTER.x + PHONE_BADGE_RADIUS * Math.cos(angle),
          y: CENTER.y + PHONE_BADGE_RADIUS * Math.sin(angle),
          r: 15 * unit,
        },
      ],
      rects: [],
    });
  }
  const counts = new Map<string, number>();
  const tiers = bandRankedTiers(items);
  const sparse = items.filter((item) => item.cell.band === "today").length < 15;
  for (const entry of [...items].sort(
    (a, b) =>
      Number(b.attention === 3) - Number(a.attention === 3) ||
      b.priority - a.priority,
  )) {
    const { id, cell, priority } = entry;
    const radial = bandBounds(cell.band, PHONE_EDGES);
    const today = cell.band === "today";
    const key = cell.sector + ":" + cell.band;
    const index = counts.get(key) ?? 0;
    counts.set(key, index + 1);
    const needs = entry.attention === 3;
    const labels: (PackedLabel | null)[] = [];
    if (needs || (today ? sparse : items.length <= 6)) {
      for (const variant of ["full", "short", "tight"] as const) {
        if (!entry.label?.[variant]) continue;
        labels.push({ variant, side: "below" });
        if (today) labels.push({ variant, side: "above" });
      }
    }
    labels.push(null);
    // Respect the same priority ranks as desktop, reserving room for badges
    // and settling for a smaller tier only when the slice is crowded.
    const tier = tiers.get(id) ?? 1;
    const preferred = today
      ? (needs ? 13 : sparse ? 11 : 8) + (tier - 1) * 2
      : 3 + (tier - 1) * 0.75;
    const place = (
      position: Position,
      r: number,
      label: PackedLabel | null,
      force = false,
    ) => {
      const point = rotatePoint(
        cellPoint({ ...cell, radial }, position),
        rotation,
      );
      const radius = r * unit;
      const shape: Footprint = {
        circles: [{ ...point, r: radius }],
        rects: [],
      };
      const size = label && entry.label![label.variant]!;
      if (!today && (needs || size)) {
        const { badge, rect } = rimQuestion(point, unit, size ?? undefined);
        if (needs) shape.circles.push(badge);
        if (rect) shape.rects.push(rect);
      } else {
        if (needs) shape.circles.push(badgeCircle(point, radius, unit));
        if (label && size)
          shape.rects.push(labelBox(point, radius, size, label.side, unit));
      }
      if (
        !force &&
        (!inside(shape, (today ? radial.outer : RADAR_RADIUS) - 2 * unit) ||
          (today &&
            shape.rects.some(
              (rect) => labelReach(rect) > radial.outer - 9 * unit,
            )) ||
          occupied.some((other) => !footprintsClear(shape, other, gap)))
      )
        return false;
      layout.placements.set(id, {
        position,
        scale: radius / bubbleRadius(priority),
        label,
      });
      layout.footprints.set(id, shape);
      occupied.push(shape);
      return true;
    };
    find: for (const label of labels) {
      for (const r of today ? [preferred, preferred - 3, 3] : [preferred]) {
        for (const position of sites(entry, today, index))
          if (place(position, r, label)) break find;
      }
    }
    // Preserve the accessible target even in a saturated slice.
    if (!layout.placements.has(id)) {
      // Keep overflow away from question badges and labels even when dots
      // themselves must cluster. Never stack a whole sector at one point.
      const offset = ((index + 1) * 0.61803398875) % 1;
      for (let i = 0; i < 32; i++) {
        const pos = {
          radius: today ? 0.2 + 0.6 * ((offset + i * 0.39) % 1) : 0.5,
          angle: (offset + i / 32) % 1,
        };
        const point = rotatePoint(
          cellPoint({ ...cell, radial }, pos),
          rotation,
        );
        const dot = { circles: [{ ...point, r: 2 * unit }], rects: [] };
        if (
          i === 31 ||
          occupied.every((other) =>
            footprintsClear(
              dot,
              { circles: other.circles.slice(1), rects: other.rects },
              gap,
            ),
          )
        ) {
          place(pos, 2, null, true);
          break;
        }
      }
    }
  }
  return layout;
}

/** Find the nearest free title slot without moving any bubbles on selection.
 * Check in CSS pixels, in the same settled orientation as the overview. */
export function phoneSelection(
  layout: RadarLayout,
  id: string,
  size: LabelSize,
  scale: number,
) {
  const point = layout.footprints.get(id)?.circles[0];
  if (!point) return;
  const blockers = [...layout.footprints].map(([key, shape]) =>
    key === id ? { circles: shape.circles, rects: [] } : shape,
  );
  const unit = 1 / scale;
  blockers.push({ circles: [], rects: [phoneTodayTag(scale)] });
  const gap = { circle: 0, label: 4 * unit, labelCircle: 3 * unit, pill: 0 };
  const max = PHONE_EDGES[1] - 5 * unit;
  // Sweep a diamond in screen pixels so a selection near the rim can
  // sit beside its dot when neither of the ordinary vertical slots fits.
  const baseline = labelBox(point, point.r, size, "below", unit);
  const halfWidth = (size.width / 2) * unit;
  const halfHeight = (size.height / 2) * unit;
  const preferred = Math.ceil((baseline.top - point.y + halfHeight) * scale);
  for (let distance = preferred; distance <= 220; distance += 3) {
    for (let x = 0; x <= distance; x += 3) {
      for (const offsetX of x ? [-x, x] : [0]) {
        for (const offsetY of [distance - x, x - distance]) {
          const cx = point.x + offsetX * unit;
          const cy = point.y + offsetY * unit;
          const rect = {
            left: cx - halfWidth,
            right: cx + halfWidth,
            top: cy - halfHeight,
            bottom: cy + halfHeight,
          };
          if (labelReach(rect) > max) continue;
          const print = { circles: [], rects: [rect] };
          if (blockers.every((other) => footprintsClear(print, other, gap)))
            return { offsetX, top: (rect.top - point.y) * scale };
        }
      }
    }
  }
}
