import { packSiblings } from "d3-hierarchy";
import { firstDayOfBand } from "@heedwork/core";
import type { RadarBand } from "@heedwork/core";
import {
  circleRectGap,
  footprintsClear,
  pointRectDistance,
  rectGap,
  segmentRectGap,
  type Circle,
  type Clearance,
  type Footprint,
  type Rect,
} from "./radar-packing";

export const WIDTH = 800;
export const HEIGHT = 760;
export const CENTER = { x: WIDTH / 2, y: HEIGHT / 2 };
export const RADAR_BANDS = ["today", "this-week", "later", "backlog"] as const;
export const RADAR_LABELS: Record<RadarBand, string> = {
  today: "Today",
  "this-week": "This week",
  later: "Later",
  backlog: "Backlog",
};

const TAU = 2 * Math.PI;
const START = -Math.PI / 2;
export const RADAR_RADIUS = 325;
export const GOAL_RADIUS = 266;
/** Scene y of the time chips inside an item: below its circle, above the finish targets. */
export const GOAL_CHIP_Y = 668;
export const RADAR_LABEL_FONT = 11;
export const MIN_FIELD_SCALE = 0.35;

export type Point = { x: number; y: number };
export type Position = { angle: number; radius: number };
export type RadialBounds = { inner: number; outer: number };
export type Cell = {
  band: RadarBand;
  sector: number;
  sectors: number;
  radial?: RadialBounds;
  /** Each sector's share of the turn; equal shares without them. */
  weights?: readonly number[];
};
export type RadarPlacement = {
  position: Position;
  scheduled_on?: string | null;
  project?: string;
};
type LayoutItem = {
  id: string;
  priority: number;
  position?: Position;
};

const clamp = (value: number, min = 0, max = 1) =>
  Math.min(max, Math.max(min, value));
const turnOf = (angle: number) => ((angle % TAU) + TAU) % TAU;
const unitAngle = (angle: number) => turnOf(angle - START) / TAU;

export function polar(angle: number, radius: number): Point {
  return {
    x: CENTER.x + radius * Math.cos(angle),
    y: CENTER.y + radius * Math.sin(angle),
  };
}

export const RADAR_DEPTH = 0.6;
/** Each band's share of the radius in the overview at 1×, Today in focus. */
export const RADAR_BAND_SHARES = [0.6, 0.15, 0.12, 0.13] as const;
/** A band without items shrinks to a thin strip. */
export const RADAR_EMPTY_BAND_SHARE = 0.05;
const ALL_BANDS_USED = RADAR_BANDS.map(() => true);

const depthWeight = (index: number, focus: number) =>
  1 / (1 + 1.6 * RADAR_DEPTH * Math.abs(index - focus) ** 1.15);

/**
 * The band edges for a focus. The shares above are the base at Today's focus;
 * focusing another band widens it by the globe's depth curve relative to that.
 */
export function radarBoundaries(
  focus: number,
  used: readonly boolean[] = ALL_BANDS_USED,
) {
  const weights = RADAR_BANDS.map(
    (_, index) =>
      ((used[index] ?? true)
        ? RADAR_BAND_SHARES[index]
        : RADAR_EMPTY_BAND_SHARE) *
      (depthWeight(index, focus) / depthWeight(index, 0)),
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const edges = [0];
  let cumulative = 0;
  for (const weight of weights.slice(0, -1)) {
    cumulative += weight;
    edges.push((RADAR_RADIUS * cumulative) / total);
  }
  return [...edges, RADAR_RADIUS];
}

// Pack slots once in the base geometry, then project their fractions onto
// the globe so changing focus never reassigns a saved or automatically packed slot.
const boundaries = radarBoundaries(0);

export function radarVisibility(index: number, focus: number) {
  return Math.max(
    0.4,
    1 - 0.55 * RADAR_DEPTH * Math.min(1, Math.abs(index - focus) / 1.5),
  );
}

/**
 * How much a band's bubbles shrink against their packed size: never grown, and
 * narrowed with the band (or as it moves toward the centre) to stay apart.
 */
export function radarBandScale(radial: RadialBounds, base: RadialBounds) {
  return Math.min(
    1,
    (radial.outer - radial.inner) / (base.outer - base.inner),
    base.inner > 0 ? radial.inner / base.inner : 1,
  );
}

export function bandBounds(
  band: RadarBand,
  edges: readonly number[] = boundaries,
): RadialBounds {
  const index = RADAR_BANDS.indexOf(band);
  return { inner: edges[index], outer: edges[index + 1] };
}

/** A project's slice widens with its Today load. */
export const sliceWeight = (todayItems: number) => 1 + 0.9 * todayItems;

const uniformEdges = new Map<number, number[]>();
const weightedEdges = new WeakMap<readonly number[], number[]>();

/**
 * The angle where each sector starts, and where the last one ends, in radians.
 * The first sector is centred on twelve o'clock, so the upward axis always runs
 * through the middle of a slice, never along a divider.
 */
export function sliceEdges(sectors: number, weights?: readonly number[]) {
  const count = Math.max(1, sectors);
  const weighted = weights && weights.length === count ? weights : undefined;
  const cached = weighted
    ? weightedEdges.get(weighted)
    : uniformEdges.get(count);
  if (cached) return cached;
  const shares = weighted ?? Array.from({ length: count }, () => 1);
  const total = shares.reduce((sum, share) => sum + share, 0);
  const edges = [START - (Math.PI * shares[0]) / total];
  for (const share of shares)
    edges.push(edges[edges.length - 1] + (TAU * share) / total);
  if (weighted) weightedEdges.set(weighted, edges);
  else uniformEdges.set(count, edges);
  return edges;
}

/** The middle of a sector's slice, in radians. */
export function sliceMiddle(
  sector: number,
  sectors: number,
  weights?: readonly number[],
) {
  const edges = sliceEdges(sectors, weights);
  return (edges[sector] + edges[sector + 1]) / 2;
}

/** The sector under an angle (radians) and how far across it, 0 to 1. */
export function sectorAt(
  angle: number,
  sectors: number,
  weights?: readonly number[],
) {
  const edges = sliceEdges(sectors, weights);
  const unit = turnOf(angle - edges[0]);
  let sector = 0;
  while (sector < edges.length - 2 && unit >= edges[sector + 1] - edges[0])
    sector++;
  const span = edges[sector + 1] - edges[sector];
  return {
    sector,
    fraction: clamp((unit - (edges[sector] - edges[0])) / span),
  };
}

export function cellBounds({ band, sector, sectors, radial, weights }: Cell) {
  const edges = sliceEdges(sectors, weights);
  return {
    ...(radial ?? bandBounds(band)),
    start: edges[sector],
    span: edges[sector + 1] - edges[sector],
  };
}

export function cellPoint(cell: Cell, position: Position): Point {
  const { inner, outer, start, span } = cellBounds(cell);
  return polar(
    start + span * clamp(position.angle),
    inner + (outer - inner) * clamp(position.radius),
  );
}

export function cellPosition(cell: Cell, point: Point): Position {
  const { inner, outer, start, span } = cellBounds(cell);
  const x = point.x - CENTER.x;
  const y = point.y - CENTER.y;
  const offset = turnOf(Math.atan2(y, x) - start);
  // Choose the nearer end of this sector when outside it.
  const angle =
    offset <= span ? offset / span : offset - span < TAU - offset ? 1 : 0;
  return {
    angle: clamp(angle),
    radius: clamp((Math.hypot(x, y) - inner) / (outer - inner)),
  };
}

export function targetCell(
  point: Point,
  sectors: number,
  edges: readonly number[] = boundaries,
  weights?: readonly number[],
): Cell | null {
  const x = point.x - CENTER.x;
  const y = point.y - CENTER.y;
  const radius = Math.hypot(x, y);
  const index = RADAR_BANDS.findIndex(
    (_, index) => radius <= edges[index + 1] + 1e-9,
  );
  if (index < 0 || sectors < 1) return null;
  const band = RADAR_BANDS[index];
  return {
    band,
    sector: sectorAt(Math.atan2(y, x), sectors, weights).sector,
    sectors,
    ...(edges !== boundaries && { radial: bandBounds(band, edges) }),
    ...(weights && { weights }),
  };
}

export function scheduleForRing(
  band: RadarBand,
  now: number,
  timezone: string,
) {
  return firstDayOfBand(
    band === "this-week" ? "tomorrow" : band,
    now,
    timezone,
  );
}

export function radarDrop(
  point: Point,
  projects: readonly string[],
  source: { band: RadarBand; project: string; topLevel: boolean },
  now: number,
  timezone: string,
  cell = targetCell(point, projects.length),
): (RadarPlacement & { band: RadarBand }) | null {
  if (!cell) return null;
  const project = projects[cell.sector];
  if (!source.topLevel && project !== source.project) return null;
  return {
    band: cell.band,
    position: cellPosition(cell, point),
    scheduled_on:
      cell.band === source.band
        ? undefined
        : scheduleForRing(cell.band, now, timezone),
    project: project === source.project ? undefined : project,
  };
}

const MIN_RADIUS = 12;
const RADIUS_STEP = (36 - MIN_RADIUS) / 9;
export const bubbleRadius = (priority: number) =>
  MIN_RADIUS + RADIUS_STEP * (priority - 1);
export const priorityForRadius = (radius: number) =>
  clamp(Math.round((radius - MIN_RADIUS) / RADIUS_STEP) + 1, 1, 10);

/** Bubble radii in CSS pixels at 1×: low (1–3), mid (4–6) and high (7–10). */
export const TODAY_TIER_RADII = [11, 16, 23] as const;
export const OUTER_TIER_RADII = [8, 10, 13] as const;
export const priorityTier = (priority: number) =>
  priority >= 7 ? 2 : priority >= 4 ? 1 : 0;
/** A bubble's radius in the overview at 1×, in CSS pixels. */
export const tierRadius = (priority: number, band: RadarBand) =>
  (band === "today" ? TODAY_TIER_RADII : OUTER_TIER_RADII)[
    priorityTier(priority)
  ];

/** New items start at priority 5, as the command model adds them. */
const NEW_ITEM_RADIUS = bubbleRadius(5);

/**
 * Where a new item's placeholder bubble sits for a click: the clicked point,
 * moved just enough for a default-size bubble to fit inside the cell (or,
 * inside an item, inside the item's circle).
 */
export function snapStart(point: Point, cell: Cell | null) {
  const dx = point.x - CENTER.x;
  const dy = point.y - CENTER.y;
  const length = Math.hypot(dx, dy);
  if (!cell) {
    const reach = Math.min(length, GOAL_RADIUS - NEW_ITEM_RADIUS);
    return {
      point: length
        ? {
            x: CENTER.x + (dx / length) * reach,
            y: CENTER.y + (dy / length) * reach,
          }
        : CENTER,
      radius: NEW_ITEM_RADIUS,
    };
  }
  const { inner, outer, start, span } = cellBounds(cell);
  const whole = span > 2 * Math.PI - 1e-6;
  const sine = whole || span >= Math.PI ? 1 : Math.sin(span / 2);
  // A narrow ring or a thin wedge near the centre takes a smaller bubble.
  const radius = Math.min(
    NEW_ITEM_RADIUS,
    (outer - inner) / 2,
    (outer * sine) / (1 + sine),
  );
  const reach = clamp(
    length,
    Math.max(inner + radius, whole ? 0 : radius / sine),
    outer - radius,
  );
  const fraction = cellPosition(cell, point).angle;
  const margin = whole
    ? 0
    : Math.min(0.5, Math.asin(Math.min(1, radius / reach)) / span);
  const angle = start + span * clamp(fraction, margin, 1 - margin);
  return { point: polar(angle, reach), radius };
}

export function radarViewport(width: number, height: number, goal: boolean) {
  const side = Math.min(width, height);
  const padding = Math.min(25, side / 8);
  const scale = goal
    ? Math.min(width / WIDTH, height / HEIGHT)
    : (side - 2 * padding) / (2 * RADAR_RADIUS);
  const sceneWidth = width / scale;
  const sceneHeight = height / scale;
  return {
    scale,
    x: CENTER.x - sceneWidth / 2,
    y: CENTER.y - sceneHeight / 2,
    width: sceneWidth,
    height: sceneHeight,
  };
}

/** Ring label pills: mono capitals, 7.4 px a character plus padding. */
const RING_PILL_HEIGHT = 19;
/** A band narrower than this on screen is a strip without a label. */
export const RING_PILL_MIN_BAND = 20;
/** How far the Today pill sits inside Today's outer edge, in CSS pixels. */
const TODAY_PILL_INSET = 18;

export const ringLabelText = (band: RadarBand) =>
  RADAR_LABELS[band].toUpperCase();

/**
 * A band's pill on the upward axis, which stays upright on screen: Today's
 * near its outer edge, the others in the middle of their band. The point is
 * in scene units and the half sizes in CSS pixels.
 */
export function ringLabel(
  band: RadarBand,
  edges: readonly number[] = boundaries,
  scale = 1,
) {
  const text = ringLabelText(band);
  const { inner, outer } = bandBounds(band, edges);
  const middle = (inner + outer) / 2;
  const radius =
    band === "today"
      ? Math.max(middle, outer - TODAY_PILL_INSET / scale)
      : middle;
  return {
    text,
    point: polar(START, radius),
    halfWidth: (text.length * 7.4 + 14) / 2,
    halfHeight: RING_PILL_HEIGHT / 2,
    /** Whether the band is wide enough on screen to carry its pill. */
    fits: (outer - inner) * scale >= RING_PILL_MIN_BAND,
  };
}

export function ringLabelClearance(
  point: Point,
  scale: number,
  label: ReturnType<typeof ringLabel>,
) {
  return Math.hypot(
    Math.max(0, Math.abs(point.x - label.point.x) - label.halfWidth / scale),
    Math.max(0, Math.abs(point.y - label.point.y) - label.halfHeight / scale),
  );
}

export function ringLabelRect(
  label: ReturnType<typeof ringLabel>,
  scale: number,
) {
  return {
    left: label.point.x - label.halfWidth / scale,
    right: label.point.x + label.halfWidth / scale,
    top: label.point.y - label.halfHeight / scale,
    bottom: label.point.y + label.halfHeight / scale,
  };
}

export function overlapsRingLabel(
  point: Point,
  radius: number,
  scale: number,
  bands: readonly RadarBand[] = RADAR_BANDS,
  edges: readonly number[] = boundaries,
) {
  return bands.some(
    (band) =>
      ringLabelClearance(point, scale, ringLabel(band, edges, scale)) < radius,
  );
}

function hash(value: string) {
  let result = 2166136261;
  for (const char of value)
    result = Math.imul(result ^ char.codePointAt(0)!, 16777619);
  return (result >>> 0) / 2 ** 32;
}

export function seedPosition(id: string): Position {
  return { angle: hash(id + ":angle"), radius: hash(id + ":radius") };
}

export function readRadarPosition(
  layout: string,
  id: string,
  key = "radar",
): Position | undefined {
  const position = JSON.parse(layout)?.[key] as Partial<Position> | undefined;
  const angle = Number.isFinite(position?.angle) ? position?.angle : undefined;
  const radius = Number.isFinite(position?.radius)
    ? position?.radius
    : undefined;
  if (angle === undefined && radius === undefined) return undefined;
  const seed = seedPosition(id);
  return {
    angle: clamp(angle ?? seed.angle),
    radius: clamp(radius ?? seed.radius),
  };
}

/** A label's size in CSS pixels. */
export type LabelSize = { width: number; height: number };
/** As wrapped, cut to one line, and cut to a narrow line. */
export type LabelVariant = "full" | "short" | "tight";
/** Today labels sit under their bubble; outer ones beside it, outward. */
export type LabelSide = "below" | "left" | "right";
export type PackedLabel = { variant: LabelVariant; side: LabelSide };

type CellItem = LayoutItem & {
  cell: Cell;
  /** The label as wrapped, cut to one line and to a narrow one, in CSS pixels. */
  label?: Record<LabelVariant, LabelSize>;
  /** Whether the bubble carries a state badge at its upper right. */
  badge?: boolean;
};

/** Clearances the packer keeps, in CSS pixels. */
export const RADAR_CLEARANCE: Clearance = {
  circle: 3,
  labelCircle: 6,
  label: 4,
  pill: 4,
};
/** Space between a bubble and the band, slice and circle edges. */
const EDGE_MARGIN = 3;
const LABEL_EDGE_MARGIN = 2;
/** Space between a bubble and its label, below or beside it. */
export const LABEL_GAP_BELOW = 3;
export const LABEL_GAP_SIDE = 5;
export const STATE_BADGE_RADIUS = 9;

/** Which side of its bubble a label takes, from the bubble's place on screen. */
export function labelSide(point: Point, band: RadarBand): LabelSide {
  if (band === "today") return "below";
  return point.x >= CENTER.x ? "right" : "left";
}

/** A label's box around a bubble at `point` with radius `radius`. */
export function labelBox(
  point: Point,
  radius: number,
  size: LabelSize,
  side: LabelSide,
  unit = 1,
): Rect {
  if (side === "below") {
    const top = point.y + radius + LABEL_GAP_BELOW * unit;
    return {
      left: point.x - (size.width / 2) * unit,
      right: point.x + (size.width / 2) * unit,
      top,
      bottom: top + size.height * unit,
    };
  }
  const near = radius + LABEL_GAP_SIDE * unit;
  const far = near + size.width * unit;
  return {
    left: side === "right" ? point.x + near : point.x - far,
    right: side === "right" ? point.x + far : point.x - near,
    top: point.y - (size.height / 2) * unit,
    bottom: point.y + (size.height / 2) * unit,
  };
}

/** The state badge's circle, at the bubble's upper right on screen. */
export function badgeCircle(point: Point, radius: number, unit = 1): Circle {
  const offset = radius * 0.78 + 2 * unit;
  return {
    x: point.x + offset,
    y: point.y - offset,
    r: STATE_BADGE_RADIUS * unit,
  };
}

/** Distance from a point to a ray from the centre, at `angle` across from it. */
const rayDistance = (distance: number, angle: number) =>
  angle < Math.PI / 2 ? distance * Math.sin(angle) : distance;

/** A cell as drawn on screen, the globe turned by `turn` radians. */
function screenCell(cell: Cell, edges: readonly number[], turn: number) {
  const bounds = cellBounds({ ...cell, radial: bandBounds(cell.band, edges) });
  const start = bounds.start + turn;
  const whole = bounds.span >= TAU - 1e-9;
  return {
    ...bounds,
    start,
    whole,
    point: (position: Position) =>
      polar(
        start + bounds.span * clamp(position.angle),
        bounds.inner + (bounds.outer - bounds.inner) * clamp(position.radius),
      ),
    rays: whole
      ? []
      : [start, start + bounds.span].map((angle) =>
          polar(angle, bounds.outer + 1),
        ),
  };
}

type Placed = {
  id: string;
  position: Position;
  scale: number;
  label: PackedLabel | null;
  footprint: Footprint;
};

/** Clearances in scene units, for `unit` scene units per CSS pixel. */
function clearanceIn(unit: number): Clearance {
  return {
    circle: RADAR_CLEARANCE.circle * unit,
    labelCircle: RADAR_CLEARANCE.labelCircle * unit,
    label: RADAR_CLEARANCE.label * unit,
    pill: RADAR_CLEARANCE.pill * unit,
  };
}

/**
 * The edge checks for one cell as drawn on screen: what keeps a bubble, its
 * badge and its label box inside the band, the slice and the circle, and clear
 * of the ring label pills.
 */
function cellGuards(
  cell: Cell,
  unit: number,
  pills: readonly Rect[],
  edges: readonly number[],
  turn: number,
) {
  const screen = screenCell(cell, edges, turn);
  const { inner, outer, start, span, whole, rays } = screen;
  const gap = clearanceIn(unit);
  const angleIn = (point: Point) =>
    turnOf(Math.atan2(point.y - CENTER.y, point.x - CENTER.x) - start);

  /** A bubble stays in its cell; a badge only inside its slice and circle. */
  function circleFits(circle: Circle, inBand: boolean) {
    const margin = EDGE_MARGIN * unit;
    const distance = Math.hypot(circle.x - CENTER.x, circle.y - CENTER.y);
    if (distance + circle.r > outer - (inBand ? margin : 0)) return false;
    if (inBand && inner > 0 && distance - circle.r < inner + margin)
      return false;
    if (!whole) {
      const angle = angleIn(circle);
      if (angle > span) return false;
      const room = circle.r + (inBand ? margin : 0);
      if (
        rayDistance(distance, angle) < room ||
        rayDistance(distance, span - angle) < room
      )
        return false;
    }
    return pills.every((pill) => circleRectGap(circle, pill) >= gap.pill);
  }

  /** A label box stays in its band, its slice and the circle. */
  function rectFits(rect: Rect) {
    const margin = LABEL_EDGE_MARGIN * unit;
    const corners = [
      { x: rect.left, y: rect.top },
      { x: rect.right, y: rect.top },
      { x: rect.left, y: rect.bottom },
      { x: rect.right, y: rect.bottom },
    ];
    for (const corner of corners) {
      if (Math.hypot(corner.x - CENTER.x, corner.y - CENTER.y) > outer - margin)
        return false;
      if (!whole && angleIn(corner) > span) return false;
    }
    if (inner > 0 && pointRectDistance(CENTER, rect) < inner + margin)
      return false;
    if (rays.some((end) => segmentRectGap(CENTER, end, rect) < margin))
      return false;
    return pills.every((pill) => rectGap(rect, pill) >= gap.pill);
  }

  return { screen, gap, angleIn, circleFits, rectFits };
}

/**
 * Packs one cell. Bubbles, their state badges and labels keep the clearance
 * rule against each other, and every bubble with its whole label box stays in
 * its band, its slice and the circle. Works in screen orientation, since labels
 * stay upright while the globe turns, and in scene units: `unit` is one CSS
 * pixel. Higher priorities are placed first, so a lower one moves within the
 * cell when there is no room; failing that, its label is cut to one line.
 */
function packCell(
  group: readonly CellItem[],
  unit: number,
  pills: readonly Rect[],
  edges: readonly number[],
  turn: number,
  /**
   * Whether every label must fit, labels may be left out, or bubbles may also
   * shrink below three quarters of their size.
   */
  mode: "labels" | "drop" | "shrink",
  /** What neighbouring cells already placed, which labels must clear too. */
  neighbours: readonly Footprint[] = [],
): Placed[] | undefined {
  const { cell } = group[0];
  const guards = cellGuards(cell, unit, pills, edges, turn);
  const { screen, gap, angleIn, circleFits, rectFits } = guards;
  const { inner, outer, start, span, whole } = screen;

  const area = ((outer ** 2 - inner ** 2) * span) / 2;
  const step = Math.min(5 * unit, Math.sqrt(area / (12 * group.length)));
  const radialSteps = Math.max(1, Math.ceil((outer - inner) / step));
  type Slot = {
    point: Point;
    position: Position;
    /** Room for a bubble here: to the band, slice and ring labels. */
    room: number;
  };
  const edgeMargin = EDGE_MARGIN * unit;
  function room(point: Point) {
    const distance = Math.hypot(point.x - CENTER.x, point.y - CENTER.y);
    let space = Math.min(
      outer - distance,
      inner > 0 ? distance - inner : Infinity,
    );
    if (!whole) {
      const angle = angleIn(point);
      space = Math.min(
        space,
        rayDistance(distance, angle),
        rayDistance(distance, span - angle),
      );
    }
    space -= edgeMargin;
    for (const pill of pills)
      space = Math.min(space, pointRectDistance(point, pill) - gap.pill);
    return space;
  }
  const slot = (position: Position): Slot => {
    const point = screen.point(position);
    return { position, point, room: room(point) };
  };
  const candidates: Slot[] = [];
  for (let row = 0; row < radialSteps; row++) {
    const radius = (row + 0.5) / radialSteps;
    const distance = inner + radius * (outer - inner);
    const angularSteps = Math.max(1, Math.ceil((distance * span) / step));
    for (let column = 0; column < angularSteps; column++) {
      const candidate = slot({ angle: (column + 0.5) / angularSteps, radius });
      if (candidate.room > 0) candidates.push(candidate);
    }
  }

  // Bubbles without a stored place start either at their seeded spot or
  // spread across the slice at alternating depths; the packing that keeps
  // more of its labels whole wins.
  const automatic = group
    .filter(({ position }) => !position)
    .sort(
      (a, b) =>
        seedPosition(a.id).angle - seedPosition(b.id).angle ||
        a.id.localeCompare(b.id),
    );
  function spread(item: CellItem): Position {
    const index = automatic.indexOf(item);
    const angle = 0.12 + (0.76 * (index + 1)) / (automatic.length + 1);
    if (cell.band !== "today") return { angle, radius: 0.5 };
    // The outer part of Today has the longest arc; more items alternate.
    return {
      angle,
      radius: automatic.length > 3 && index % 2 ? 0.42 : 0.7,
    };
  }
  function arrange(spreadOut: boolean) {
    return group
      .map((item) => {
        const preferred = slot(
          item.position ?? (spreadOut ? spread(item) : seedPosition(item.id)),
        );
        let nearby: typeof candidates | undefined;
        return {
          ...item,
          preferred,
          // Sorted once, on the first miss.
          nearby: () =>
            (nearby ??= [...candidates].sort(
              (a, b) =>
                (a.point.x - preferred.point.x) ** 2 +
                (a.point.y - preferred.point.y) ** 2 -
                ((b.point.x - preferred.point.x) ** 2 +
                  (b.point.y - preferred.point.y) ** 2),
            )),
        };
      })
      .sort(
        (a, b) =>
          Number(Boolean(b.position)) - Number(Boolean(a.position)) ||
          b.priority - a.priority ||
          a.id.localeCompare(b.id),
      );
  }
  const arrangements =
    automatic.length > 1 ? [arrange(false), arrange(true)] : [arrange(false)];

  /** A label variant to try, or none. */
  type Try = { variant: LabelVariant | null };
  // Only neighbours within a label's reach of this cell can collide with it.
  const around = (() => {
    let left = Infinity;
    let right = -Infinity;
    let top = Infinity;
    let bottom = -Infinity;
    for (let index = 0; index <= 16; index++)
      for (const radius of [inner, outer]) {
        const point = polar(start + (span * index) / 16, radius);
        left = Math.min(left, point.x);
        right = Math.max(right, point.x);
        top = Math.min(top, point.y);
        bottom = Math.max(bottom, point.y);
      }
    const margin = 200 * unit;
    return {
      left: left - margin,
      right: right + margin,
      top: top - margin,
      bottom: bottom + margin,
    };
  })();
  const nearby = neighbours.filter(
    ({ circles, rects }) =>
      circles.some((circle) => circleRectGap(circle, around) < 0) ||
      rects.some((rect) => rectGap(rect, around) < 0),
  );
  const clearOf = (print: Footprint, placed: readonly Placed[]) =>
    placed.every((other) => footprintsClear(print, other.footprint, gap)) &&
    nearby.every((other) => footprintsClear(print, other, gap));
  function attemptIn(
    ordered: ReturnType<typeof arrange>,
    shrink: number,
    variants: (item: CellItem) => Try[],
  ) {
    const placed: Placed[] = [];
    for (const item of ordered) {
      const radius = tierRadius(item.priority, cell.band) * unit * shrink;
      // The bubble and its badge alone, checked once for each spot.
      const bare = new Map<Slot, Footprint | null>();
      const bubbleAt = (spot: Slot) => {
        let print = bare.get(spot);
        if (print !== undefined) return print;
        print = null;
        if (spot.room >= radius) {
          const circles: Circle[] = [{ ...spot.point, r: radius }];
          if (item.badge) circles.push(badgeCircle(spot.point, radius, unit));
          const candidate = { circles, rects: [] };
          if (
            circles.slice(1).every((circle) => circleFits(circle, false)) &&
            clearOf(candidate, placed)
          )
            print = candidate;
        }
        bare.set(spot, print);
        return print;
      };
      const place = (spot: Slot, { variant }: Try) => {
        const print = bubbleAt(spot);
        if (!print) return undefined;
        // Today hangs under its bubble; outer rings always face outward.
        const side = labelSide(spot.point, cell.band);
        let rects: Rect[] = [];
        if (variant && item.label) {
          const rect = labelBox(
            spot.point,
            radius,
            item.label[variant],
            side,
            unit,
          );
          if (
            !rectFits(rect) ||
            !clearOf({ circles: [], rects: [rect] }, placed)
          )
            return undefined;
          rects = [rect];
        }
        return {
          id: item.id,
          position: spot.position,
          scale: radius / bubbleRadius(item.priority),
          label: variant && item.label ? { variant, side } : null,
          footprint: { circles: print.circles, rects },
        };
      };
      const tries = variants(item);
      let found: Placed | undefined;
      // A bubble the person put somewhere stays there if any label fits.
      if (item.position)
        for (const option of tries) {
          found = place(item.preferred, option);
          if (found) break;
        }
      // Otherwise the best label anywhere in the cell, nearest first.
      for (const option of found ? [] : tries) {
        found = place(item.preferred, option);
        for (const candidate of found ? [] : item.nearby()) {
          found = place(candidate, option);
          if (found) break;
        }
        if (found) break;
      }
      if (!found) return undefined;
      placed.push(found);
    }
    return placed;
  }

  const RANK: Record<LabelVariant, number> = { full: 0, short: 1, tight: 2 };
  const cost = (placed: readonly Placed[]) =>
    placed.reduce(
      (sum, { label }) =>
        sum + (label ? RANK[label.variant] : 0) + (label === null ? 6 : 0),
      0,
    );
  /** The better of the arrangements, by how much of their labels they keep. */
  function attempt(shrink: number, variants: (item: CellItem) => Try[]) {
    let best: Placed[] | undefined;
    for (const ordered of arrangements) {
      const placed = attemptIn(ordered, shrink, variants);
      if (placed && (!best || cost(placed) < cost(best))) best = placed;
      if (best && cost(best) === 0) break;
    }
    return best;
  }

  // Each label as wrapped, then cut to one line, then to a short line. Every
  // variant stays inside its band, slice and circle, on its outer side.
  const labelled = (item: CellItem): Try[] =>
    item.label
      ? [{ variant: "full" }, { variant: "short" }, { variant: "tight" }]
      : [{ variant: null }];
  for (const shrink of [1, 0.88, 0.77]) {
    const placed = attempt(shrink, labelled);
    if (placed) return placed;
  }
  if (mode === "labels") return undefined;
  // Too crowded for every label: leave out those that cannot fit at all.
  if (group.some(({ label }) => label)) {
    const placed = attempt(0.77, (item) => [
      ...labelled(item),
      { variant: null },
    ]);
    if (placed) return placed;
  }
  if (mode === "drop") return undefined;
  for (let shrink = 0.77; shrink >= 0.015; shrink *= 0.88) {
    const placed = attempt(shrink, () => [{ variant: null }]);
    if (placed) return placed;
  }
}

function packCellAlongMidline(
  group: readonly CellItem[],
  edges: readonly number[],
  turn: number,
): Placed[] {
  const { cell } = group[0];
  const screen = screenCell(cell, edges, turn);
  const { inner, outer } = screen;
  const spacing = (outer - inner) / group.length;
  // Equally spaced centers fit even below the greedy packer's minimum scale.
  const distance = inner + spacing / 2;
  const space = Math.min(
    spacing / 2,
    screen.whole ? Infinity : distance * Math.sin(screen.span / 2),
  );
  const maxPriority = group.reduce(
    (max, { priority }) => Math.max(max, priority),
    1,
  );
  const scale = space / (bubbleRadius(maxPriority) + 8);
  return group.map(({ id, priority }, index) => {
    const position = { angle: 0.5, radius: (index + 0.5) / group.length };
    const radius = (bubbleRadius(priority) + 8) * scale;
    return {
      id,
      position,
      scale,
      label: null,
      footprint: {
        circles: [{ ...screen.point(position), r: radius }],
        rects: [],
      },
    };
  });
}

export type RadarLayoutOptions = {
  /** The band edges to pack into, by default every band in use. */
  edges?: readonly number[];
  /** The globe's resting rotation in degrees, clockwise. */
  rotation?: number;
};

/**
 * Places each item in its cell at the overview's scale (`fitScale` CSS pixels
 * per scene unit). Bubbles take three rigid sizes by priority, and labels keep
 * their size on screen.
 */
export function layoutRadar(
  items: readonly CellItem[],
  fitScale = 1,
  { edges = boundaries, rotation = 0 }: RadarLayoutOptions = {},
) {
  const unit = 1 / fitScale;
  const turn = (rotation * Math.PI) / 180;
  let visibleBands: RadarBand[] =
    fitScale >= MIN_FIELD_SCALE
      ? RADAR_BANDS.filter((band) => ringLabel(band, edges, fitScale).fits)
      : [];
  const pills = (bands: readonly RadarBand[]) =>
    bands.map((band) =>
      ringLabelRect(ringLabel(band, edges, fitScale), fitScale),
    );
  const groups = new Map<string, CellItem[]>();
  for (const item of [...items].sort((a, b) => a.id.localeCompare(b.id))) {
    const key = `${item.cell.band}:${item.cell.sector}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const placements = new Map<
    string,
    { position: Position; scale: number; label?: PackedLabel | null }
  >();
  // Today first, then outward, so the busiest band places its labels first;
  // each cell keeps clear of what the cells before it placed.
  const neighbours: Footprint[] = [];
  const footprints = new Map<string, Footprint>();
  const ordered = [...groups.values()].sort(
    (a, b) =>
      RADAR_BANDS.indexOf(a[0].cell.band) -
        RADAR_BANDS.indexOf(b[0].cell.band) ||
      a[0].cell.sector - b[0].cell.sector,
  );
  for (const group of ordered) {
    // Every label and full-size bubble with the ring labels in place, else
    // without the ring labels in the way, and only then crowded.
    const ringed = pills(visibleBands);
    let packed =
      packCell(group, unit, ringed, edges, turn, "labels", neighbours) ??
      (ringed.length
        ? undefined
        : packCell(group, unit, [], edges, turn, "shrink", neighbours));
    if (!packed) {
      // A crowded cell may push a ring label out, never the other way round.
      const fallback =
        packCell(group, unit, [], edges, turn, "labels", neighbours) ??
        packCell(group, unit, ringed, edges, turn, "drop", neighbours) ??
        packCell(group, unit, [], edges, turn, "drop", neighbours) ??
        packCell(group, unit, [], edges, turn, "shrink", neighbours) ??
        packCellAlongMidline(group, edges, turn);
      // A label is shared across sectors. Remove it everywhere if it conflicts.
      const clear = RADAR_CLEARANCE.pill * unit;
      visibleBands = visibleBands.filter((band) => {
        const [pill] = pills([band]);
        return fallback.every(
          ({ footprint }) =>
            footprint.circles.every(
              (circle) => circleRectGap(circle, pill) >= clear,
            ) && footprint.rects.every((rect) => rectGap(rect, pill) >= clear),
        );
      });
      packed = fallback;
    }
    const labelled = group.some(({ label }) => label);
    for (const { id, footprint } of packed) {
      neighbours.push(footprint);
      footprints.set(id, footprint);
    }
    for (const { id, position, scale, label } of packed)
      placements.set(id, {
        position,
        scale,
        ...(labelled && { label }),
      });
  }
  return { placements, visibleBands, footprints, pills: pills(visibleBands) };
}

export type RadarLayout = ReturnType<typeof layoutRadar>;

/**
 * The side a bigger label for a packed item, such as the selected one's, takes
 * where the packer put it, or null when it does not fit there. It must stay inside its band, slice and circle, and clear of every other bubble, badge,
 * label and ring label pill. The arguments are the ones the layout was packed
 * with.
 */
export function labelSideInLayout(
  layout: RadarLayout,
  id: string,
  cell: Cell,
  size: LabelSize,
  fitScale = 1,
  { edges = boundaries, rotation = 0 }: RadarLayoutOptions = {},
) {
  const own = layout.footprints.get(id)?.circles[0];
  if (!own) return null;
  const unit = 1 / fitScale;
  const turn = (rotation * Math.PI) / 180;
  const { gap, rectFits } = cellGuards(cell, unit, layout.pills, edges, turn);
  const side = labelSide(own, cell.band);
  const rect = labelBox(own, own.r, size, side, unit);
  if (!rectFits(rect)) return null;
  const print = { circles: [], rects: [rect] };
  for (const [other, footprint] of layout.footprints)
    if (other !== id && !footprintsClear(print, footprint, gap)) return null;
  return side;
}

export function goalPosition(point: Point, radius: number): Position {
  const x = point.x - CENTER.x;
  const y = point.y - CENTER.y;
  return {
    angle: unitAngle(Math.atan2(y, x)),
    radius: clamp(Math.hypot(x, y) / (GOAL_RADIUS - radius)),
  };
}

export function goalPoint(position: Position, radius: number): Point {
  return polar(
    START + position.angle * TAU,
    position.radius * (GOAL_RADIUS - radius),
  );
}

export function layoutGoal(items: readonly LayoutItem[]) {
  const nodes = packSiblings(
    [...items]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ id, priority }) => ({
        id,
        r: bubbleRadius(priority) + 8,
        x: 0,
        y: 0,
      })),
  );
  const extent = Math.max(
    1,
    ...nodes.map(({ x, y, r }) => Math.hypot(x, y) + r),
  );
  const scale = Math.min(2.2, (GOAL_RADIUS - 30) / extent);
  return new Map(
    nodes.map(({ id, x, y }) => [
      id,
      {
        point: { x: CENTER.x + x * scale, y: CENTER.y + y * scale },
        scale,
      },
    ]),
  );
}

function charWidth(char: string) {
  return /[MW@%]/u.test(char)
    ? 1.05
    : /[il .,'!]/u.test(char)
      ? 0.34
      : char.codePointAt(0)! > 0x024f
        ? 1.1
        : 0.65;
}

export function labelWidth(label: string, fontSize: number) {
  return (
    Array.from(label).reduce((sum, char) => sum + charWidth(char), 0) * fontSize
  );
}

export function truncateLabel(label: string, width: number, fontSize: number) {
  if (labelWidth(label, fontSize) <= width) return label;
  let left = width / fontSize - charWidth("…");
  let text = "";
  for (const char of label) {
    left -= charWidth(char);
    if (left < 0) break;
    text += char;
  }
  return text.trimEnd() + "…";
}
