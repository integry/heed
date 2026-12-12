import type { Position } from "./radar-geometry";

export type ChartSize = { width: number; height: number };

/**
 * How far the chart may shrink or grow before its overview is packed again at
 * the new size. Within it, a resize (a reply opening under the radar, a panel
 * closing) only scales the drawing: every bubble keeps its place in its cell.
 */
export const LAYOUT_HOLD_RATIO = 0.6;

/**
 * Whether the overview packed at `held` can still be drawn at `actual` by
 * scaling it. The radar fits its shorter side, so that side sets the scale.
 */
export function holdsLayout(held: ChartSize, actual: ChartSize) {
  const ratio =
    Math.min(actual.width, actual.height) / Math.min(held.width, held.height);
  return ratio >= LAYOUT_HOLD_RATIO && ratio <= 1 / LAYOUT_HOLD_RATIO;
}

/**
 * Items for a fresh packing, each without a stored place started where the
 * last packing put it, as long as it is still in the same cell (band and
 * project). The packer starts from these places, so bubbles keep their order
 * and their places in a cell when the overview is packed at another size.
 */
export function seedFromPacking<
  T extends {
    id: string;
    position?: Position;
    cell: { band: string };
    item: { project_id: string };
  },
>(
  items: readonly T[],
  previous:
    ReadonlyMap<string, { position: Position; cell: string }> | undefined,
): T[] {
  if (!previous?.size) return [...items];
  return items.map((entry) => {
    if (entry.position) return entry;
    const last = previous.get(entry.id);
    return last && last.cell === packingCell(entry)
      ? { ...entry, position: last.position, seeded: true }
      : entry;
  });
}

/** The cell an item was packed in, by band and project. */
export function packingCell(entry: {
  cell: { band: string };
  item: { project_id: string };
}) {
  return `${entry.cell.band}:${entry.item.project_id}`;
}
