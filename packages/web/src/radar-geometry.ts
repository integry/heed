import { packSiblings } from "d3-hierarchy";
import { firstDayOfBand } from "@heedwork/core";
import type { RadarBand } from "@heedwork/core";
import {
  circleRectGap,
  footprintBox,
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
  /** The size tier ranked in its band; `layoutRadar` sets it. */
  tier?: PriorityTier;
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
/**
 * An outer band takes its full share from this many items; with fewer it
 * scales between the strip and its full share by item count.
 */
export const RADAR_FULL_BAND_ITEMS = 3;
/**
 * The least a band with items takes when the radar's size on screen is not
 * known (see `usedBandFloor`): room for a high-priority outer bubble (twice
 * its share of the radius, see `OUTER_TIER_SHARES`) and its margins.
 */
export const RADAR_USED_BAND_SHARE = 0.1;
/**
 * How thick a band with items stays on screen, in CSS pixels, so a one-line
 * label beside a bubble still fits along its curve.
 */
export const RADAR_USED_BAND_PX = 46;

/**
 * The least share of the radius a band with items takes on a radar
 * `screenRadius` CSS pixels in radius: room for its largest outer bubble with
 * its margins and for a label beside it, and never more than This week's full
 * share. A large radar lets nearly empty bands shrink further.
 */
export function usedBandFloor(screenRadius: number) {
  if (!(screenRadius > 0)) return RADAR_USED_BAND_SHARE;
  const bubble = 2 * (tierRadii("later", screenRadius)[2] + EDGE_MARGIN);
  return Math.min(
    RADAR_BAND_SHARES[1],
    Math.max(RADAR_USED_BAND_PX, bubble) / screenRadius,
  );
}
const ALL_BANDS_USED = RADAR_BANDS.map(() => true);

/**
 * How large, in CSS pixels, the Today disc stays when another band is in
 * focus and Today holds items: room for its tag where it usually sits, near
 * the disc's edge, with the bubbles and badges of the slice under it below
 * the tag and clear of it.
 */
export const TODAY_DISC_PX = 72;

/**
 * The least share of the radius a Today disc with items keeps at any focus,
 * on a radar `screenRadius` CSS pixels in radius (see `TODAY_DISC_PX`).
 */
export function todayDiscFloor(screenRadius: number) {
  return screenRadius > 0 ? TODAY_DISC_PX / screenRadius : 0;
}

const depthWeight = (index: number, focus: number) =>
  1 / (1 + 1.6 * RADAR_DEPTH * Math.abs(index - focus) ** 1.15);

/**
 * Each band's base share of the radius at Today's focus, from how many items
 * each band holds (`true` counts as full, `false` as empty). An outer band
 * with no items is a strip, and one with fewer than `RADAR_FULL_BAND_ITEMS`
 * scales between the strip and its full share by item count, never below
 * `floor` (the lens passes `usedBandFloor`), so its bubbles and labels still
 * fit, and never below a band with items further out. Today takes what they
 * free.
 * An empty Today is a strip too, and the shares are then renormalised.
 * A radar with no items at all (a new workspace) keeps the normal shares,
 * Today-dominant as once it fills, rather than four equal strips.
 */
export function radarBandShares(
  used: readonly (boolean | number)[] = ALL_BANDS_USED,
  floor = 0,
) {
  const fill = RADAR_BANDS.map((_, index) => {
    const value = used[index] ?? true;
    const count =
      typeof value === "number" ? value : value ? RADAR_FULL_BAND_ITEMS : 0;
    return Math.min(1, Math.max(0, count) / RADAR_FULL_BAND_ITEMS);
  });
  if (fill.every((value) => value === 0)) return [...RADAR_BAND_SHARES];
  const shares = RADAR_BANDS.map((_, index) => {
    const full = RADAR_BAND_SHARES[index];
    if (index === 0) return full;
    if (fill[index] === 0) return RADAR_EMPTY_BAND_SHARE;
    const scaled =
      RADAR_EMPTY_BAND_SHARE + (full - RADAR_EMPTY_BAND_SHARE) * fill[index];
    return Math.min(full, Math.max(floor, scaled));
  });
  // A band with items is never thinner than one with items further out (up
  // to its own full share), so a full Backlog never dwarfs This week or Later.
  let outer = 0;
  for (let index = RADAR_BANDS.length - 1; index > 0; index--) {
    if (fill[index] === 0) continue;
    shares[index] = Math.max(
      shares[index],
      Math.min(RADAR_BAND_SHARES[index], outer),
    );
    outer = Math.max(outer, shares[index]);
  }
  if (fill[0] === 0) {
    shares[0] = RADAR_EMPTY_BAND_SHARE;
    const total = shares.reduce((sum, share) => sum + share, 0);
    return shares.map((share) => share / total);
  }
  shares[0] = 1 - shares.slice(1).reduce((sum, share) => sum + share, 0);
  return shares;
}

/**
 * The band edges for a focus. The shares above are the base at Today's focus;
 * focusing another band widens it by the globe's depth curve relative to that.
 */
export function radarBoundaries(
  focus: number,
  used: readonly (boolean | number)[] = ALL_BANDS_USED,
  /** The least share a band with items takes; see `usedBandFloor`. */
  floor?: number,
  /**
   * The least share a Today disc with items keeps at any focus, never more
   * than its share at Today's focus; see `todayDiscFloor`.
   */
  todayFloor = 0,
) {
  const base = radarBandShares(used, floor);
  const weights = RADAR_BANDS.map(
    (_, index) =>
      base[index] * (depthWeight(index, focus) / depthWeight(index, 0)),
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const edges = [0];
  let cumulative = 0;
  for (const weight of weights.slice(0, -1)) {
    cumulative += weight;
    edges.push((RADAR_RADIUS * cumulative) / total);
  }
  edges.push(RADAR_RADIUS);
  // A Today disc squeezed by another focus keeps room for its tag and the
  // bubbles beside it; the outer bands give up that room in proportion.
  const today = used[0] ?? true;
  const least = (typeof today === "number" ? today > 0 : today)
    ? Math.min(todayFloor, base[0]) * RADAR_RADIUS
    : 0;
  if (edges[1] < least) {
    const squeeze = (RADAR_RADIUS - least) / (RADAR_RADIUS - edges[1]);
    for (let index = 1; index < edges.length - 1; index++)
      edges[index] = RADAR_RADIUS - (RADAR_RADIUS - edges[index]) * squeeze;
  }
  return edges;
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

/**
 * A project with no items in the overview keeps a thin slice: a quarter of
 * an empty-Today one (`sliceWeight(0)`).
 */
export const EMPTY_SLICE_WEIGHT = 0.25;

/** A project's slice widens with its Today load. */
export const sliceWeight = (todayItems: number) => 1 + 0.9 * todayItems;

/**
 * A Today bubble at full size with its label under it, as its slice must hold
 * it: the bubble's radius and the label's whole variants (as wrapped, and on
 * two narrow lines where it has them), in CSS pixels.
 */
export type SliceStack = {
  radius: number;
  /** Whether the bubble carries a state badge at its upper right. */
  badge?: boolean;
  labels: readonly LabelSize[];
};
/**
 * How much of a row of two stacks side by side a slice needs: the packer
 * staggers them, and with three or more puts the rest further in.
 */
const PAIR_SHARE = 0.9;
const CROWD_SHARE = 0.82;
/** Up to how many stacks a slice tries every way into rows. */
const ROWS_UP_TO = 4;
/** How much of a slice's area a crowd of four or more stacks fills. */
const CROWD_FILL = 0.7;

/**
 * The angle, in radians, a slice of Today needs to hold its bubbles at full
 * size with their labels whole under them, on a Today `todayRadius` CSS
 * pixels in radius: `one` for its widest bubble and label alone, `all` for
 * every one of them. An estimate from boxes: a stack's box at Today's edge;
 * the stacks in rows from the rim inward, or the two widest side by side,
 * which the packer staggers; and for a crowd, the area they cover, all with
 * the packer's margins. `pill` when the Today pill sits in the slice, which
 * pushes them in below it. Infinity where they never fit.
 */
export function sliceNeed(
  stacks: readonly SliceStack[],
  todayRadius: number,
  pill = false,
): { one: number; all: number } {
  if (!stacks.length) return { one: 0, all: 0 };
  const reach = todayRadius - (pill ? TODAY_PILL_DROP : 0) - EDGE_MARGIN;
  const gap = RADAR_CLEARANCE.labelCircle;
  const inset = LABEL_EDGE_MARGIN + RADAR_CLEARANCE.label;
  /** Each stack's boxes, one a label variant: width and height. */
  const boxes = stacks.map(({ radius, badge, labels }) => {
    // A badge reaches past the bubble's top and right.
    const corner = badge
      ? Math.max(radius, radius * 0.78 + 2 + STATE_BADGE_RADIUS)
      : radius;
    return labels.map(({ width, height }) => ({
      width: Math.max(width, 2 * corner),
      height: corner + radius + LABEL_GAP_BELOW + height,
    }));
  });
  /** The angle a row of boxes side by side needs, its outer corners inside. */
  const row = (row: readonly { width: number; height: number }[]) => {
    const half =
      (row.reduce((sum, { width }) => sum + width, 0) +
        gap * (row.length - 1)) /
      2;
    if (half >= reach) return Infinity;
    const inner =
      Math.sqrt(reach ** 2 - half ** 2) -
      Math.max(...row.map(({ height }) => height));
    return inner > 0 ? 2 * Math.atan((half + inset) / inner) : Infinity;
  };
  const singles = boxes.map((options) =>
    Math.min(...options.map((box) => row([box]))),
  );
  const one = Math.max(...singles);
  if (stacks.length === 1) return { one, all: one };
  // The stacks in rows from the rim inward, side by side in a row: each row
  // as deep in as the rows outside it leave, the widest row the need.
  let rows = Infinity;
  if (stacks.length <= ROWS_UP_TO) {
    const count = stacks.length;
    const pick: number[] = new Array(count).fill(0);
    const variant: number[] = new Array(count).fill(0);
    const tryRows = () => {
      let reachLeft = reach;
      let widest = 0;
      for (let index = 0; index < count && widest < rows; index++) {
        const members = boxes.flatMap((options, item) =>
          pick[item] === index ? [options[variant[item]]] : [],
        );
        if (!members.length) continue;
        const half =
          (members.reduce((sum, { width }) => sum + width, 0) +
            gap * (members.length - 1)) /
          2;
        if (half >= reachLeft) return;
        const inner =
          Math.min(reachLeft, Math.sqrt(reach ** 2 - half ** 2)) -
          Math.max(...members.map(({ height }) => height));
        if (inner <= 0) return;
        widest = Math.max(widest, 2 * Math.atan((half + inset) / inner));
        reachLeft = inner - gap;
      }
      rows = Math.min(rows, widest);
    };
    const assign = (item: number) => {
      if (item === count) return tryRows();
      for (let index = 0; index < count; index++) {
        pick[item] = index;
        for (let option = 0; option < boxes[item].length; option++) {
          variant[item] = option;
          assign(item + 1);
        }
      }
    };
    assign(0);
  }
  // Or the two widest side by side at the rim, which the packer staggers,
  // the rest further in: the better of that and the rows.
  const [first, second] = singles
    .map((single, index) => ({ single, index }))
    .sort((a, b) => b.single - a.single);
  let pair = Infinity;
  for (const a of boxes[first.index])
    for (const b of boxes[second.index]) pair = Math.min(pair, row([a, b]));
  let all = Math.max(
    one,
    Math.min(rows, pair * (stacks.length === 2 ? PAIR_SHARE : CROWD_SHARE)),
  );
  if (stacks.length > 3) {
    const area = boxes.reduce(
      (sum, options) =>
        sum +
        Math.min(
          ...options.map(({ width, height }) => (width + gap) * (height + gap)),
        ),
      0,
    );
    all = Math.max(all, area / ((CROWD_FILL * reach ** 2) / 2));
  }
  return { one, all };
}

/** The slack `dotsNeed` keeps on each side of a row, in CSS pixels. */
const DOTS_SLACK = 6;
/**
 * The angle, in radians, a slice needs for a row of dots of these radii (CSS
 * pixels) side by side and apart, `distance` CSS pixels from the centre: an
 * outer ring's bubbles in a slice with no room to spare.
 */
export function dotsNeed(radii: readonly number[], distance: number) {
  if (!radii.length || !(distance > 0)) return 0;
  // The packer's spots lie a few pixels apart, so the row keeps that much
  // slack on each side besides the margin.
  const half =
    (radii.reduce((sum, radius) => sum + 2 * radius, 0) +
      (RADAR_CLEARANCE.circle + DOT_OUTLINE) * (radii.length - 1)) /
      2 +
    EDGE_MARGIN +
    DOTS_SLACK;
  return half >= distance ? Infinity : 2 * Math.asin(half / distance);
}

/**
 * Slice weights that give each slice at least the angle it `needs` (radians,
 * see `sliceNeed`), the rest of the circle handed out by `weights`, the
 * slices' loads: a slice whose share of the rest falls short of its need takes
 * its need, and the others share what is left. The weights as they were where
 * every share already covers its need, or where the needs do not fit the
 * circle together.
 */
export function reserveSliceWeights(
  weights: readonly number[],
  needs: readonly number[],
): readonly number[] {
  if (
    needs.length !== weights.length ||
    !needs.some((need) => need > 0) ||
    !(needs.reduce((sum, need) => sum + need, 0) < TAU)
  )
    return weights;
  const reserved = new Set<number>();
  for (;;) {
    let rest = TAU;
    let free = 0;
    for (const [index, weight] of weights.entries())
      if (reserved.has(index)) rest -= needs[index];
      else free += weight;
    const short = weights.flatMap((weight, index) =>
      !reserved.has(index) && (rest * weight) / free < needs[index]
        ? [index]
        : [],
    );
    if (!short.length) {
      if (!reserved.size) return weights;
      return weights.map((weight, index) =>
        reserved.has(index) ? needs[index] : (rest * weight) / free,
      );
    }
    for (const index of short) reserved.add(index);
  }
}

/** What `overviewSliceNeed` reads of an item: its rank, band and labels. */
export type NeedItem = {
  id: string;
  priority: number;
  cell: { band: RadarBand };
  label?: Partial<Record<LabelVariant, LabelSize>>;
  token?: {
    radius: number;
    label?: Partial<Record<LabelVariant, LabelSize>>;
  };
  badge?: boolean;
};

/**
 * The angle one slice of the overview needs for its items `own`: its Today
 * bubbles at full size with their labels whole under them (see `sliceNeed`),
 * and each outer ring's bubbles side by side and apart (see `dotsNeed`).
 * Ranked by `tiers` across the overview, on a radar `scale` CSS pixels a
 * scene unit with the band `edges` at Today's focus; `pill` where the Today
 * pill sits in the slice.
 */
export function overviewSliceNeed(
  own: readonly NeedItem[],
  tiers: ReadonlyMap<string, PriorityTier>,
  scale: number,
  edges: readonly number[],
  pill = false,
) {
  const screenRadius = RADAR_RADIUS * scale;
  const radiusOf = (item: NeedItem) =>
    tierRadii(item.cell.band, screenRadius)[
      tiers.get(item.id) ?? priorityTier(item.priority)
    ];
  const stacks = own
    .filter(({ cell }) => cell.band === "today")
    .map((item) => {
      const radius = radiusOf(item);
      // A bubble too small for its token carries it on the label's sub-line.
      const label =
        item.token && radius < item.token.radius
          ? item.token.label
          : item.label;
      const labels = (["full", "narrow"] as const).flatMap((variant) =>
        label?.[variant] ? [label[variant]] : [],
      );
      return {
        radius,
        badge: item.badge,
        labels: labels.length ? labels : [{ width: 0, height: 0 }],
      };
    });
  const today = sliceNeed(
    stacks,
    bandBounds("today", edges).outer * scale,
    pill && stacks.length > 0,
  );
  let dots = 0;
  for (const band of RADAR_BANDS.slice(1)) {
    const { inner, outer } = bandBounds(band, edges);
    dots = Math.max(
      dots,
      dotsNeed(
        own.filter(({ cell }) => cell.band === band).map(radiusOf),
        ((inner + outer) / 2) * scale,
      ),
    );
  }
  return { one: Math.max(today.one, dots), all: Math.max(today.all, dots) };
}

/**
 * The slices' weights from their loads and needs (see `overviewSliceNeed`):
 * each slice keeps the angle all its Today bubbles and labels need where
 * those fit the circle together, else the angle for its widest one alone,
 * else the weights by load, and a crowded slice shrinks all of Today with it.
 */
export function reservedSliceWeights(
  loads: readonly number[],
  needs: readonly { one: number; all: number }[],
) {
  const all = reserveSliceWeights(
    loads,
    needs.map(({ all }) => all),
  );
  return all !== loads
    ? all
    : reserveSliceWeights(
        loads,
        needs.map(({ one }) => one),
      );
}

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

/**
 * How much every bubble tier is drawn against the sizes it had before tokens
 * went inside the bubbles: all three shrink together, keeping their ratios.
 */
export const BUBBLE_TIER_SCALE = 0.85;
/**
 * Bubble radii as shares of the radar's radius on screen: small, mid and
 * large (see `rankedTiers`). The outer rings take smaller steps.
 */
const scaledShares = (small: number, mid: number, large: number) =>
  [
    small * BUBBLE_TIER_SCALE,
    mid * BUBBLE_TIER_SCALE,
    large * BUBBLE_TIER_SCALE,
  ] as const;
export const TODAY_TIER_SHARES = scaledShares(0.04, 0.062, 0.095);
export const OUTER_TIER_SHARES = scaledShares(0.019, 0.0275, 0.0385);
/**
 * The radar radius on screen, in CSS pixels, that the tiers are sized for: a
 * smaller radar keeps Today's sizes at `min` (about 9 px for a low Today
 * bubble) and the outer rings' at `outerMin` (as before Today grew), and above
 * `max` bubbles stop growing.
 */
export const TIER_RADIUS_RANGE = {
  min: 275,
  outerMin: 11 / 0.03,
  max: 760,
} as const;
/** Each tier is at least this much larger than the one below it. */
export const TIER_MIN_STEP = 1.45;
/** A bubble's size tier: 0 small, 1 mid, 2 large. */
export type PriorityTier = 0 | 1 | 2;
/** The absolute tier for a priority alone: low (1–3), mid (4–6), high (7–10). */
export const priorityTier = (priority: number): PriorityTier =>
  priority >= 7 ? 2 : priority >= 4 ? 1 : 0;

/**
 * Size tiers ranked among the items drawn in one band, so the scale means
 * something even when most items share the default priority 5. Sorted by
 * priority (then manual order, else ID), the top third is large, the middle
 * third mid and the bottom third small. Items with the same priority share one
 * tier, the third their group's middle falls in, and the highest priority is
 * always drawn larger than every lower one: a lower group that would match it
 * takes the next tier down. So one priority-10 item among eight at 5 is large
 * and the 5s mid. When every item has the same priority they are all mid.
 */
export function rankedTiers(
  items: readonly { id: string; priority: number; order?: number }[],
): Map<string, PriorityTier> {
  const tiers = new Map<string, PriorityTier>();
  if (items.every(({ priority }) => priority === items[0].priority)) {
    for (const { id } of items) tiers.set(id, 1);
    return tiers;
  }
  const sorted = [...items].sort(
    (a, b) =>
      b.priority - a.priority ||
      (a.order ?? 0) - (b.order ?? 0) ||
      a.id.localeCompare(b.id),
  );
  // Each priority's run of ranks, first to last.
  const runs = new Map<number, { first: number; last: number }>();
  sorted.forEach(({ priority }, index) => {
    const run = runs.get(priority);
    if (run) run.last = index;
    else runs.set(priority, { first: index, last: index });
  });
  const byPriority = new Map<number, PriorityTier>();
  let top: PriorityTier | undefined;
  for (const [priority, { first, last }] of runs) {
    // The third the run's middle falls in: 0 for the top, 2 for the bottom,
    // so two items are large and small and three are one of each.
    const middle = (first + last) / 2;
    const third = Math.min(2, Math.floor((3 * (middle + 0.5)) / sorted.length));
    let tier = (2 - third) as PriorityTier;
    if (top === undefined) top = tier;
    else if (tier >= top) tier = Math.max(0, top - 1) as PriorityTier;
    byPriority.set(priority, tier);
  }
  for (const { id, priority } of sorted)
    tiers.set(id, byPriority.get(priority)!);
  return tiers;
}

/** `rankedTiers` for each band's items, keyed by item ID. */
export function bandRankedTiers(
  items: readonly {
    id: string;
    priority: number;
    order?: number;
    cell: { band: RadarBand };
  }[],
): Map<string, PriorityTier> {
  const bands = new Map<RadarBand, (typeof items)[number][]>();
  for (const item of items) {
    const band = bands.get(item.cell.band);
    if (band) band.push(item);
    else bands.set(item.cell.band, [item]);
  }
  const tiers = new Map<string, PriorityTier>();
  for (const band of bands.values())
    for (const [id, tier] of rankedTiers(band)) tiers.set(id, tier);
  return tiers;
}

/**
 * The most bubble sizes any one band shows because ranks differ: the
 * overview's size tiers, ranked in each band (`rankedTiers`), or inside a
 * goal, where bubbles are sized by priority, the distinct priorities in a
 * band. Sizes that differ only because bands differ (an outer ring's dots
 * are always smaller than Today's bubbles) do not count. Pass `counts` to
 * look only at some bands: the overview counts the bands drawn at full
 * size, Today and the focused one (see `hasFullLabels`), not the outer
 * rings' dots. The key's "size = priority rank" shows only when this is at
 * least two, since items that all share a priority are drawn the same size.
 */
export function drawnSizeCount(
  items: readonly {
    id: string;
    priority: number;
    order?: number;
    cell: { band: RadarBand };
  }[],
  ranked = true,
  counts: (band: RadarBand) => boolean = () => true,
) {
  const bands = new Map<RadarBand, (typeof items)[number][]>();
  for (const item of items) {
    if (!counts(item.cell.band)) continue;
    const band = bands.get(item.cell.band);
    if (band) band.push(item);
    else bands.set(item.cell.band, [item]);
  }
  let most = 0;
  for (const band of bands.values())
    most = Math.max(
      most,
      new Set(
        ranked
          ? rankedTiers(band).values()
          : band.map(({ priority }) => priority),
      ).size,
    );
  return most;
}

/**
 * The three tier radii, in CSS pixels, for a radar `radarRadius` CSS pixels
 * from centre to rim: a share of that radius clamped to `TIER_RADIUS_RANGE`,
 * so every band and tier scales in proportion, and every step at least
 * `TIER_MIN_STEP`.
 */
export function tierRadii(
  band: RadarBand,
  radarRadius = 0,
): [number, number, number] {
  const shares = band === "today" ? TODAY_TIER_SHARES : OUTER_TIER_SHARES;
  const radius = Number.isFinite(radarRadius)
    ? clamp(
        radarRadius,
        band === "today" ? TIER_RADIUS_RANGE.min : TIER_RADIUS_RANGE.outerMin,
        TIER_RADIUS_RANGE.max,
      )
    : TIER_RADIUS_RANGE.max;
  const [low, mid, high] = shares.map((share) => share * radius);
  const stepped = Math.max(mid, low * TIER_MIN_STEP);
  return [low, stepped, Math.max(high, stepped * TIER_MIN_STEP)];
}

/**
 * A bubble's radius in the overview at 1×, in CSS pixels, for a radar
 * `radarRadius` CSS pixels in radius.
 */
export const tierRadius = (
  priority: number,
  band: RadarBand,
  radarRadius?: number,
) => tierRadii(band, radarRadius)[priorityTier(priority)];

/** New items start at priority 5, as the command model adds them. */
const NEW_ITEM_RADIUS = bubbleRadius(5);

/**
 * Where a new item's placeholder bubble sits for a click: the clicked point,
 * moved just enough for a default-size bubble to fit inside the cell (or,
 * inside an item, inside the item's circle).
 */
export function snapStart(
  point: Point,
  cell: Cell | null,
  /** The new bubble's radius in scene units, by default its size in an item. */
  size = NEW_ITEM_RADIUS,
) {
  const dx = point.x - CENTER.x;
  const dy = point.y - CENTER.y;
  const length = Math.hypot(dx, dy);
  if (!cell) {
    const reach = Math.min(length, GOAL_RADIUS - size);
    return {
      point: length
        ? {
            x: CENTER.x + (dx / length) * reach,
            y: CENTER.y + (dy / length) * reach,
          }
        : CENTER,
      radius: size,
    };
  }
  const { inner, outer, start, span } = cellBounds(cell);
  const whole = span > 2 * Math.PI - 1e-6;
  const sine = whole || span >= Math.PI ? 1 : Math.sin(span / 2);
  // A narrow ring or a thin wedge near the centre takes a smaller bubble.
  const radius = Math.min(
    size,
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
export const RING_PILL_HEIGHT = 19;
/**
 * A band thinner than this on screen at twelve o'clock carries no pill: the
 * pill's height and 3 px above and below it.
 */
export const RING_PILL_MIN_BAND = RING_PILL_HEIGHT + 6;
/** How far the Today pill sits inside Today's outer edge, in CSS pixels. */
const TODAY_PILL_INSET = 18;

export const ringLabelText = (band: RadarBand) =>
  RADAR_LABELS[band].toUpperCase();

/**
 * A band's pill on the upward axis, which stays upright on screen: the others
 * centred in their band, Today's near its outer edge. Today is a disc, so its
 * pill sits no higher than its corners stay 3 px inside the disc, and always
 * above the centre. Like every band, Today carries its pill whenever it is at
 * least `RING_PILL_MIN_BAND` thick on screen: a disc too small for the corners
 * (narrowed by another focus) drops the pill to 3 px above the centre, still
 * 3 px clear of the edge on the axis. The point is in scene units and the
 * half sizes in CSS pixels.
 */
export function ringLabel(
  band: RadarBand,
  edges: readonly number[] = boundaries,
  scale = 1,
) {
  const text = ringLabelText(band);
  const { inner, outer } = bandBounds(band, edges);
  const halfWidth = (text.length * 7.4 + 14) / 2;
  const halfHeight = RING_PILL_HEIGHT / 2;
  const margin = (RING_PILL_MIN_BAND - RING_PILL_HEIGHT) / 2;
  const thick = (outer - inner) * scale >= RING_PILL_MIN_BAND;
  if (band !== "today")
    return {
      text,
      point: polar(START, (inner + outer) / 2),
      halfWidth,
      halfHeight,
      /** Whether the band is thick enough on screen to carry its pill. */
      fits: thick,
    };
  // In CSS pixels from the centre: where the pill's top corners meet the disc.
  const rim = outer * scale - margin;
  const reach = Math.sqrt(Math.max(0, rim ** 2 - halfWidth ** 2)) - halfHeight;
  // A disc too small for the corners keeps its pill on the axis, 3 px clear
  // of both the centre and the edge: as low as it goes, so the corners stay
  // as far inside the disc as they can.
  const centre = Math.max(
    halfHeight + margin,
    Math.min(outer * scale - TODAY_PILL_INSET, reach),
  );
  return {
    text,
    point: polar(
      START,
      Math.max(0, Math.min(centre, rim - halfHeight)) / scale,
    ),
    halfWidth,
    halfHeight,
    fits: thick,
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
/**
 * As wrapped; whole on two narrow lines (a long one-line title, in a small
 * cell); cut to one line; cut to a narrow line; and, for an outer label only,
 * cut to about 8 characters, its last try before its dot goes without.
 */
export type LabelVariant = "full" | "narrow" | "short" | "tight" | "mini";
/**
 * Today labels sit under their bubble; outer ones beside it, outward, else
 * inward, else above or below it.
 */
export type LabelSide = "below" | "left" | "right" | "above";
export type PackedLabel = {
  variant: LabelVariant;
  side: LabelSide;
  /**
   * The bubble as packed is too small for its token (see `CellItem.token`), so
   * the label carries it on its sub-line, sized as `token.label`.
   */
  sub?: true;
};

type CellItem = LayoutItem & {
  /** A resize hint, not a position placed by the user. */
  seeded?: boolean;
  cell: Cell;
  /**
   * The label as wrapped, cut to one line and to a narrow one, in CSS pixels.
   * A variant too short to read is left out; a label with none is hidden.
   */
  label?: Partial<Record<LabelVariant, LabelSize>>;
  /**
   * The token drawn inside a bubble at least `radius` CSS pixels wide. A bubble
   * packed smaller draws it on its label's sub-line instead, so its label
   * takes these sizes, with that line, in place of `label`'s.
   */
  token?: {
    radius: number;
    label?: Partial<Record<LabelVariant, LabelSize>>;
  };
  /** Whether the bubble carries a state badge at its upper right. */
  badge?: boolean;
  /**
   * What the item needs: 2 when it needs the user, 1 while an agent works on
   * it. Its label is kept ahead of higher priorities.
   */
  attention?: number;
};

/**
 * The label sizes an item packs with at a bubble radius in scene units (`unit`
 * is one CSS pixel): without its token where the bubble holds it, else with
 * the token on the sub-line (see `CellItem.token`).
 */
function labelAt(item: CellItem, radius: number, unit: number) {
  return item.token && radius < item.token.radius * unit
    ? { label: item.token.label, sub: true as const }
    : { label: item.label, sub: undefined };
}

/**
 * What a packed label costs, the lower the better. A whole title on two
 * narrow lines costs least, then, with full labels (see `hasFullLabels`), a
 * whole one above its bubble, then a cut one, then none: a label goes above
 * its bubble only where it has no room under it, and is cut only where it has
 * no room whole on either side.
 */
const LABEL_RANK: Record<LabelVariant, number> = {
  full: 0,
  narrow: 1,
  short: 4,
  tight: 8,
  mini: 12,
};
const LABEL_ABOVE = 2;
const LABEL_NONE = 24;

/** A variant's cost on a side (see `LABEL_RANK`). */
function labelCost(
  variant: LabelVariant | null,
  side: LabelSide | undefined,
  fullLabels: boolean,
) {
  if (!variant) return LABEL_NONE;
  return (
    LABEL_RANK[variant] + (fullLabels && side === "above" ? LABEL_ABOVE : 0)
  );
}

/** Whether a label variant cuts its title short, with "…". */
const isCut = (variant: LabelVariant | null) =>
  variant === "short" || variant === "tight" || variant === "mini";

/** Whether an item has a label but no variant long enough to show. */
const unreadable = (item: CellItem) =>
  Boolean(item.label) && !Object.values(item.label!).some(Boolean);

/**
 * The order in which a cell keeps its labels when it cannot keep them all:
 * items that need the user, then those an agent is working on, then the
 * highest priorities.
 */
function byLabelImportance(a: CellItem, b: CellItem) {
  return (
    (b.attention ?? 0) - (a.attention ?? 0) ||
    b.priority - a.priority ||
    a.id.localeCompare(b.id)
  );
}

/** Clearances the packer keeps, in CSS pixels. */
export const RADAR_CLEARANCE: Clearance = {
  circle: 3,
  labelCircle: 6,
  label: 4,
  pill: 4,
};
/**
 * How many times a band with full labels is packed again at its smallest
 * slice's size before every same-rank bubble in it is drawn one size (see
 * `layoutRadar`): each pass only lowers the size, and a cell packed again at
 * a size it already fit at keeps it, so one or two passes settle it.
 */
const BAND_SIZE_PASSES = 6;
/** Space between a bubble and the band, slice and circle edges. */
const EDGE_MARGIN = 3;
const LABEL_EDGE_MARGIN = 2;
/**
 * How far a label box keeps inside the outer circle, in CSS pixels: 4 px from
 * the inner edge of the rim's drawn stroke (1.4 px wide at most, half of it
 * inside the radius), so no backlog label touches the outer border.
 */
export const RIM_LABEL_INSET = 4;
/** Half the widest stroke the outer circle is drawn with (a focused band). */
export const RIM_STROKE_INSIDE = 0.7;
const RIM_LABEL_MARGIN = RIM_LABEL_INSET + RIM_STROKE_INSIDE;
/**
 * How far the Today pill at twelve o'clock pushes the bubbles of the slice
 * under it in from Today's edge, past the edge margin, in CSS pixels, as
 * `sliceNeed` reckons it: to the pill's lower edge and its clearance below.
 */
export const TODAY_PILL_DROP =
  TODAY_PILL_INSET + RING_PILL_HEIGHT / 2 + RADAR_CLEARANCE.pill - EDGE_MARGIN;
/**
 * The width of a bubble's outline in CSS pixels, half of it outside its
 * radius: two outer dots keep the circle clearance between their outlines as
 * drawn, so they never look as if they touch.
 */
export const DOT_OUTLINE = 2;
/** Space between a bubble and its label, below or beside it. */
export const LABEL_GAP_BELOW = 3;
export const LABEL_GAP_SIDE = 5;
export const STATE_BADGE_RADIUS = 9;

/**
 * Whether a band's overview labels are full (a title on up to two lines
 * under the bubble, with its sub-line) rather than compact: the focused
 * band's, and Today's at every focus, so Today's titles keep their two-line
 * budget whichever band is focused.
 */
export function hasFullLabels(band: RadarBand, focus: RadarBand = "today") {
  return band === focus || band === "today";
}

/**
 * Which side of its bubble a label takes, from the bubble's place on screen:
 * a full label (see `hasFullLabels`) under it, every other beside it,
 * outward.
 */
export function labelSide(
  point: Point,
  band: RadarBand,
  focus: RadarBand = "today",
): LabelSide {
  if (hasFullLabels(band, focus)) return "below";
  return point.x >= CENTER.x ? "right" : "left";
}

/**
 * The sides a label may take, best first: under its bubble in the focused
 * band; beside it elsewhere, outward, or inward where the outer side has no
 * room (on the sides of the globe a straight label outward soon meets the
 * rim), then above or below it, where a horizontal line runs along the band
 * (the sides of the globe, where neither side has room across it).
 */
export function labelSides(
  point: Point,
  band: RadarBand,
  focus: RadarBand = "today",
): LabelSide[] {
  const side = labelSide(point, band, focus);
  // In the focused band a label that has no room under its bubble, such as
  // a title on two lines with its sub-line by the band's edge, goes above it
  // whole rather than cut.
  if (side === "below") return ["below", "above"];
  return [side, side === "right" ? "left" : "right", "above", "below"];
}

/**
 * How far above a bubble's centre a label above it ends, in CSS pixels at
 * `unit` 1: clear of the bubble and of its state badge at the upper right.
 */
export function labelAboveOffset(radius: number, unit = 1) {
  return (
    Math.max(radius, radius * 0.78 + (2 + STATE_BADGE_RADIUS) * unit) +
    LABEL_GAP_BELOW * unit
  );
}

/**
 * Where a band's labels may run, radially: the focused band's stay inside it,
 * and the compact labels of the other bands inside the run of unfocused bands
 * on their side of it (between Today and the rim at Today's focus), since a
 * straight label rarely fits inside one thin curved band.
 */
export function labelBounds(
  band: RadarBand,
  edges: readonly number[] = boundaries,
  focus: RadarBand = "today",
): RadialBounds {
  const index = RADAR_BANDS.indexOf(band);
  const focused = RADAR_BANDS.indexOf(focus);
  if (index === focused) return bandBounds(band, edges);
  return index < focused
    ? { inner: edges[0], outer: edges[focused] }
    : { inner: edges[focused + 1], outer: edges[RADAR_BANDS.length] };
}

/** The most distant corner, not just the end of the label's centre line. */
export function labelReach(rect: Rect) {
  return Math.hypot(
    Math.max(Math.abs(rect.left - CENTER.x), Math.abs(rect.right - CENTER.x)),
    Math.max(Math.abs(rect.top - CENTER.y), Math.abs(rect.bottom - CENTER.y)),
  );
}

function insideRadarRim(rect: Rect, unit: number) {
  return labelReach(rect) <= RADAR_RADIUS - RIM_LABEL_MARGIN * unit + 1e-9;
}

/**
 * Recheck the outer title as drawn. A compact line can span unfocused
 * bands, but its halo must clear both Today and the rim, and even bare
 * neighbouring dots reserve their space. All coordinates are scene units.
 */
export function outerLabelFits(
  box: Rect,
  todayRadius: number,
  unit: number,
  id: string,
  obstacles: readonly (Circle & { id: string })[],
) {
  const clearance = clearanceIn(unit).labelCircle;
  return (
    insideRadarRim(box, unit) &&
    pointRectDistance(CENTER, box) >= todayRadius + RIM_LABEL_MARGIN * unit &&
    obstacles.every(
      (circle) =>
        circle.id === id || circleRectGap(circle, box) >= clearance - 1e-9,
    )
  );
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
  if (side === "above") {
    const bottom = point.y - labelAboveOffset(radius, unit);
    return {
      left: point.x - (size.width / 2) * unit,
      right: point.x + (size.width / 2) * unit,
      top: bottom - size.height * unit,
      bottom,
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

type Packed = Placed[];

/**
 * Clearances in scene units, for `unit` scene units per CSS pixel. A label
 * keeps its clearance from a bubble's outline as drawn, half of which lies
 * outside its radius (see `DOT_OUTLINE`), so every line of a label, the last
 * of a two-line title included, keeps the whole 6 px from the stroke.
 */
function clearanceIn(unit: number): Clearance {
  return {
    circle: RADAR_CLEARANCE.circle * unit,
    labelCircle: (RADAR_CLEARANCE.labelCircle + DOT_OUTLINE / 2) * unit,
    label: RADAR_CLEARANCE.label * unit,
    pill: RADAR_CLEARANCE.pill * unit,
  };
}

/**
 * The clearances a band's bubbles keep from each other, in scene units:
 * bubbles with full labels keep a label's clearance, so two in one slice
 * never almost touch, and the outer rings' dots keep the circle clearance
 * between their drawn outlines (see `DOT_OUTLINE`).
 */
function bandClearance(band: RadarBand, focus: RadarBand, unit: number) {
  const gap = clearanceIn(unit);
  return {
    ...gap,
    circle: hasFullLabels(band, focus)
      ? Math.max(gap.circle, gap.labelCircle)
      : gap.circle + DOT_OUTLINE * unit,
  };
}

/**
 * The edge checks for one cell as drawn on screen: what keeps a bubble, its
 * badge and its label box inside the band, the slice and the circle, and clear
 * of the ring label pills. Every label stays inside the circle: an outer
 * ring's label that has no room there goes, and its dot counts in its
 * slice's "+N" (see `layoutRadar`).
 */
function cellGuards(
  cell: Cell,
  unit: number,
  pills: readonly Rect[],
  edges: readonly number[],
  turn: number,
  focus: RadarBand,
  /**
   * How far a label box keeps inside the outer circle, in CSS pixels: the
   * rim's clearance as drawn (see `RIM_LABEL_INSET`) by default. Packing a
   * cell uses the plain edge margin, so the rim's inset never makes a cell
   * take a smaller bubble size: a label that fits only that way afterwards
   * takes another side, a shorter cut or goes (see `layoutRadar`).
   */
  rimMargin = RIM_LABEL_MARGIN,
) {
  const screen = screenCell(cell, edges, turn);
  const { inner, outer, start, span, whole, rays } = screen;
  const gap = clearanceIn(unit);
  const dotEdge = (DOT_OUTLINE / 2) * unit;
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
    // An outer ring's dot keeps the pill clearance from its outline as
    // drawn, so a ring label is never squeezed between two dots.
    const pillGap = gap.pill + (hasFullLabels(cell.band, focus) ? 0 : dotEdge);
    return pills.every((pill) => circleRectGap(circle, pill) >= pillGap);
  }

  // An unfocused band's label may run across the unfocused bands on its side
  // of the focused one: a straight label rarely fits inside one thin curved
  // band where it runs up and down, and its own band alone would leave only
  // "+N" chips. It still keeps out of the focused band, inside the rim and its
  // slice, and clear of other bubbles and labels.
  const { inner: labelInner, outer: labelOuter } = labelBounds(
    cell.band,
    edges,
    focus,
  );
  // A slice up to a half turn wide holds a point on the inner side of both
  // its rays, which two cross products tell without an angle.
  const halfTurn = !whole && span <= Math.PI;
  const startRay = { x: Math.cos(start), y: Math.sin(start) };
  const endRay = { x: Math.cos(start + span), y: Math.sin(start + span) };
  const inSlice = (x: number, y: number) =>
    halfTurn
      ? startRay.x * y - startRay.y * x >= 0 && x * endRay.y - y * endRay.x >= 0
      : angleIn({ x: x + CENTER.x, y: y + CENTER.y }) <= span;

  /**
   * A label box stays in its band (or run of bands), slice and the circle:
   * an outer ring's label never runs out past the rim.
   */
  function rectFits(rect: Rect) {
    const margin = LABEL_EDGE_MARGIN * unit;
    // At the outer circle, the rim's own clearance (see `RIM_LABEL_INSET`).
    const outerMargin =
      (labelOuter >= RADAR_RADIUS - 1e-6 ? rimMargin : LABEL_EDGE_MARGIN) *
      unit;
    // The cheapest checks first: the corner furthest from the centre inside
    // the circle, then every corner inside the slice.
    const left = rect.left - CENTER.x;
    const right = rect.right - CENTER.x;
    const top = rect.top - CENTER.y;
    const bottom = rect.bottom - CENTER.y;
    const reach = labelOuter - outerMargin;
    if (reach < 0) return false;
    if (
      Math.max(left * left, right * right) +
        Math.max(top * top, bottom * bottom) >
      reach * reach
    )
      return false;
    if (
      !whole &&
      ![
        [left, top],
        [right, top],
        [left, bottom],
        [right, bottom],
      ].every(([x, y]) => inSlice(x, y))
    )
      return false;
    // Match the visible Today rim guard before choosing a side. Otherwise
    // a valid alternate position can be lost when the highlight fades.
    const innerMargin = focus === "today" ? rimMargin * unit : margin;
    if (
      labelInner > 0 &&
      pointRectDistance(CENTER, rect) < labelInner + innerMargin
    )
      return false;
    if (
      !whole &&
      rays.some((end) => segmentRectGap(CENTER, end, rect) < margin)
    )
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
 * pixel. More important items are placed first (see `byLabelImportance`), so
 * a less important one moves within the cell when there is no room; failing
 * that, labels are cut to one line, then to a narrow one, and only then hidden,
 * the least important first.
 */
function packCell(
  group: readonly CellItem[],
  unit: number,
  pills: readonly Rect[],
  edges: readonly number[],
  turn: number,
  /**
   * Whether every label must fit, the less important labels may be left out,
   * or bubbles may also shrink below 0.6 of their size.
   */
  mode: "labels" | "drop" | "shrink",
  /** What neighbouring cells already placed, which labels must clear too. */
  neighbours: readonly Footprint[] = [],
  {
    focus = "today",
    shrink: bandShrink = 1,
    largest = 1,
    final = false,
    rimMargin = LABEL_EDGE_MARGIN,
  }: {
    /** The band whose labels hang under their bubbles, as Today's do. */
    focus?: RadarBand;
    /** How much the band's bubbles shrink against their size at 1×. */
    shrink?: number;
    /**
     * The largest share of their size the cell's bubbles may take: the size
     * its whole band is drawn at (see `layoutRadar`), so bubbles of one rank
     * are the same size in every slice. Smaller only where the cell needs it.
     */
    largest?: number;
    /** The last try: the kept labels may go even with ring labels in place. */
    final?: boolean;
    /**
     * How far labels keep inside the outer circle, in CSS pixels: the plain
     * edge margin, so the bubble size a cell takes never depends on the rim's
     * drawn inset (see `cellGuards`).
     */
    rimMargin?: number;
  } = {},
): Packed | undefined {
  const { cell } = group[0];
  /** The radar's radius on screen, which the bubble tiers scale with. */
  const screenRadius = RADAR_RADIUS / unit;
  /** A bubble's radius at a shrink, in scene units. */
  const sized = (item: CellItem, shrink: number) =>
    tierRadii(cell.band, screenRadius)[
      item.tier ?? priorityTier(item.priority)
    ] *
    unit *
    bandShrink *
    shrink;
  /** Shrinks to try, never above `largest`, each once. */
  const capped = (shrinks: readonly number[]) => [
    ...new Set(shrinks.map((shrink) => Math.min(shrink, largest))),
  ];
  const guards = cellGuards(cell, unit, pills, edges, turn, focus, rimMargin);
  const { screen, angleIn, circleFits } = guards;
  const { rectFits } = guards;
  const gap = bandClearance(cell.band, focus, unit);
  const { inner, outer, start, span, whole } = screen;

  const area = ((outer ** 2 - inner ** 2) * span) / 2;
  const step = Math.min(5 * unit, Math.sqrt(area / (12 * group.length)));
  const radialSteps = Math.max(1, Math.ceil((outer - inner) / step));
  type Slot = {
    point: Point;
    position: Position;
    /** Room for a bubble here: to the band, slice and ring labels. */
    room: number;
    /** Which spot this is, for the checks cached by spot. */
    index: number;
  };
  const edgeMargin = EDGE_MARGIN * unit;
  // An outer ring's dot keeps the pill clearance from its outline as drawn.
  const pillOutline = hasFullLabels(cell.band, focus)
    ? 0
    : (DOT_OUTLINE / 2) * unit;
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
      space = Math.min(
        space,
        pointRectDistance(point, pill) - gap.pill - pillOutline,
      );
    return space;
  }
  let spots = 0;
  const slot = (position: Position): Slot => {
    const point = screen.point(position);
    return { position, point, room: room(point), index: spots++ };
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
  // more of its labels whole wins. With full labels (Today and the focused
  // band) a stored place is only where a bubble starts: where keeping every
  // bubble at its stored spot would put a title above its bubble or cut it,
  // the cell is also packed as if none had one, and a stored spot gives way
  // to a spread that keeps the titles whole under their bubbles.
  const fullCell = hasFullLabels(cell.band, focus);
  const freeable = fullCell && group.some(({ position }) => position);
  const bySeed = (a: CellItem, b: CellItem) =>
    seedPosition(a.id).angle - seedPosition(b.id).angle ||
    a.id.localeCompare(b.id);
  const automaticOf = (free: boolean) =>
    group.filter(({ position }) => free || !position).sort(bySeed);
  const automatic = automaticOf(false);
  const everyone = freeable ? automaticOf(true) : automatic;
  function spread(item: CellItem, among: readonly CellItem[]): Position {
    const index = among.indexOf(item);
    const angle = 0.12 + (0.76 * (index + 1)) / (among.length + 1);
    if (cell.band !== focus) return { angle, radius: 0.5 };
    // The outer part of the band has the longest arc; more items alternate.
    return {
      angle,
      radius: among.length > 3 && index % 2 ? 0.42 : 0.7,
    };
  }
  /** Or stacked from the rim inward, alternating sides of the midline. */
  function stack(item: CellItem, among: readonly CellItem[]): Position {
    const index = among.indexOf(item);
    const last = Math.max(1, among.length - 1);
    return {
      angle: index % 2 ? 0.62 : 0.38,
      radius: 0.88 - (0.7 * index) / last,
    };
  }
  function arrange(start: "seed" | "spread" | "stack", free = false) {
    const among = free ? everyone : automatic;
    const automaticAt =
      start === "spread" ? spread : start === "stack" ? stack : null;
    return group
      .map((source) => {
        const item = free ? { ...source, position: undefined } : source;
        const preferred = slot(
          item.position ??
            (automaticAt ? automaticAt(item, among) : seedPosition(item.id)),
        );
        let nearby: typeof candidates | undefined;
        /** For each key, the spots found to fit so far and where to go on. */
        const fitting = new Map<object, { spots: Slot[]; next: number }>();
        // Sorted once, on the first miss.
        const sorted = () => {
          if (nearby) return nearby;
          const distances = candidates.map(
            ({ point }) =>
              (point.x - preferred.point.x) ** 2 +
              (point.y - preferred.point.y) ** 2,
          );
          return (nearby = candidates
            .map((_, index) => index)
            .sort((a, b) => distances[a] - distances[b])
            .map((index) => candidates[index]));
        };
        return {
          ...item,
          preferred,
          /**
           * The spots nearest first where `fits` holds, a check of what fits
           * whatever else is placed: each spot is checked once for each
           * `key`, and only as far as a search goes.
           */
          nearby(key: object, fits: (spot: Slot) => boolean) {
            let found = fitting.get(key);
            if (!found) fitting.set(key, (found = { spots: [], next: 0 }));
            const { spots } = found;
            const all = sorted();
            /** The `index`th spot that fits, or none past the last. */
            return (index: number): Slot | undefined => {
              while (index >= spots.length && found.next < all.length) {
                const spot = all[found.next++];
                if (fits(spot)) spots.push(spot);
              }
              return spots[index];
            };
          },
        };
      })
      .sort(
        (a, b) =>
          Number(Boolean(b.position)) - Number(Boolean(a.position)) ||
          byLabelImportance(a, b),
      );
  }
  const arrangements = [
    ...(automatic.length > 1
      ? [arrange("seed"), arrange("spread"), arrange("stack")]
      : [arrange("seed")]),
    // Tried only after the stored places, so a tie keeps them.
    ...(freeable
      ? everyone.length > 1
        ? [
            arrange("seed", true),
            arrange("spread", true),
            arrange("stack", true),
          ]
        : [arrange("seed", true)]
      : []),
  ];
  /** The first arrangement in which no bubble keeps a stored place. */
  const freest =
    arrangements.find((ordered) =>
      ordered.every(({ position }) => !position),
    ) ?? arrangements[0];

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
  // Footprints whose boxes lie further apart than the widest clearance are
  // clear of each other, which skips most of the pairwise checks.
  const reach = Math.max(gap.circle, gap.labelCircle, gap.label);
  const nearbyBoxes = nearby.map(footprintBox);
  /** Whether a footprint keeps clear of what the cells before placed. */
  const clearOfNeighbours = (print: Footprint) => {
    const own = footprintBox(print);
    for (let index = 0; index < nearby.length; index++)
      if (
        rectGap(own, nearbyBoxes[index]) < reach &&
        !footprintsClear(print, nearby[index], gap)
      )
        return false;
    return true;
  };
  /**
   * Whether a footprint, its box `own`, keeps clear of what this cell placed
   * so far, their boxes `boxes`.
   */
  const clearOfPlaced = (
    print: Footprint,
    own: Rect,
    placed: readonly Placed[],
    boxes: readonly Rect[],
  ) => {
    for (let index = 0; index < placed.length; index++)
      if (
        rectGap(own, boxes[index]) < reach &&
        !footprintsClear(print, placed[index].footprint, gap)
      )
        return false;
    return true;
  };
  // What fits a spot whatever this cell places: a bubble (and its badge)
  // inside the cell, a label box inside its band, slice and circle, each clear
  // of what the cells before placed. Each is checked once a spot (by its
  // `index`), however many attempts try it, in tables an attempt looks up once
  // an item and label.
  /** A table with a slot for every spot so far, packed for fast lookups. */
  const blank = <T>(): (T | undefined)[] =>
    new Array<T | undefined>(spots + 16).fill(undefined);
  const sidesAt: (LabelSide[] | undefined)[] = blank();
  /** The sides a label may take at a spot, best first (see `labelSides`). */
  const sidesOf = (spot: Slot) =>
    (sidesAt[spot.index] ??= labelSides(spot.point, cell.band, focus));
  type Bubble = { print: Footprint; box: Rect };
  type BubbleTable = (Bubble | null | undefined)[];
  const bubbleTables = new Map<number, BubbleTable>();
  /** The spots' bubbles at a radius, with a badge or without. */
  const bubbleTable = (radius: number, badge: boolean) => {
    const key = badge ? -radius : radius;
    let table = bubbleTables.get(key);
    if (!table) bubbleTables.set(key, (table = blank()));
    return table;
  };
  /** A bubble (and its badge) at a spot, if it fits the cell there. */
  const bubbleIn = (
    table: BubbleTable,
    spot: Slot,
    radius: number,
    badge: boolean,
  ) => {
    let bubble = table[spot.index];
    if (bubble === undefined) {
      bubble = null;
      if (spot.room >= radius) {
        const circles: Circle[] = [{ ...spot.point, r: radius }];
        if (badge) circles.push(badgeCircle(spot.point, radius, unit));
        const print = { circles, rects: [] };
        if (
          circles.slice(1).every((circle) => circleFits(circle, false)) &&
          clearOfNeighbours(print)
        )
          bubble = { print, box: footprintBox(print) };
      }
      table[spot.index] = bubble;
    }
    return bubble;
  };
  type LabelTable = {
    rects: (Rect | null | undefined)[];
  };
  const labelTables = new Map<string, Map<number, LabelTable[]>>();
  /**
   * The spots' label boxes of a size on their `turn`th side, around a bubble
   * of a radius, with a badge or without.
   */
  const labelTable = (
    radius: number,
    badge: boolean,
    size: LabelSize,
    turn: number,
  ) => {
    // Variants of one size (a short title is often its own cut) share one.
    const dimensions = `${size.width}x${size.height}`;
    let bySize = labelTables.get(dimensions);
    if (!bySize) labelTables.set(dimensions, (bySize = new Map()));
    const key = badge ? -radius : radius;
    let byTurn = bySize.get(key);
    if (!byTurn) bySize.set(key, (byTurn = []));
    return (byTurn[turn] ??= { rects: blank() });
  };
  /** A label's box at a spot, if it fits the cell there. */
  const labelIn = (
    table: LabelTable,
    spot: Slot,
    radius: number,
    size: LabelSize,
    turn: number,
  ) => {
    let rect = table.rects[spot.index];
    if (rect === undefined) {
      const side = sidesOf(spot)[turn];
      const box = side && labelBox(spot.point, radius, size, side, unit);
      rect =
        box && rectFits(box) && clearOfNeighbours({ circles: [], rects: [box] })
          ? box
          : null;
      table.rects[spot.index] = rect;
    }
    return rect;
  };
  /**
   * Whether an item alone at a spot shows its title whole on either side,
   * clear of the neighbouring cells: what `attemptIn` finds for it with
   * nothing else placed and a budget of a cut label, checked directly.
   */
  function wholeAt(
    item: CellItem,
    spot: Slot,
    shrink: number,
    variants: (item: CellItem) => Try[],
  ) {
    const radius = sized(item, shrink);
    const badge = Boolean(item.badge);
    const { label } = labelAt(item, radius, unit);
    if (!label) return false;
    if (!bubbleIn(bubbleTable(radius, badge), spot, radius, badge))
      return false;
    for (const turn of [0, 1])
      for (const { variant } of variants(item)) {
        if (!variant || isCut(variant)) continue;
        const size = label[variant];
        if (!size || price(variant, turn) >= LABEL_RANK.short) continue;
        const rect = labelIn(
          labelTable(radius, badge, size, turn),
          spot,
          radius,
          size,
          turn,
        );
        if (rect) return true;
      }
    return false;
  }
  type Pass = { turn: number; options: Try[] };
  const passCache = new WeakMap<
    (item: CellItem) => Try[],
    Map<string, Pass[]>
  >();
  /**
   * The label variants an item tries, side by side, best first: once a
   * label found no room (`full`), an item that may go without looks only for
   * the narrowest.
   */
  function passesFor(
    item: CellItem,
    variants: (item: CellItem) => Try[],
    full: boolean,
    label: boolean,
  ): Pass[] {
    let byItem = passCache.get(variants);
    if (!byItem) passCache.set(variants, (byItem = new Map()));
    const key = `${item.id}\n${full}\n${label}`;
    const cached = byItem.get(key);
    if (cached) return cached;
    const options = variants(item);
    const optional = options.some(({ variant }) => !variant);
    const tries =
      full && optional && label
        ? options.filter(({ variant }) => !variant || variant === "tight")
        : options;
    // A label beside its bubble faces outward wherever any variant has
    // room, and turns inward only where none has, then above or below it:
    // the bubble goes without only if no side has room.
    // Going without a label comes after every side. With full labels (the
    // focused band and Today) a label stays under its bubble: the whole
    // title, on its lines and then on two narrow ones, is tried under it
    // anywhere in the cell, then above it, and only then is it cut, again
    // under it first. Elsewhere every variant tries one side before the
    // next side.
    const labelled = tries.filter(({ variant }) => variant);
    const unlabelled = tries.filter(({ variant }) => !variant);
    const whole = labelled.filter(({ variant }) => !isCut(variant));
    const cut = labelled.filter(({ variant }) => isCut(variant));
    const passes: Pass[] = [
      ...(!label
        ? []
        : hasFullLabels(cell.band, focus)
          ? [whole, cut].flatMap((options) =>
              [0, 1].flatMap((turn) =>
                options.map((option) => ({ turn, options: [option] })),
              ),
            )
          : [0, 1, 2, 3].map((turn) => ({ turn, options: labelled }))),
      ...(unlabelled.length ? [{ turn: 0, options: unlabelled }] : []),
    ];
    byItem.set(key, passes);
    return passes;
  }
  // Each item an attempt places checks its bubble at a spot once, whatever
  // labels it tries there: the check is kept under the item's stamp.
  let bareStamp = 0;
  const bareStamps: number[] = [];
  const bareFound: (Bubble | null)[] = [];
  function attemptIn(
    ordered: ReturnType<typeof arrange>,
    shrink: number,
    variants: (item: CellItem) => Try[],
    /** Gives up once the labels cost this much (see `cost`). */
    budget = Infinity,
  ) {
    const placed: Placed[] = [];
    const placedBoxes: Rect[] = [];
    let spent = 0;
    // Once a label finds no room, the less important ones that may go
    // without only look for the narrowest.
    let full = false;
    for (const item of ordered) {
      const radius = sized(item, shrink);
      // A bubble too small for its token packs the label with it below.
      const { label, sub } = labelAt(item, radius, unit);
      const badge = Boolean(item.badge);
      const bubbles = bubbleTable(radius, badge);
      // The bubble and its badge alone, checked once for each spot.
      const stamp = ++bareStamp;
      const bubbleAt = (spot: Slot) => {
        if (bareStamps[spot.index] === stamp) return bareFound[spot.index];
        let bubble = bubbleIn(bubbles, spot, radius, badge);
        if (
          bubble &&
          !clearOfPlaced(bubble.print, bubble.box, placed, placedBoxes)
        )
          bubble = null;
        bareStamps[spot.index] = stamp;
        bareFound[spot.index] = bubble;
        return bubble;
      };
      /** The label boxes for a variant on its `turn`th side. */
      const tableFor = ({ variant }: Try, turn: number) => {
        const size = variant ? label?.[variant] : undefined;
        return size && labelTable(radius, badge, size, turn);
      };
      /**
       * The bubble at `spot` with the label variant, on its `turn`th side
       * (see `labelSides`): under it in the focused band; outward, inward,
       * above or below elsewhere.
       */
      const place = (
        spot: Slot,
        { variant }: Try,
        turn = 0,
        table?: LabelTable,
      ) => {
        const size = variant ? label?.[variant] : undefined;
        if (variant && !size) return undefined;
        // What the spot holds whatever else is placed, before what is.
        const rect =
          size && table ? labelIn(table, spot, radius, size, turn) : undefined;
        if (rect === null) return undefined;
        const side = sidesOf(spot)[turn];
        if (!side) return undefined;
        const bubble = bubbleAt(spot);
        if (!bubble) return undefined;
        let rects: Rect[] = [];
        if (rect) {
          if (
            !clearOfPlaced(
              { circles: [], rects: [rect] },
              rect,
              placed,
              placedBoxes,
            )
          )
            return undefined;
          rects = [rect];
        }
        return {
          id: item.id,
          position: spot.position,
          scale: radius / bubbleRadius(item.priority),
          label:
            variant && size ? { variant, side, ...(sub && { sub }) } : null,
          footprint: { circles: bubble.print.circles, rects },
        };
      };
      const passes = passesFor(item, variants, full, Boolean(label));
      let found: Placed | undefined;
      // A bubble the person put somewhere stays there if any label fits.
      if (item.position)
        place: for (const { turn, options } of passes)
          for (const option of options) {
            found = place(item.preferred, option, turn, tableFor(option, turn));
            if (found) break place;
          }
      // Otherwise the best label anywhere in the cell, nearest first.
      search: for (const { turn, options } of found ? [] : passes)
        for (const option of options) {
          if (spent + price(option.variant, turn) >= budget) break search;
          const table = tableFor(option, turn);
          found = place(item.preferred, option, turn, table);
          if (found) break search;
          // Only the spots where the bubble and this label fit the cell.
          const size = table && label![option.variant!]!;
          const spotsNear = item.nearby(
            table ?? bubbles,
            (spot) =>
              (!size || labelIn(table, spot, radius, size, turn) !== null) &&
              bubbleIn(bubbles, spot, radius, badge) !== null,
          );
          for (
            let index = 0, candidate = spotsNear(0);
            candidate;
            candidate = spotsNear(++index)
          ) {
            found = place(candidate, option, turn, table);
            if (found) break;
          }
          if (found) break search;
        }
      if (!found) return undefined;
      if (label && !found.label && !unreadable(item)) full = true;
      spent += placedCost(found.label);
      if (spent >= budget) return undefined;
      placed.push(found);
      placedBoxes.push(footprintBox(found.footprint));
    }
    return placed;
  }

  // Placements compare by what their labels cost (see `LABEL_RANK`).
  const fullLabels = hasFullLabels(cell.band, focus);
  const placedCost = (label: PackedLabel | null) =>
    labelCost(label?.variant ?? null, label?.side, fullLabels);
  /** What a label variant on its `turn`th side costs: above is the second. */
  const price = (variant: LabelVariant | null, turn: number) =>
    labelCost(variant, turn > 0 ? "above" : "below", fullLabels);
  const cost = (placed: readonly Placed[]) =>
    placed.reduce((sum, { label }) => sum + placedCost(label), 0);
  /**
   * Whether any of an item's label variants could fit the cell's label room
   * at all: its box, less a grid step all round, somewhere on a grid of that
   * step across the slice. A label that fits somewhere holds such a smaller
   * box about the grid point nearest its centre, so a label with no room on
   * the grid has none anywhere, at any bubble size.
   */
  function labelRoom(item: CellItem) {
    const sizes = [
      ...Object.values(item.label ?? {}),
      ...Object.values(item.token?.label ?? {}),
    ].filter(Boolean) as LabelSize[];
    if (!sizes.length) return false;
    const step = 3 * unit;
    let left = CENTER.x;
    let right = CENTER.x;
    let top = CENTER.y;
    let bottom = CENTER.y;
    for (let index = 0; index <= 32; index++) {
      const point = polar(start + (span * index) / 32, RADAR_RADIUS);
      left = Math.min(left, point.x);
      right = Math.max(right, point.x);
      top = Math.min(top, point.y);
      bottom = Math.max(bottom, point.y);
    }
    return sizes.some(({ width, height }) => {
      const halfWidth = Math.max(0, (width * unit) / 2 - step);
      const halfHeight = Math.max(0, (height * unit) / 2 - step);
      for (let y = top; y <= bottom + 2 * step; y += 2 * step)
        for (let x = left; x <= right + 2 * step; x += 2 * step)
          if (
            rectFits({
              left: x - halfWidth,
              right: x + halfWidth,
              top: y - halfHeight,
              bottom: y + halfHeight,
            })
          )
            return true;
      return false;
    });
  }
  /**
   * The least the cell's labels can cost at a size: each item's cheapest
   * label where its bubble and label fit the cell with nothing else of the
   * cell placed, at any spot a search may try.
   */
  function floor(shrink: number, variants: (item: CellItem) => Try[]) {
    const spots = [
      ...candidates,
      ...arrangements.flatMap((ordered) =>
        ordered.map(({ preferred }) => preferred),
      ),
    ];
    let total = 0;
    for (const item of group) {
      const radius = sized(item, shrink);
      const badge = Boolean(item.badge);
      const bubbles = bubbleTable(radius, badge);
      const { label } = labelAt(item, radius, unit);
      let least = Infinity;
      for (const { variant } of variants(item))
        for (let turn = 0; turn < (fullLabels ? 2 : 4); turn++) {
          const own = price(variant, turn);
          if (own >= least) continue;
          const size = variant ? label?.[variant] : undefined;
          if (variant && !size) continue;
          const table = size && labelTable(radius, badge, size, turn);
          if (
            spots.some((spot) => {
              const rect =
                size && table ? labelIn(table, spot, radius, size, turn) : null;
              if (size && !rect) return false;
              return bubbleIn(bubbles, spot, radius, badge) !== null;
            })
          )
            least = own;
        }
      total += least;
    }
    return total;
  }
  /**
   * How many spots the lead bubble of a small cell tries in its first sweep
   * across the cell (a slice of two that still cuts a title then tries the
   * spots in between, see `attempt`).
   */
  const ANCHORS = 40;
  /** The better of the arrangements, by how much of their labels they keep. */
  function attempt(
    shrink: number,
    variants: (item: CellItem) => Try[],
    /** Whether a small cell of full labels also spreads its lead about. */
    explore = false,
  ) {
    let best: Placed[] | undefined;
    // No placement costs less than the floor, and each search below keeps
    // only a cheaper one than it has, so one at the floor is final.
    let lowest: number | undefined;
    const atFloor = (placed: readonly Placed[] | undefined) =>
      placed !== undefined &&
      cost(placed) <=
        (cost(placed) === 0 ? 0 : (lowest ??= floor(shrink, variants)));
    for (const ordered of arrangements) {
      const placed = attemptIn(ordered, shrink, variants);
      if (placed && (!best || cost(placed) < cost(best))) best = placed;
      if (atFloor(best)) break;
    }
    // In a cell of a few items, the ones cut go first in case the others fit
    // around them: a label is cut only where the cell really has no room.
    if (best && !atFloor(best) && group.length <= 6) {
      const cut = new Set(
        best
          .filter(
            ({ label }) =>
              label === null ||
              label.variant !== "full" ||
              (fullLabels && label.side === "above"),
          )
          .map(({ id }) => id),
      );
      for (const ordered of arrangements) {
        const reordered = [...ordered].sort(
          (a, b) =>
            Number(Boolean(b.position)) - Number(Boolean(a.position)) ||
            Number(cut.has(b.id)) - Number(cut.has(a.id)),
        );
        const placed = attemptIn(reordered, shrink, variants);
        if (placed && cost(placed) < cost(best)) best = placed;
        if (atFloor(best)) break;
      }
    }
    // A slice of two or three full labels at full size may still have room
    // for each under its bubble once they spread out: the lead bubble starts
    // from spots across the cell in turn, and the others find room around
    // it, before a label goes above its bubble or is cut.
    if (
      explore &&
      fullLabels &&
      group.length <= 3 &&
      !atFloor(best) &&
      (!best ||
        best.some(
          ({ label }) =>
            !label || isCut(label.variant) || label.side === "above",
        ))
    ) {
      // Each bubble placed automatically leads in turn, the others after it
      // in order of importance.
      const first = freest;
      const leaders = first.filter(({ position }) => !position);
      const fixed = first.filter(({ position }) => position);
      const leads = leaders.map((leader) => {
        const others = leaders.filter((item) => item !== leader);
        const at = (spot: Slot) => ({
          ...leader,
          preferred: spot,
          // The lead keeps to its spot: a nearer one is another anchor's.
          nearby: () => () => undefined,
        });
        // The anchors: spots spread across those where the lead's title fits
        // whole, by the cell's edges and the others, or across the whole
        // cell where it fits whole nowhere.
        const whole = candidates.filter((spot) =>
          fixed.length
            ? attemptIn(
                [...fixed, at(spot)],
                shrink,
                variants,
                LABEL_RANK.short,
              )
            : wholeAt(leader, spot, shrink, variants),
        );
        const spots = whole.length ? whole : candidates;
        const stride = Math.max(1, Math.ceil(spots.length / ANCHORS));
        return { others, at, whole, spots, stride };
      });
      /** Leads from every `stride`th spot from `offset`, the others after. */
      const sweep = (
        { others, at, spots, stride }: (typeof leads)[number],
        offset: number,
      ) => {
        // The others follow in either order.
        for (const rest of others.length > 1
          ? [others, others.toReversed()]
          : [others])
          for (let index = offset; index < spots.length; index += stride) {
            const placed = attemptIn(
              [...fixed, at(spots[index]), ...rest],
              shrink,
              variants,
              best ? cost(best) : Infinity,
            );
            if (placed && (!best || cost(placed) < cost(best))) best = placed;
            if (atFloor(best)) return true;
          }
        return false;
      };
      for (const lead of leads) if (sweep(lead, 0)) return best;
      // Spread across the cell first. A slice of two whose sweep still cuts
      // a title then tries the spots in between, where the lead's title fits
      // whole: a title is cut only where no spread of the slice leaves room
      // for it whole.
      if (
        group.length === 2 &&
        best?.some(({ label }) => !label || isCut(label.variant))
      )
        for (const lead of leads)
          for (
            let offset = 1;
            lead.whole.length && offset < lead.stride;
            offset++
          )
            if (sweep(lead, offset)) return best;
    }
    return best;
  }

  // Labels drop back in steps, the least important first: every label as
  // wrapped, then cut to one line, then to a narrow line ending in "…" after a
  // whole word; only then do the least important go without. Every variant
  // stays inside its band, slice and circle, on its outer side.
  const count = group.length;
  const labelled = group.some(({ label }) => label);
  const importance = new Map(
    [...group].sort(byLabelImportance).map(({ id }, index) => [id, index]),
  );
  // A small cell may also put a long one-line title on two narrow lines
  // before cutting it; a crowded one keeps to the one-line cuts.
  const WHOLE: Try[] = [
    { variant: "full" },
    ...(group.length <= 6 ? [{ variant: "narrow" as const }] : []),
    { variant: "short" },
    { variant: "tight" },
  ];
  // An outer label's `mini` cut is no part of packing a cell: it is tried
  // only once the whole radar is packed, for a dot left without a label, so
  // it never takes room the cells packed after it need.
  const ONE_LINE: Try[] = [{ variant: "short" }, { variant: "tight" }];
  const NONE: Try[] = [{ variant: null }];
  /**
   * The label variants each item may take: the `wrapped` most important may
   * wrap, the others keep one line, and those `hide` picks may go without.
   */
  const labels =
    (wrapped: number, hide: (item: CellItem) => boolean) =>
    (item: CellItem): Try[] => {
      if (!item.label) return NONE;
      const own = (
        importance.get(item.id)! < wrapped ? WHOLE : ONE_LINE
      ).filter(({ variant }) => variant && item.label![variant]);
      if (!own.length) return NONE;
      return hide(item) ? [...own, ...NONE] : own;
    };
  const all = () => true;
  const none = () => false;
  /** Always wrapped where they fit: the three most important. */
  const KEEP_WRAPPED = Math.min(3, count);
  const squeezes = labelled ? [...new Set([count, KEEP_WRAPPED])] : [0];
  // Whether every bubble with its narrowest label could cover no more than
  // the cell at a size, else there is no point trying to place them all.
  const roomFor = (shrink: number) =>
    group.reduce((sum, item) => {
      const radius = sized(item, shrink);
      const label = labelAt(item, radius, unit).label?.tight;
      return (
        sum +
        Math.PI * radius ** 2 +
        (label ? label.width * label.height * unit ** 2 : 0)
      );
    }, 0) <= area;
  // A label too short to read is always hidden, so a cell holding one packs
  // as crowded, from full size.
  const unread = group.some(unreadable);
  // A crowded mode follows the one before it, which already tried these.
  // With full labels, slightly smaller bubbles beat a cut title: the cell
  // keeps the first size at which every title shows whole, on whichever
  // side, and otherwise the size whose labels lose least, the larger on a
  // tie. Elsewhere the first size that labels every item.
  const cuts = (placed: readonly Placed[]) =>
    placed.some(({ label }) => !label || isCut(label.variant));
  let kept: Placed[] | undefined;
  for (const shrink of mode === "labels" && !unread
    ? capped([1, 0.88, 0.77])
    : [])
    if (roomFor(shrink))
      for (const wrapped of squeezes) {
        const placed = attempt(shrink, labels(wrapped, none), true);
        if (!placed) continue;
        if (!fullLabels || !cuts(placed)) return placed;
        if (!kept || cost(placed) < cost(kept)) kept = placed;
        break;
      }
  if (mode === "labels") return kept;
  // Too crowded for every label: smaller bubbles, and as few hidden labels as
  // the cell allows, always the least important.
  if (labelled) {
    const byId = new Map(group.map((item) => [item.id, item]));
    const hiddenIn = (placed: readonly Placed[]) =>
      placed.filter(({ id, label }) => !label && byId.get(id)?.label).length;
    // Items that need the user or have an agent working, and the three
    // highest priorities.
    const kept = new Set(
      [
        ...group.filter(({ attention }) => attention),
        ...[...group]
          .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
          .slice(0, 3),
      ]
        .filter((item) => item.label && !unreadable(item))
        .map(({ id }) => id),
    );
    const optional = (item: CellItem) => !kept.has(item.id);
    // "drop" keeps bubbles at 0.6 of their size or more; "shrink" goes below.
    // The last try starts from full size: where a kept label fits at no size,
    // its bubble keeps the largest, since shrinking it would not name it.
    const shrinks = capped(
      mode === "drop"
        ? unread
          ? [1, 0.88, 0.77, 0.6]
          : [0.77, 0.6]
        : [
            ...(final ? [1, 0.88, 0.77, 0.6] : []),
            ...Array.from({ length: 30 }, (_, step) => 0.53 * 0.88 ** step),
          ],
    );
    // The kept labels may go only in the last resort: once the ring labels
    // have given way and the bubbles are as small as they get.
    const strict = mode === "drop" || (pills.length > 0 && !final);
    // An item whose label has room nowhere in the cell, whatever size its
    // bubble, never shows it: kept, no strict try can keep it, and where
    // every label is such, the first packing found is the one kept.
    const hopeless = new Set(
      group
        .filter((item) => item.label && !labelRoom(item))
        .map(({ id }) => id),
    );
    const settled = group.every(({ id, label }) => !label || hopeless.has(id));
    const crowded = () => {
      let best: { placed: Placed[]; hidden: number; lost: boolean } | undefined;
      if (strict && [...kept].some((id) => hopeless.has(id))) return best;
      for (const shrink of shrinks) {
        // Placed most important first, each takes the best label left for
        // it, so the labels hidden are always the least important ones.
        const found =
          (kept.size < count
            ? (attempt(shrink, labels(KEEP_WRAPPED, optional)) ??
              attempt(shrink, labels(0, optional)))
            : undefined) ?? attempt(shrink, labels(KEEP_WRAPPED, all));
        if (!found) continue;
        const lost = found.some(({ id, label }) => kept.has(id) && !label);
        if (lost && strict) continue;
        const hidden = hiddenIn(found);
        if (!best || (lost !== best.lost ? !lost : hidden < best.hidden))
          best = { placed: found, hidden, lost };
        if (settled) break;
        // Down to half size, smaller bubbles are worth a label more.
        if (best.lost ? shrink < 0.35 : best.hidden === 0 || shrink < 0.5)
          break;
      }
      return best;
    };
    // A hidden label leaves no "+N": every bubble is drawn, so nothing is
    // missing from the cell.
    const best = crowded();
    if (best) return best.placed;
  }
  if (mode === "drop" || labelled) return undefined;
  for (let shrink = Math.min(0.77, largest); shrink >= 0.015; shrink *= 0.88) {
    const placed = attempt(shrink, () => NONE);
    if (placed) return placed;
  }
}

/**
 * Bubbles and badges alone, as small as they need to be, anywhere in their
 * cell clear of the ring label pills that stay (Today's, the focused band's
 * and every thicker band's), of each other and of what neighbouring cells
 * placed: the midline first, then out to its sides. Undefined when even that
 * leaves no room, as in a Today disc squeezed under its own pill.
 */
function packCellAroundPills(
  group: readonly CellItem[],
  edges: readonly number[],
  turn: number,
  unit: number,
  pills: readonly Rect[],
  neighbours: readonly Footprint[],
  focus: RadarBand,
): Packed | undefined {
  const { cell } = group[0];
  const screen = screenCell(cell, edges, turn);
  const { inner, outer } = screen;
  if (outer <= inner) return undefined;
  const spacing = (outer - inner) / group.length;
  const space = Math.min(
    spacing / 2,
    screen.whole ? Infinity : (inner + spacing / 2) * Math.sin(screen.span / 2),
  );
  const maxPriority = group.reduce(
    (max, { priority }) => Math.max(max, priority),
    1,
  );
  const even = space / (bubbleRadius(maxPriority) + 8);
  const { gap, circleFits } = cellGuards(cell, unit, pills, edges, turn, focus);
  // Spots across the cell, the midline first and then out to its sides.
  const steps = 48;
  const spots: Position[] = [];
  for (let column = 0; column <= steps; column++)
    for (let row = 0; row <= steps; row++)
      spots.push({ angle: column / steps, radius: row / steps });
  spots.sort(
    (a, b) =>
      Math.abs(a.angle - 0.5) - Math.abs(b.angle - 0.5) || a.radius - b.radius,
  );
  for (let shrink = 0; shrink < 40; shrink++) {
    const scale = even * 0.85 ** shrink;
    const found: Placed[] = [];
    for (const { id, priority, badge } of group) {
      const r = (bubbleRadius(priority) + 8) * scale;
      for (const position of spots) {
        const point = screen.point(position);
        const circle = { ...point, r };
        const circles = [circle];
        // The badge keeps its size on screen, however small the bubble.
        if (badge)
          circles.push(
            badgeCircle(point, bubbleRadius(priority) * scale, unit),
          );
        const footprint = { circles, rects: [] };
        if (
          circleFits(circle, true) &&
          circles.slice(1).every((other) => circleFits(other, false)) &&
          [...found.map((item) => item.footprint), ...neighbours].every(
            (other) => footprintsClear(footprint, other, gap),
          )
        ) {
          found.push({ id, position, scale, label: null, footprint });
          break;
        }
      }
      if (found.at(-1)?.id !== id) break;
    }
    if (found.length === group.length) return found;
  }
  return undefined;
}

function packCellAlongMidline(
  group: readonly CellItem[],
  edges: readonly number[],
  turn: number,
): Packed {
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
  /**
   * The band in focus, which `edges` widen: its labels hang under their
   * bubbles, up to two lines with a sub-line, and every other band's sit
   * beside them on one line. Today by default.
   */
  focus?: RadarBand;
  /**
   * The edges at Today's focus that bubbles take their size at: a band
   * narrowed by the focus shrinks its bubbles, and a widened one never grows
   * them. By default `edges`.
   */
  base?: readonly number[];
  /**
   * A phone's packing: bubbles keep their size, and a cell shows only the
   * labels that fit beside them, the most important first (see
   * `byLabelImportance`), rather than shrinking its bubbles to name them all.
   */
  keepBubbles?: boolean;
  /** Same frame only: unchanged sectors are obstacles, never repacked. */
  held?: {
    ids: ReadonlySet<string>;
    placements: ReadonlyMap<
      string,
      { position: Position; scale: number; label?: PackedLabel | null }
    >;
    footprints: ReadonlyMap<string, Footprint>;
    visibleBands: readonly RadarBand[];
  };
};

/**
 * Which ring label pills show, from the bands' thickness at twelve o'clock:
 * a band carries its pill when it is at least `RING_PILL_MIN_BAND` thick on
 * screen, so pills never touch.
 */
export function ringLabelBands(edges: readonly number[], fitScale: number) {
  return fitScale >= MIN_FIELD_SCALE
    ? RADAR_BANDS.filter((band) => ringLabel(band, edges, fitScale).fits)
    : [];
}

/**
 * Places each item in its cell at the overview's scale (`fitScale` CSS pixels
 * per scene unit). Bubbles take three rigid sizes by priority rank in their
 * band (`rankedTiers`), and labels keep their size on screen.
 */
export function layoutRadar(
  items: readonly CellItem[],
  fitScale = 1,
  {
    edges = boundaries,
    rotation = 0,
    focus = "today",
    base = edges,
    keepBubbles = false,
    held,
  }: RadarLayoutOptions = {},
) {
  const unit = 1 / fitScale;
  const turn = (rotation * Math.PI) / 180;
  let visibleBands: RadarBand[] = held
    ? [...held.visibleBands]
    : ringLabelBands(edges, fitScale);
  const pills = (bands: readonly RadarBand[]) =>
    bands.map((band) =>
      ringLabelRect(ringLabel(band, edges, fitScale), fitScale),
    );
  const thickness = (band: RadarBand) => {
    const { inner, outer } = bandBounds(band, edges);
    return outer - inner;
  };
  // A crowded cell never takes Today's pill, nor the focused band's, and so
  // nor any band at least as thick as the thinner of the two: the pills kept
  // are always the thickest, so a band never loses its pill while a thinner
  // one keeps its own.
  const protectedBands = visibleBands.filter(
    (band) => band === "today" || band === focus,
  );
  const threshold = protectedBands.length
    ? Math.min(...protectedBands.map(thickness)) - 1e-9
    : Infinity;
  const keeps = (band: RadarBand) =>
    visibleBands.includes(band) && thickness(band) >= threshold;
  /** How much a band's bubbles shrink against their size at 1×. */
  const shrinkOf = (band: RadarBand) =>
    radarBandScale(bandBounds(band, edges), bandBounds(band, base));
  const groups = new Map<string, CellItem[]>();
  // Bubble sizes rank by priority among the items drawn in each band.
  const tiers = bandRankedTiers(items);
  for (const item of [...items]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((item) => ({ ...item, tier: tiers.get(item.id) }))) {
    if (held?.ids.has(item.id)) continue;
    const key = `${item.cell.band}:${item.cell.sector}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }

  const placements = new Map<
    string,
    { position: Position; scale: number; label?: PackedLabel | null }
  >();
  // The focused band first, so the band with the full labels places them
  // first, then the others from Today outward, so a small band places its
  // bubbles before the labels of the bands around it may run across it. Each
  // cell keeps clear of what the cells before it placed.
  const neighbours: Footprint[] = [];
  const footprints = new Map<string, Footprint>();
  if (held)
    for (const id of held.ids) {
      const placement = held.placements.get(id)!;
      const footprint = held.footprints.get(id)!;
      placements.set(id, { ...placement });
      footprints.set(id, footprint);
      neighbours.push(footprint);
    }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      Number(b[0].cell.band === focus) - Number(a[0].cell.band === focus) ||
      RADAR_BANDS.indexOf(a[0].cell.band) -
        RADAR_BANDS.indexOf(b[0].cell.band) ||
      a[0].cell.sector - b[0].cell.sector,
  );
  /** Packs one cell clear of what the cells before it placed. */
  const packGroup = (group: readonly CellItem[], largest = 1): Packed => {
    const { band } = group[0].cell;
    const pack = (
      bands: readonly RadarBand[],
      mode: "labels" | "drop" | "shrink",
      final = false,
    ) =>
      packCell(group, unit, pills(bands), edges, turn, mode, neighbours, {
        focus,
        shrink: shrinkOf(band),
        largest,
        final,
        // A sparse outer cell has room to try the visible clearance from
        // the outset rather than losing its title after the initial pack.
        ...(items.length <= 6 &&
          band !== "today" &&
          focus === "today" && {
            rimMargin: RIM_LABEL_MARGIN,
          }),
      });
    // A band squeezed by another focus may have no room for its labels at
    // all: its bubbles and badges alone, still apart.
    const bare = (bands: readonly RadarBand[]) =>
      packCell(
        group.map((item) => ({ ...item, label: undefined, token: undefined })),
        unit,
        pills(bands),
        edges,
        turn,
        "shrink",
        neighbours,
        { focus, shrink: shrinkOf(band), largest, final: true },
      );
    // Every label and full-size bubble with the ring labels in place, else
    // without the ring labels in the way, and only then crowded.
    const kept = visibleBands.filter(keeps);
    // A phone keeps its bubbles' size: the least important labels go first,
    // down to none, before any bubble shrinks to make room for one.
    let named: Packed | undefined;
    if (keepBubbles) {
      // A label too short to read never shows, so it never blocks the rest.
      const order = group
        .filter((item) => item.label && !unreadable(item))
        .sort(byLabelImportance);
      const options = { focus, shrink: shrinkOf(band), largest };
      for (let count = order.length; !named && count >= 0; count--) {
        const shown = new Set(order.slice(0, count).map(({ id }) => id));
        const trial = group.map((item) =>
          shown.has(item.id) ? item : { ...item, label: undefined },
        );
        const fit = (bands: readonly RadarBand[]) =>
          packCell(
            trial,
            unit,
            pills(bands),
            edges,
            turn,
            "labels",
            neighbours,
            options,
          );
        named = fit(visibleBands) ?? fit(kept);
      }
    }
    let packed =
      named ??
      pack(visibleBands, "labels") ??
      (visibleBands.length
        ? undefined
        : (pack([], "drop") ?? pack([], "shrink")));
    if (!packed) {
      // A crowded cell may push a thin band's ring label out, never the other
      // way round, and never Today's, the focused band's or a thicker band's:
      // their pills stay reserved to the very last resort.
      let reserved: Packed | undefined =
        pack(kept, "labels") ??
        pack(visibleBands, "drop") ??
        pack(kept, "drop") ??
        pack(visibleBands, "shrink") ??
        pack(kept, "shrink", true) ??
        // The last resorts, for a cell with no room for its labels beside
        // the pills that are kept: its bubbles and badges alone, as small as
        // need be.
        bare(kept);
      /** The kept tags the cell packed clear of, which stay whatever it does. */
      let held: readonly RadarBand[] = reserved ? kept : [];
      // Still no room: keep as many of the kept tags as leave room, the
      // thickest, and give up only the thinnest in the way. A tag is never
      // drawn over a bubble or badge.
      const thickestFirst = [...kept].sort(
        (a, b) => thickness(b) - thickness(a),
      );
      for (let count = kept.length; !reserved && count > 0; count--) {
        const bands = thickestFirst.slice(0, count);
        reserved =
          (count < kept.length ? bare(bands) : undefined) ??
          packCellAroundPills(
            group,
            edges,
            turn,
            unit,
            pills(bands),
            neighbours,
            focus,
          );
        if (reserved) held = bands;
      }
      // A cell too crowded to draw beside any tag: only then is it packed
      // without them, and the tags in its way go like any other's.
      const fallback =
        reserved ??
        pack([], "shrink", true) ??
        bare([]) ??
        packCellAlongMidline(group, edges, turn);
      // A label is shared across sectors. Remove it everywhere if it
      // conflicts, and with it every thinner band's, so a thicker band never
      // goes without while a thinner one keeps its pill. The pills held are
      // the thickest, and the cell is packed clear of them.
      const clear = RADAR_CLEARANCE.pill * unit;
      const conflicts = visibleBands.filter((band) => {
        if (held.includes(band)) return false;
        const [pill] = pills([band]);
        return !fallback.every(
          ({ footprint }) =>
            footprint.circles.every(
              (circle) => circleRectGap(circle, pill) >= clear,
            ) && footprint.rects.every((rect) => rectGap(rect, pill) >= clear),
        );
      });
      if (conflicts.length) {
        const thickest = Math.max(...conflicts.map(thickness));
        visibleBands = visibleBands.filter(
          (band) => held.includes(band) || thickness(band) > thickest + 1e-9,
        );
      }
      packed = fallback;
    }
    for (const { footprint } of packed) neighbours.push(footprint);
    return packed;
  };
  /**
   * The share of its size a packed bubble takes: its radius against its
   * rank's size in its band (see `tierRadii`).
   */
  const screenRadius = RADAR_RADIUS / unit;
  const packedShare = (item: CellItem, { footprint }: Placed) =>
    footprint.circles[0].r /
    (tierRadii(item.cell.band, screenRadius)[
      item.tier ?? priorityTier(item.priority)
    ] *
      unit *
      shrinkOf(item.cell.band));
  // The cells of one band are packed one after another. In a band with full
  // labels (Today and the focused band) size means rank alone: where one
  // slice had to shrink its bubbles to keep its titles whole, or because it
  // is too crowded for them, every slice of the band is packed again at that
  // size, so same-rank bubbles match across the band however small the most
  // crowded slice has to go.
  const runs: CellItem[][][] = [];
  for (const group of ordered) {
    const run = runs.at(-1);
    if (run && run[0][0].cell.band === group[0].cell.band) run.push(group);
    else runs.push([group]);
  }
  /** The smallest share of their size a packed cell's bubbles take. */
  const cellShare = (group: readonly CellItem[], cell: Packed) => {
    const byId = new Map(group.map((item) => [item.id, item]));
    return Math.min(
      ...cell.map((placed) => packedShare(byId.get(placed.id)!, placed)),
    );
  };
  for (const run of runs) {
    /** What the cells before each one had placed, to pack it again from. */
    const before: { neighbours: number; visibleBands: RadarBand[] }[] = [];
    const packed = run.map((group) => {
      before.push({ neighbours: neighbours.length, visibleBands });
      return packGroup(group);
    });
    if (hasFullLabels(run[0][0].cell.band, focus)) {
      // Each pass packs again, at the band's smallest share, the cells from
      // the first one drawn at another size; the cells before it keep their
      // packing. The size only falls, so the passes settle.
      let size = 1;
      for (let pass = 0; pass <= BAND_SIZE_PASSES; pass++) {
        const shares = packed.map((cell, index) => cellShare(run[index], cell));
        size = Math.min(size, ...shares);
        const from = shares.findIndex((share) => Math.abs(share - size) > 1e-6);
        if (from === -1 || pass === BAND_SIZE_PASSES) break;
        neighbours.length = before[from].neighbours;
        visibleBands = before[from].visibleBands;
        for (let index = from; index < run.length; index++) {
          before[index] = { neighbours: neighbours.length, visibleBands };
          packed[index] = packGroup(run[index], size);
        }
      }
      // A cell that still drew a bubble larger than the band's size (one of
      // the last resorts that pack bubbles bare, around the tags or along
      // the midline, which take no size cap) has it shrunk in place to that
      // size, its badge moving in with its edge: a smaller circle about the
      // same centre keeps every clearance the larger one kept.
      for (const [index, cell] of packed.entries()) {
        const byId = new Map(run[index].map((item) => [item.id, item]));
        packed[index] = cell.map((placed) => {
          const item = byId.get(placed.id)!;
          const share = packedShare(item, placed);
          if (share <= size + 1e-6) return placed;
          const ratio = size / share;
          const [circle] = placed.footprint.circles;
          const r = circle.r * ratio;
          return {
            ...placed,
            scale: placed.scale * ratio,
            footprint: {
              ...placed.footprint,
              circles: [
                { ...circle, r },
                ...(item.badge ? [badgeCircle(circle, r, unit)] : []),
              ],
            },
          };
        });
      }
    }
    for (const [index, cell] of packed.entries()) {
      const labelled = run[index].some(({ label }) => label);
      for (const { id, position, scale, label, footprint } of cell) {
        footprints.set(id, footprint);
        placements.set(id, {
          position,
          scale,
          ...(labelled && { label }),
        });
      }
    }
  }

  // Labels cut or hidden while their cell was packed take the best variant
  // that now fits: where their bubble sits, or else, for a bubble placed
  // automatically, at the nearest spot in its cell with room for it. A label
  // is cut, or goes, only where it would really run into something. The
  // focused band first, then each cell's most important items.
  const shownPills = pills(visibleBands);
  const insideRim = (rect: Rect) => insideRadarRim(rect, unit);
  // Cells are packed with the plain edge margin at the rim, so bubble sizes
  // never step down for the rim's inset. A label that then comes within the
  // rim's drawn clearance goes here, its dot keeping its size, and the pass
  // below gives it the best side, cut or spot that keeps clear of the rim.
  for (const [id, print] of footprints) {
    if (print.rects.every(insideRim)) continue;
    const placement = placements.get(id);
    if (placement) placement.label = null;
    footprints.set(id, { ...print, rects: [] });
  }
  const boxes = new Map(
    [...footprints].map(([id, print]) => [id, footprintBox(print)]),
  );
  /**
   * Whether a footprint for `id` keeps clear of every other one, its bubble
   * by its band's clearance (see `bandClearance`).
   */
  const clearOfAll = (id: string, print: Footprint, gap: Clearance) => {
    const reach = Math.max(gap.circle, gap.labelCircle, gap.label);
    const own = footprintBox(print);
    for (const [other, theirs] of footprints)
      if (
        other !== id &&
        rectGap(own, boxes.get(other)!) < reach &&
        !footprintsClear(print, theirs, gap)
      )
        return false;
    return true;
  };
  const cells = new Map<
    string,
    { guards: ReturnType<typeof cellGuards>; spots: Position[] }
  >();
  const cellOf = (cell: Cell) => {
    const key = `${cell.band}:${cell.sector}`;
    let found = cells.get(key);
    if (!found) {
      const guards = cellGuards(cell, unit, shownPills, edges, turn, focus);
      const { inner, outer, span } = guards.screen;
      const spots: Position[] = [];
      // On a small radar a single outer title may have only a pixel or
      // two of clearance along the curve. Search that arc more closely
      // without increasing the cost of crowded layouts.
      const fine =
        items.length <= 6 && cell.band !== "today" && cellSizes.get(key) === 1;
      const rows = 16;
      for (let row = 0; row < rows; row++) {
        const radius = (row + 0.5) / rows;
        const distance = inner + radius * (outer - inner);
        const columns = Math.max(
          1,
          Math.min(
            fine ? 480 : 90,
            Math.ceil((distance * span) / ((fine ? 1 : 6) * unit)),
          ),
        );
        for (let column = 0; column < columns; column++)
          spots.push({ angle: (column + 0.5) / columns, radius });
      }
      found = { guards, spots };
      cells.set(key, found);
    }
    return found;
  };
  const cellKey = (cell: Cell) => `${cell.band}:${cell.sector}`;
  const cellSizes = new Map<string, number>();
  for (const { cell } of items)
    cellSizes.set(cellKey(cell), (cellSizes.get(cellKey(cell)) ?? 0) + 1);
  const upgradeOrder = [...items]
    .filter((item) => item.label && !held?.ids.has(item.id))
    .sort(
      (a, b) =>
        Number(b.cell.band === focus) - Number(a.cell.band === focus) ||
        RADAR_BANDS.indexOf(a.cell.band) - RADAR_BANDS.indexOf(b.cell.band) ||
        byLabelImportance(a, b),
    );
  for (const item of upgradeOrder) {
    const placement = placements.get(item.id);
    const footprint = footprints.get(item.id);
    const own = footprint?.circles[0];
    if (!placement || !footprint || !own) continue;
    // Full labels upgrade only to a cheaper label: never from under the
    // bubble to above it for a longer line (see `LABEL_RANK`).
    const fullLabels = hasFullLabels(item.cell.band, focus);
    const current = labelCost(
      placement.label?.variant ?? null,
      placement.label?.side,
      fullLabels,
    );
    if (current === 0) continue;
    const cheaper = (variant: LabelVariant, sides: readonly LabelSide[]) =>
      sides.filter((side) => labelCost(variant, side, fullLabels) < current);
    const { guards, spots } = cellOf(item.cell);
    const { rectFits, circleFits, screen } = guards;
    const itemGap = bandClearance(item.cell.band, focus, unit);
    type Fit = { side: LabelSide; print: Footprint; position?: Position };
    /** The footprint with the label variant at a point, on a side that fits. */
    const at = (
      point: Point,
      size: LabelSize,
      sides: readonly LabelSide[],
      circles: Circle[],
    ) => {
      for (const side of sides) {
        const rect = labelBox(point, own.r, size, side, unit);
        if (!rectFits(rect)) continue;
        const print = { circles, rects: [rect] };
        if (clearOfAll(item.id, print, itemGap)) return { side, print };
      }
    };
    // In place, a label keeps its side; one hidden may take either.
    const inPlace = (variant: LabelVariant, size: LabelSize) =>
      at(
        own,
        size,
        cheaper(
          variant,
          placement.label && item.cell.band !== focus
            ? [placement.label.side]
            : labelSides(own, item.cell.band, focus),
        ),
        footprint.circles,
      );
    // Elsewhere in a cell of a few items, nearest first, the bubble at its
    // size; a crowded cell has no open space to find.
    const count = cellSizes.get(cellKey(item.cell)) ?? 0;
    // A lone auto-placed outer bubble can move to fit its whole title
    // without trading places. Never move a manually positioned item.
    const movableSeed =
      item.seeded && count === 1 && items.length <= 6 && !fullLabels;
    const sorted =
      (item.position && !movableSeed) || count > 6
        ? []
        : spots
            .map((position) => ({ position, point: screen.point(position) }))
            .sort(
              (a, b) =>
                (a.point.x - own.x) ** 2 +
                (a.point.y - own.y) ** 2 -
                ((b.point.x - own.x) ** 2 + (b.point.y - own.y) ** 2),
            );
    const moved = (variant: LabelVariant, size: LabelSize) => {
      for (const { position, point } of sorted) {
        const circle = { ...point, r: own.r };
        if (!circleFits(circle, true)) continue;
        const circles = [circle];
        if (footprint.circles.length > 1) {
          const badge = badgeCircle(point, own.r, unit);
          if (!circleFits(badge, false)) continue;
          circles.push(badge);
        }
        if (!clearOfAll(item.id, { circles, rects: [] }, itemGap)) continue;
        const fit = at(
          point,
          size,
          cheaper(variant, labelSides(point, item.cell.band, focus)),
          circles,
        );
        if (fit) return { ...fit, position };
      }
    };
    const small = count <= 6;
    // The bubble keeps its size, and so its token inside or on the sub-line.
    const { label, sub } = labelAt(item, own.r, unit);
    for (const variant of [
      "full",
      "narrow",
      "short",
      "tight",
      "mini",
    ] as const) {
      if (LABEL_RANK[variant] >= current) break;
      if (variant === "narrow" && !small) continue;
      const size = label?.[variant];
      if (!size) continue;
      const fit: Fit | undefined =
        inPlace(variant, size) ?? moved(variant, size);
      if (!fit) continue;
      placement.label = { variant, side: fit.side, ...(sub && { sub }) };
      if (fit.position) placement.position = fit.position;
      footprints.set(item.id, fit.print);
      boxes.set(item.id, footprintBox(fit.print));
      break;
    }
  }

  // An outer ring's cell that still has a bare dot, such as two dots in a
  // narrow slice whose labels each block the other's, is placed once more,
  // still inside the circle and its slice: first clear of everything else placed, then with either ring cell
  // beside it, then both, placed again around it. A new placing is kept only
  // where its labels lose less and no bubble in it is drawn smaller, so a dot
  // is named wherever the room around it allows.
  {
    const costOf = (label: PackedLabel | null | undefined) =>
      labelCost(label?.variant ?? null, label?.side, false);
    const cellsAt = new Map(
      ordered.map((group) => [cellKey(group[0].cell), group]),
    );
    /**
     * The best placing of a small outer cell's bubbles at their sizes, clear
     * of `placed`: every spot, side and label variant for each, the cheapest
     * labels in all.
     */
    const search = (
      cell: readonly CellItem[],
      placed: readonly Footprint[],
    ): Placed[] | undefined => {
      if (cell.length > 3) return undefined;
      const { band } = cell[0].cell;
      const { guards } = cellOf(cell[0].cell);
      const { inner, outer, span } = guards.screen;
      const gap = bandClearance(band, focus, unit);
      /**
       * Spots a bubble of radius `r` fits at radially: at the band's inner
       * and outer edges and midway, every few pixels along each.
       */
      const spotsFor = (r: number) => {
        const near = inner + EDGE_MARGIN * unit + r;
        const far = outer - EDGE_MARGIN * unit - r;
        if (far < near) return [];
        const spots: Position[] = [];
        for (const distance of new Set([near, (near + far) / 2, far])) {
          const columns = Math.max(
            1,
            Math.min(120, Math.ceil((distance * span) / (3 * unit))),
          );
          for (let column = 0; column < columns; column++)
            spots.push({
              angle: (column + 0.5) / columns,
              radius: (distance - inner) / (outer - inner),
            });
        }
        return spots;
      };
      const clear = (print: Footprint) =>
        placed.every((other) => footprintsClear(print, other, gap));
      type Option = Placed & { cost: number };
      const options = cell.map((item) => {
        const r = footprints.get(item.id)!.circles[0].r;
        const scale = placements.get(item.id)!.scale;
        const { label, sub } = labelAt(item, r, unit);
        const list: Option[] = [];
        for (const position of spotsFor(r)) {
          const point = guards.screen.point(position);
          const circles = [{ ...point, r }];
          if (!guards.circleFits(circles[0], true)) continue;
          if (item.badge) {
            const badge = badgeCircle(point, r, unit);
            if (!guards.circleFits(badge, false)) continue;
            circles.push(badge);
          }
          const bare = { circles, rects: [] };
          if (!clear(bare)) continue;
          const base = { id: item.id, position, scale };
          list.push({
            ...base,
            label: null,
            footprint: bare,
            cost: LABEL_NONE,
          });
          const tried: LabelSize[] = [];
          for (const variant of ["full", "short", "tight", "mini"] as const) {
            const size = label?.[variant];
            if (
              !size ||
              tried.some(
                ({ width, height }) =>
                  width === size.width && height === size.height,
              )
            )
              continue;
            tried.push(size);
            for (const side of labelSides(point, band, focus)) {
              const rect = labelBox(point, r, size, side, unit);
              if (!guards.rectFits(rect)) continue;
              const footprint = { circles, rects: [rect] };
              if (!clear(footprint)) continue;
              list.push({
                ...base,
                label: { variant, side, ...(sub && { sub }) },
                footprint,
                cost: LABEL_RANK[variant],
              });
            }
          }
        }
        return list.sort((a, b) => a.cost - b.cost);
      });
      if (options.some((list) => !list.length)) return undefined;
      const least = options.map((list) => list[0].cost);
      let best: { cost: number; placed: Option[] } | undefined;
      const chosen: Option[] = [];
      const walk = (index: number, cost: number) => {
        if (best && best.cost === least.reduce((sum, c) => sum + c, 0)) return;
        if (index === options.length) {
          if (!best || cost < best.cost) best = { cost, placed: [...chosen] };
          return;
        }
        const rest = least.slice(index + 1).reduce((sum, c) => sum + c, 0);
        for (const option of options[index]) {
          if (best && cost + option.cost + rest >= best.cost) break;
          if (
            !chosen.every((other) =>
              footprintsClear(option.footprint, other.footprint, gap),
            )
          )
            continue;
          chosen.push(option);
          walk(index + 1, cost + option.cost);
          chosen.pop();
        }
      };
      walk(0, 0);
      return best?.placed.map(({ id, position, scale, label, footprint }) => ({
        id,
        position,
        scale,
        label,
        footprint,
      }));
    };
    for (const group of ordered) {
      const { band, sector, sectors } = group[0].cell;
      if (
        RADAR_BANDS.indexOf(band) <= RADAR_BANDS.indexOf(focus) ||
        !group.some((item) => item.label && !placements.get(item.id)?.label)
      )
        continue;
      const beside = [
        ...new Set(
          [sector - 1, sector + 1].flatMap((other) => {
            const cell = cellsAt.get(`${band}:${(other + sectors) % sectors}`);
            return cell && cell !== group ? [cell] : [];
          }),
        ),
      ];
      const tries = [
        [group],
        ...beside.map((other) => [group, other]),
        ...(beside.length > 1 ? [[group, ...beside]] : []),
      ];
      let best: { gain: number; found: Placed[] } | undefined;
      for (const cells of tries) {
        const ids = cells.flat().map(({ id }) => id);
        const moving = new Set(ids);
        const placed = [...footprints]
          .filter(([id]) => !moving.has(id))
          .map(([, print]) => print);
        const found: Placed[] = [];
        for (const cell of cells) {
          const gap = bandClearance(band, focus, unit);
          // A cell beside keeps its placing where it still fits.
          const kept: Placed[] = cell.map(({ id }) => ({
            id,
            ...placements.get(id)!,
            label: placements.get(id)!.label ?? null,
            footprint: footprints.get(id)!,
          }));
          const again =
            (cell !== group &&
            kept.every(({ footprint }) =>
              placed.every((other) => footprintsClear(footprint, other, gap)),
            )
              ? kept
              : undefined) ??
            search(cell, placed) ??
            packCell(cell, unit, shownPills, edges, turn, "labels", placed, {
              focus,
              shrink: shrinkOf(band),
              rimMargin: RIM_LABEL_MARGIN,
            });
          if (!again) break;
          for (const entry of again) placed.push(entry.footprint);
          found.push(...again);
        }
        if (found.length !== ids.length) continue;
        const smaller = found.some(
          ({ id, footprint }) =>
            footprint.circles[0].r < footprints.get(id)!.circles[0].r - 1e-9,
        );
        const before = ids.reduce(
          (sum, id) => sum + costOf(placements.get(id)?.label),
          0,
        );
        const after = found.reduce((sum, { label }) => sum + costOf(label), 0);
        if (!smaller && before - after > (best?.gain ?? 0))
          best = { gain: before - after, found };
      }
      for (const { id, position, scale, label, footprint } of best?.found ??
        []) {
        footprints.set(id, footprint);
        placements.set(id, { position, scale, label });
      }
    }
  }
  // A slice's "+N" counts only its items with no dot drawn. A dot whose
  // label has no room keeps its dot, named by its accessible name and
  // tooltip, and never counts: a "+N" beside a visible dot would read as N
  // more hidden items. The chip goes where it fits in the slice's outer
  // rings, nearest the rim at the slice's middle, clear of every bubble,
  // label and ring label pill, and always inside the outer circle.
  const more = new Map<number, RadarSliceMore>();
  const chipGap = clearanceIn(unit);
  const noGap: Clearance = { circle: 0, label: 0, labelCircle: 0, pill: 0 };
  for (const group of ordered) {
    const { cell } = group[0];
    const bare = group.filter((item) => !placements.has(item.id));
    if (!bare.length) continue;
    const entry = more.get(cell.sector) ?? {
      sector: cell.sector,
      ids: [],
      cell,
    };
    entry.ids.push(...bare.map(({ id }) => id));
    more.set(cell.sector, entry);
  }
  for (const entry of more.values()) {
    const text = `+${entry.ids.length}`;
    const size = {
      width: Math.ceil(labelWidth(text, RADAR_LABEL_FONT)) + 4,
      height: 13,
    };
    // The outermost ring of the slice that holds a bare dot, from the rim in,
    // then the slice's other rings, from the rim in, for a slice too crowded
    // out there.
    const outer = ordered
      .map((group) => group[0].cell)
      .filter(
        (cell) =>
          cell.sector === entry.sector && !hasFullLabels(cell.band, focus),
      )
      .sort(
        (a, b) => RADAR_BANDS.indexOf(b.band) - RADAR_BANDS.indexOf(a.band),
      );
    const cells = [
      ...outer,
      ...[...RADAR_BANDS]
        .reverse()
        .filter((band) => !outer.some((cell) => cell.band === band))
        .map((band) => ({ ...entry.cell, band })),
    ];
    // Every spot of those rings, nearest the rim at the slice's middle first.
    const candidates = cells.flatMap((cell) => {
      const { guards, spots } = cellOf(cell);
      const rim = guards.screen.point({ angle: 0.5, radius: 1 });
      return spots
        .map((position) => {
          const point = guards.screen.point(position);
          const rect = {
            left: point.x - (size.width / 2) * unit,
            right: point.x + (size.width / 2) * unit,
            top: point.y - (size.height / 2) * unit,
            bottom: point.y + (size.height / 2) * unit,
          };
          return {
            cell,
            position,
            rect,
            fits: guards.rectFits(rect),
            distance: (point.x - rim.x) ** 2 + (point.y - rim.y) ** 2,
          };
        })
        .filter(({ rect }) => insideRim(rect))
        .sort((a, b) => a.distance - b.distance);
    });
    const clashes = (rect: Rect, gap: Clearance) => {
      const print = { circles: [], rects: [rect] };
      let count = 0;
      for (const other of footprints.values())
        if (!footprintsClear(print, other, gap)) count++;
      return count;
    };
    // First a spot with the full clearance, in the outer rings and then the
    // rest, then one that only just clears everything. Failing both, the
    // count is still drawn (a dot left with neither a name nor a count is
    // lost from the radar): inside the circle where any spot is, over as few
    // bubbles and labels as it can.
    const chosen =
      candidates.find(
        ({ fits, rect }) => fits && clashes(rect, chipGap) === 0,
      ) ??
      candidates.find(({ fits, rect }) => fits && clashes(rect, noGap) === 0) ??
      candidates.reduce<
        ((typeof candidates)[number] & { cost: number }) | undefined
      >((best, candidate) => {
        const cost =
          (candidate.fits ? 0 : 1000) + clashes(candidate.rect, noGap);
        return best && best.cost <= cost ? best : { ...candidate, cost };
      }, undefined);
    if (chosen) {
      const { cell, position, rect } = chosen;
      Object.assign(entry, { cell, position, rect, size });
    } else {
      // No spot inside the circle in any ring: the middle of the slice's
      // Today disc, which always is.
      const cell = { ...entry.cell, band: RADAR_BANDS[0] };
      const point = cellOf(cell).guards.screen.point({
        angle: 0.5,
        radius: 0.5,
      });
      Object.assign(entry, {
        cell,
        position: { angle: 0.5, radius: 0.5 },
        rect: {
          left: point.x - (size.width / 2) * unit,
          right: point.x + (size.width / 2) * unit,
          top: point.y - (size.height / 2) * unit,
          bottom: point.y + (size.height / 2) * unit,
        },
        size,
      });
    }
  }
  return {
    placements,
    visibleBands,
    footprints,
    more,
    pills: shownPills,
  };
}

/**
 * A slice's "+N": its items with no dot drawn. A dot drawn without a label
 * never counts.
 * `position` in `cell`, `rect` (scene units, screen orientation at the resting
 * rotation) and `size` (CSS pixels) say where its chip is drawn; every entry
 * has a `position` and `size`, so each bare dot is counted on screen.
 */
export type RadarSliceMore = {
  sector: number;
  ids: string[];
  cell: Cell;
  position?: Position;
  rect?: Rect;
  size?: LabelSize;
};

export type RadarLayout = ReturnType<typeof layoutRadar>;

/**
 * The side a bigger label for a packed item, such as the selected one's, takes
 * where the packer put it (see `labelSides`), or null when it fits on none. It must stay inside its band, slice and circle, and clear of every other bubble, badge,
 * label and ring label pill. The arguments are the ones the layout was packed
 * with.
 */
export function labelSideInLayout(
  layout: RadarLayout,
  id: string,
  cell: Cell,
  size: LabelSize,
  fitScale = 1,
  {
    edges = boundaries,
    rotation = 0,
    focus = "today",
  }: RadarLayoutOptions = {},
  /** The sides it may take, by default every side the packer tries. */
  allowed?: readonly LabelSide[],
) {
  const own = layout.footprints.get(id)?.circles[0];
  if (!own) return null;
  const unit = 1 / fitScale;
  const turn = (rotation * Math.PI) / 180;
  const { gap, rectFits } = cellGuards(
    cell,
    unit,
    layout.pills,
    edges,
    turn,
    focus,
  );
  // Outward first, then inward, as the packer tries them.
  for (const side of labelSides(own, cell.band, focus)) {
    if (allowed && !allowed.includes(side)) continue;
    const rect = labelBox(own, own.r, size, side, unit);
    if (!rectFits(rect)) continue;
    const print = { circles: [], rects: [rect] };
    let clear = true;
    for (const [other, footprint] of layout.footprints)
      if (other !== id && !footprintsClear(print, footprint, gap)) {
        clear = false;
        break;
      }
    if (clear) return side;
  }
  return null;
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
