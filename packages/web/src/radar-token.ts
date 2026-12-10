import type { CanvasItem, ItemShape } from "@heedwork/core";
import { workspaceInstant } from "@heedwork/core";
import { badgeCircle } from "./radar-geometry";
import { shapeContains } from "./radar-shapes";

/**
 * The one short token an overview bubble may carry inside its outline: child
 * progress ("1/3", or "✓" once every child is done), or else a fixed time
 * ("14:00"). Progress wins over a time, which then stays on the label's
 * sub-line. A plain item has none: never a project code, an age or two tokens.
 */
export type BubbleToken = {
  kind: "progress" | "done" | "time";
  text: string;
};

export function bubbleToken(
  item: Pick<CanvasItem, "progress" | "time_type" | "time_at">,
  timeFormatter: Intl.DateTimeFormat,
): BubbleToken | null {
  const { done, total } = item.progress;
  if (total > 0)
    return done >= total
      ? { kind: "done", text: "✓" }
      : { kind: "progress", text: `${done}/${total}` };
  // Only a set time: a deadline keeps its "due" on the sub-line.
  if (item.time_type !== "fixed") return null;
  const time = workspaceInstant(item.time_at);
  return Number.isFinite(time)
    ? { kind: "time", text: timeFormatter.format(time) }
    : null;
}

/** The token's type, in CSS pixels: never below `min`, never above `max`. */
export const BUBBLE_TOKEN_FONT = { min: 10, max: 13 } as const;
/** The mono face's advance, as a share of the font size. */
const MONO_ADVANCE = 0.6;
/** Half the drawn height of digits and "✓", as a share of the font size. */
const HALF_HEIGHT = 0.4;
/** Room kept from the outline's stroke and the state badge, in CSS pixels. */
const TOKEN_MARGIN = 1.5;

/** The token's box at a font size, in CSS pixels: half its width and height. */
export function bubbleTokenBox(text: string, font: number) {
  const chars = Array.from(text).length;
  return {
    halfWidth: (chars * MONO_ADVANCE * font) / 2 + 0.5,
    halfHeight: HALF_HEIGHT * font,
  };
}

/**
 * The font size, in CSS pixels, at which `text` sits legibly inside an outline
 * of `radius` CSS pixels, centred, inside the stroke and clear of the state
 * badge on the upper right edge, or null where even the smallest legible size
 * does not fit (the token then goes on the label's sub-line).
 */
export function bubbleTokenFont(
  text: string,
  radius: number,
  shape: ItemShape = "circle",
  badge = true,
): number | null {
  if (!(radius > 0)) return null;
  const inner = radius - 1 - TOKEN_MARGIN;
  const corner = badge ? badgeCircle({ x: 0, y: 0 }, radius) : null;
  // A lone "✓" may run larger than digits, which would crowd the bubble.
  const share = Array.from(text).length === 1 ? 0.8 : 0.55;
  let font = Math.min(
    BUBBLE_TOKEN_FONT.max,
    Math.max(BUBBLE_TOKEN_FONT.min, radius * share),
  );
  for (; font >= BUBBLE_TOKEN_FONT.min; font -= 0.5) {
    const { halfWidth, halfHeight } = bubbleTokenBox(text, font);
    // Every outline is convex, so its corners inside keep the box inside.
    if (inner <= 0 || !shapeContains(shape, inner, halfWidth, halfHeight))
      continue;
    if (corner) {
      const dx = Math.max(0, corner.x - halfWidth);
      const dy = Math.max(0, -corner.y - halfHeight);
      if (Math.hypot(dx, dy) < corner.r + TOKEN_MARGIN) continue;
    }
    return font;
  }
  return null;
}

/** The step, in CSS pixels, at which `bubbleTokenRadius` searches. */
const RADIUS_STEP = 0.25;
/** Radii beyond this hold any token: its font no longer grows. */
const RADIUS_LIMIT = 64;

/**
 * The smallest outline radius, in CSS pixels, that holds `text` legibly (see
 * `bubbleTokenFont`), or Infinity. A bubble at least this wide draws the token
 * inside; a narrower one, such as a bubble the packer shrank, draws it on the
 * label's sub-line, so the packer sizes its label with that line.
 */
export function bubbleTokenRadius(
  text: string,
  shape: ItemShape = "circle",
  badge = true,
): number {
  for (let radius = RADIUS_STEP; radius <= RADIUS_LIMIT; radius += RADIUS_STEP)
    if (bubbleTokenFont(text, radius, shape, badge) !== null) return radius;
  return Infinity;
}

/**
 * The overview label's sub-line: what applies of "ready", child progress and
 * a time, without the token drawn inside the bubble (`inside`).
 */
export function radarSubLine(
  item: Pick<
    CanvasItem,
    "progress" | "time_type" | "time_at" | "status" | "id"
  >,
  timeFormatter: Intl.DateTimeFormat,
  { ready = false, inside = false }: { ready?: boolean; inside?: boolean } = {},
) {
  const { done, total } = item.progress;
  const time = workspaceInstant(item.time_at);
  const timed = item.time_type !== "flexible" && Number.isFinite(time);
  const token = inside ? bubbleToken(item, timeFormatter) : null;
  return (
    [
      ready && item.status !== "done" && "ready",
      total > 0 && token?.kind !== "progress" && token?.kind !== "done"
        ? `${done}/${total}`
        : null,
      timed && token?.kind !== "time"
        ? item.time_type === "fixed"
          ? timeFormatter.format(time)
          : `due ${timeFormatter.format(time)}`
        : null,
    ]
      .filter(Boolean)
      .join(" · ") || undefined
  );
}
