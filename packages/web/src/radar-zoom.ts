import { zoomIdentity, type ZoomTransform } from "d3-zoom";
import {
  bubbleRadius,
  cellBounds,
  cellPoint,
  cellPosition,
  CENTER,
  polar,
  targetCell,
  type Cell,
  type Point,
  type Position,
} from "./radar-geometry";

export const RADAR_MAX_SCALE = 16;
/** From this magnification every label shows its full title. */
export const RADAR_TITLE_SCALE = 2;
/** The most a bubble grows past its 1× size for its priority. */
export const RADAR_BUBBLE_GROWTH = 1.4;
/** Cells that already span the globe still magnify when zoomed to. */
const MIN_CELL_SCALE = 2;
/** A cell is the zoomed one a little before it fills the view. */
const CELL_LEVEL = 0.75;

type Viewport = {
  scale: number;
  x: number;
  y: number;
  width: number;
  height: number;
};
/** How far a drawing reaches from its centre, in CSS pixels. */
export type Extent = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};
export type Box = { x: number; y: number; width: number; height: number };

export const cellKey = ({ band, sector }: Cell) => `${band}:${sector}`;

/** Turns a point about the globe's centre, by degrees clockwise on screen. */
export function rotatePoint(point: Point, degrees: number): Point {
  const angle = (degrees * Math.PI) / 180;
  const dx = point.x - CENTER.x;
  const dy = point.y - CENTER.y;
  return {
    x: CENTER.x + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: CENTER.y + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}

/** The bubble radius limit in scene units at a magnification. */
export const bubbleLimit = (priority: number, k: number) =>
  (bubbleRadius(priority) * RADAR_BUBBLE_GROWTH) / k;

/**
 * The magnification and translation that fit a cell in the view. A cell that
 * spans the globe is magnified around `near`, or the middle of its band.
 */
export function fitCell(
  cell: Cell,
  rotation: number,
  viewport: Viewport,
  near?: Point,
) {
  const { inner, outer, start, span } = cellBounds(cell);
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  const steps = 24;
  for (let step = 0; step <= steps; step++)
    for (const radius of [inner, outer]) {
      const point = rotatePoint(
        polar(start + (span * step) / steps, radius),
        rotation,
      );
      left = Math.min(left, point.x);
      right = Math.max(right, point.x);
      top = Math.min(top, point.y);
      bottom = Math.max(bottom, point.y);
    }
  // Leave a margin, and room for the caption above.
  const caption = Math.min(40 / viewport.scale, viewport.height / 8);
  const fitted = Math.min(
    (viewport.width * 0.92) / Math.max(1, right - left),
    ((viewport.height - caption) * 0.92) / Math.max(1, bottom - top),
  );
  const k = Math.min(RADAR_MAX_SCALE, Math.max(MIN_CELL_SCALE, fitted));
  const centre =
    fitted >= MIN_CELL_SCALE
      ? { x: (left + right) / 2, y: (top + bottom) / 2 }
      : (near ??
        rotatePoint(cellPoint(cell, { angle: 0.5, radius: 0.5 }), rotation));
  const transform = zoomIdentity
    .translate(
      viewport.x + viewport.width / 2 - centre.x * k,
      viewport.y + (viewport.height + caption) / 2 - centre.y * k,
    )
    .scale(k);
  return { k, transform };
}

/**
 * The magnification and translation that fit the Today disc, of `radius`
 * scene units about the globe's centre, in the view: what "zoom into today"
 * and the toolbar's Today button show.
 */
export function fitToday(radius: number, viewport: Viewport) {
  const fitted =
    (Math.min(viewport.width, viewport.height) * 0.92) /
    Math.max(1, 2 * radius);
  const k = Math.min(RADAR_MAX_SCALE, Math.max(1.25, fitted));
  return zoomIdentity
    .translate(
      viewport.x + viewport.width / 2 - CENTER.x * k,
      viewport.y + viewport.height / 2 - CENTER.y * k,
    )
    .scale(k);
}

/** The magnification from which a cell counts as the zoomed one. */
export const cellLevelScale = (fit: number) =>
  Math.max(MIN_CELL_SCALE, fit * CELL_LEVEL);

/**
 * The cell the view is about: `preferred` while it is in view, or the one under
 * the anchor on screen, or under the middle of the view. With neither on the
 * globe, the one that fills most of the view.
 */
export function visibleCell(
  zoom: ZoomTransform,
  rotation: number,
  viewport: Viewport,
  sectors: number,
  edges: number[],
  anchor?: Point | null,
  preferred?: string,
  weights?: readonly number[],
): Cell | null {
  const cellAt = (x: number, y: number) => {
    const [worldX, worldY] = zoom.invert([x, y]);
    return targetCell(
      rotatePoint({ x: worldX, y: worldY }, -rotation),
      sectors,
      edges,
      weights,
    );
  };
  const steps = 12;
  const found = new Map<string, { cell: Cell; count: number }>();
  for (let row = 0; row < steps; row++)
    for (let column = 0; column < steps; column++) {
      const cell = cellAt(
        viewport.x + (viewport.width * (column + 0.5)) / steps,
        viewport.y + (viewport.height * (row + 0.5)) / steps,
      );
      if (!cell) continue;
      const entry = found.get(cellKey(cell));
      if (entry) entry.count++;
      else found.set(cellKey(cell), { cell, count: 1 });
    }
  const kept = preferred === undefined ? undefined : found.get(preferred);
  if (kept) return kept.cell;
  // A resize can leave the anchor outside the view.
  const inView =
    anchor &&
    anchor.x >= viewport.x &&
    anchor.x <= viewport.x + viewport.width &&
    anchor.y >= viewport.y &&
    anchor.y <= viewport.y + viewport.height;
  const aimed =
    (inView ? cellAt(anchor.x, anchor.y) : null) ??
    cellAt(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2);
  if (aimed) return aimed;
  let best: { cell: Cell; count: number } | undefined;
  for (const entry of found.values())
    if (!best || entry.count > best.count) best = entry;
  return best?.cell ?? null;
}

const GAP_X = 18;
const GAP_Y = 14;
/** Bubble growth and label width to try, roomiest first. */
const SIZES = [
  [RADAR_BUBBLE_GROWTH, 148],
  [1.1, 132],
  [0.85, 112],
] as const;
const SPREADS = [1, 1.25, 1.6, 2, 2.6, 3.4, 4.4, 6, 8, 11];

type CellEntry = { id: string; priority: number; position: Position };
export type CellLayout = {
  /** The magnification from which the items and their details do not overlap. */
  scale: number;
  width: number;
  items: Map<string, { position: Position; radius: number; extent: Extent }>;
};

/**
 * Spreads a cell's items out so that they and their details do not overlap
 * from a magnification on. Zooming further only adds space between them, so
 * items never move against the cell while zooming deeper.
 */
export function layoutCell(
  entries: readonly CellEntry[],
  cell: Cell,
  rotation: number,
  viewScale: number,
  from: number,
  extentFor: (id: string, radius: number, width: number) => Extent,
): CellLayout | null {
  const { inner, outer, start, span } = cellBounds(cell);
  const whole = cell.sectors === 1;
  const ordered = [...entries].sort(
    (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  );
  // Candidate slots as scene points with the clearance to the cell's edges.
  const area = ((outer ** 2 - inner ** 2) * span) / 2;
  const step = Math.sqrt(area / 900);
  const rows = Math.max(1, Math.ceil((outer - inner) / step));
  const slots: { point: Point; screen: Point; space: number }[] = [];
  const slot = (angle: number, distance: number) => {
    const point = polar(start + span * angle, distance);
    const side = whole
      ? Infinity
      : distance *
        Math.min(
          Math.sin(Math.min(Math.PI / 2, span * angle)),
          Math.sin(Math.min(Math.PI / 2, span * (1 - angle))),
        );
    return {
      point,
      screen: rotatePoint(point, rotation),
      space: Math.min(
        inner > 0 ? distance - inner : Infinity,
        outer - distance,
        side,
      ),
    };
  };
  for (let row = 0; row < rows; row++) {
    const distance = inner + ((row + 0.5) / rows) * (outer - inner);
    const columns = Math.max(1, Math.ceil((distance * span) / step));
    for (let column = 0; column < columns; column++)
      slots.push(slot((column + 0.5) / columns, distance));
  }
  const choices = ordered.map((entry) => {
    const { angle, radius } = entry.position;
    const preferred = slot(angle, inner + radius * (outer - inner));
    const far = (other: Point) =>
      (other.x - preferred.screen.x) ** 2 + (other.y - preferred.screen.y) ** 2;
    return {
      entry,
      slots: [
        preferred,
        ...[...slots].sort((a, b) => far(a.screen) - far(b.screen)),
      ],
    };
  });

  for (const spread of SPREADS) {
    const scale = from * spread;
    if (scale > RADAR_MAX_SCALE && spread > 1) break;
    const pixels = scale * viewScale;
    for (const [growth, width] of SIZES) {
      const placed: { screen: Point; extent: Extent }[] = [];
      const items: CellLayout["items"] = new Map();
      for (const { entry, slots } of choices) {
        const radius = bubbleRadius(entry.priority) * viewScale * growth;
        const extent = extentFor(entry.id, radius, width);
        const free = slots.find(
          ({ screen, space }) =>
            space * pixels >= radius + 4 &&
            placed.every((other) => {
              const dx = (screen.x - other.screen.x) * pixels;
              const dy = (screen.y - other.screen.y) * pixels;
              return (
                dx >= other.extent.right + extent.left + GAP_X ||
                -dx >= extent.right + other.extent.left + GAP_X ||
                dy >= other.extent.bottom + extent.top + GAP_Y ||
                -dy >= extent.bottom + other.extent.top + GAP_Y
              );
            }),
        );
        if (!free) break;
        placed.push({ screen: free.screen, extent });
        items.set(entry.id, {
          position: cellPosition(cell, free.point),
          radius,
          extent,
        });
      }
      if (items.size === ordered.length) return { scale, width, items };
    }
  }
  return null;
}

export type LabelRequest = {
  id: string;
  /** The bubble's centre on screen, in CSS pixels. */
  point: Point;
  extent: Extent;
  width: number;
  height: number;
  /** The title fits inside the bubble's outline. */
  inside?: boolean;
  /** Keep the label under the bubble, where room was made for it. */
  fixed?: boolean;
  /** Leave the label out when it has no free place. */
  optional?: boolean;
  priority: number;
};

/** Finds a place by each bubble for its label, so that labels do not overlap. */
export function placeLabels(requests: readonly LabelRequest[]) {
  const taken: (Box & { id: string })[] = requests.map(
    ({ id, point, extent }) => ({
      id,
      x: point.x - extent.left,
      y: point.y - extent.top,
      width: extent.left + extent.right,
      height: extent.top + extent.bottom,
    }),
  );
  const result = new Map<string, Point>();
  const ordered = [...requests].sort(
    (a, b) =>
      Number(Boolean(b.fixed)) - Number(Boolean(a.fixed)) ||
      Number(Boolean(b.inside)) - Number(Boolean(a.inside)) ||
      Number(Boolean(a.optional)) - Number(Boolean(b.optional)) ||
      b.priority - a.priority ||
      a.id.localeCompare(b.id),
  );
  for (const request of ordered) {
    const { id, point, extent, width, height, inside, fixed } = request;
    if (inside) {
      result.set(id, { x: -width / 2, y: -height / 2 });
      continue;
    }
    const gap = 3;
    const below = { x: -width / 2, y: extent.bottom + gap };
    const above = { x: -width / 2, y: -extent.top - gap - height };
    const right = { x: extent.right + gap, y: -height / 2 };
    const left = { x: -extent.left - gap - width, y: -height / 2 };
    const options = fixed
      ? [below]
      : [
          below,
          above,
          right,
          left,
          { x: right.x, y: below.y },
          { x: left.x, y: below.y },
          { x: right.x, y: above.y },
          { x: left.x, y: above.y },
        ];
    let best = below;
    let least = Infinity;
    for (const option of options) {
      const box = {
        x: point.x + option.x,
        y: point.y + option.y,
        width,
        height,
      };
      let overlap = 0;
      for (const other of taken) {
        if (other.id === id) continue;
        const across =
          Math.min(box.x + width, other.x + other.width) -
          Math.max(box.x, other.x);
        const down =
          Math.min(box.y + height, other.y + other.height) -
          Math.max(box.y, other.y);
        if (across > 0 && down > 0) overlap += across * down;
      }
      if (overlap < least) {
        least = overlap;
        best = option;
      }
      if (!overlap) break;
    }
    if (request.optional && least > 0) continue;
    result.set(id, best);
    taken.push({
      id: `${id}:label`,
      x: point.x + best.x,
      y: point.y + best.y,
      width,
      height,
    });
  }
  return result;
}

export const CHILD_LABEL_WIDTH = 92;

/**
 * Places children in arcs over the upper half of their parent, clear of the
 * details under it. Offsets and extent are in CSS pixels from its centre.
 */
export function childOrbit(parent: Extent, children: readonly Extent[]) {
  const half = Math.max(
    0,
    ...children.map(({ left, right }) => Math.max(left, right)),
  );
  const top = Math.max(0, ...children.map((child) => child.top));
  const bottom = Math.max(0, ...children.map((child) => child.bottom));
  const size = Math.hypot(2 * half, top + bottom) + 8;
  const extent = { ...parent };
  const offsets: Point[] = [];
  let distance = Math.max(
    Math.max(parent.left, parent.right) + half + 10,
    parent.top + bottom + 10,
  );
  while (offsets.length < children.length) {
    // Neighbours are a chord of at least `size` apart.
    const turn = 2 * Math.asin(Math.min(1, size / (2 * distance)));
    const room = Math.floor(Math.PI / turn) + 1;
    const count = Math.min(room, children.length - offsets.length);
    for (let index = 0; index < count; index++) {
      // A full row uses the whole half turn, down to the horizontal.
      const angle =
        -Math.PI +
        Math.PI *
          (count === room && count > 1
            ? index / (count - 1)
            : (index + 0.5) / count);
      const point = {
        x: Math.cos(angle) * distance,
        y: Math.sin(angle) * distance,
      };
      offsets.push(point);
      const child = children[offsets.length - 1];
      extent.left = Math.max(extent.left, child.left - point.x);
      extent.right = Math.max(extent.right, child.right + point.x);
      extent.top = Math.max(extent.top, child.top - point.y);
      extent.bottom = Math.max(extent.bottom, child.bottom + point.y);
    }
    distance += size;
  }
  return { offsets, extent };
}

/**
 * The magnification from which an item and its children clear every other
 * item of the cell, up to the cap. Points are screen-oriented scene points.
 */
export function childScale(
  point: Point,
  extent: Extent,
  others: readonly { point: Point; extent: Extent }[],
  viewScale: number,
  floor: number,
) {
  let scale = floor;
  for (const other of others) {
    const dx = Math.abs(other.point.x - point.x) * viewScale;
    const dy = Math.abs(other.point.y - point.y) * viewScale;
    const across =
      other.point.x >= point.x
        ? extent.right + other.extent.left
        : extent.left + other.extent.right;
    const down =
      other.point.y >= point.y
        ? extent.bottom + other.extent.top
        : extent.top + other.extent.bottom;
    scale = Math.max(scale, Math.min(across / dx, down / dy));
  }
  return Math.min(RADAR_MAX_SCALE, scale);
}
