/**
 * The radar's cold start: while the workspace loads its rings pulse softly,
 * and on the first snapshot the sector lines and project tags fade in, then
 * the bubbles settle inwards to their spots, ring by ring from Today out.
 * It plays once per page load and again only after a workspace switch (a
 * reset), never for live updates, drags, zooms or reply highlights. Purely
 * in the browser: CSS transforms and opacity, driven by the variables below.
 */
import type { CSSProperties } from "react";
import { RADAR_BANDS } from "./radar-geometry";

/** The sector lines and project tags fade in first. */
export const COLD_START_FADE_MS = 150;
/** Each bubble eases from just outside its spot to it. */
export const COLD_START_SETTLE_MS = 350;
/** The gap between bubbles within a ring (and from one ring to the next). */
export const COLD_START_STEP_MS = 25;
/** The whole cold start, fade, stagger and last settle, stays under this. */
export const COLD_START_MAX_MS = 800;
/** How far outside its final radius a bubble starts, in screen pixels. */
export const COLD_START_OFFSET_PX = 16;

/** Where the radar is in its cold start; null once it has played. */
export type ColdStartPhase = "loading" | "settle" | null;

/**
 * The next phase for a render. Loading (no snapshot yet) always pulses; the
 * first render after it settles; anything else stays as it is, so a radar
 * that mounts with its data already there (a lens switch) never plays it.
 * A drag (`dragging`) during the settle ends it for good, so dropping the
 * bubble before the settle would have finished cannot replay it.
 */
export function nextColdStartPhase(
  phase: ColdStartPhase,
  loading: boolean,
  dragging = false,
): ColdStartPhase {
  if (loading) return "loading";
  const next = phase === "loading" ? "settle" : phase;
  return next === "settle" && dragging ? null : next;
}

type SettleBubble = {
  item: { id: string };
  point: { x: number; y: number };
  slot?: { cell: { band: string } };
};

export type ColdStartSettle = {
  /** Delay before this bubble starts to settle, after the fade. */
  delay: number;
  /** The start offset, outwards from the centre, in scene units. */
  x: number;
  y: number;
};

/**
 * Each bubble's delay and outward start offset. Rings settle in order, Today
 * first, then This week, Later and Backlog, `COLD_START_STEP_MS` apart (less
 * when there are many), so the last bubble lands within `COLD_START_MAX_MS`.
 * `scale` is screen pixels per scene unit, so the offset reads the same at
 * any size.
 */
export function coldStartSettles(
  bubbles: readonly SettleBubble[],
  center: { x: number; y: number },
  scale = 1,
): Map<string, ColdStartSettle> {
  const ring = (bubble: SettleBubble) => {
    const index = (RADAR_BANDS as readonly string[]).indexOf(
      bubble.slot?.cell.band ?? "",
    );
    return index < 0 ? RADAR_BANDS.length : index;
  };
  const ordered = bubbles
    .map((bubble, index) => ({ bubble, index }))
    .sort((a, b) => ring(a.bubble) - ring(b.bubble) || a.index - b.index);
  const budget = COLD_START_MAX_MS - COLD_START_FADE_MS - COLD_START_SETTLE_MS;
  const step =
    ordered.length > 1
      ? Math.min(COLD_START_STEP_MS, budget / (ordered.length - 1))
      : 0;
  const offset = COLD_START_OFFSET_PX / (scale > 0 ? scale : 1);
  return new Map(
    ordered.map(({ bubble }, order) => {
      const dx = bubble.point.x - center.x;
      const dy = bubble.point.y - center.y;
      const length = Math.hypot(dx, dy);
      // A bubble at the very centre starts just below it.
      const [ux, uy] = length > 0.001 ? [dx / length, dy / length] : [0, 1];
      return [
        bubble.item.id,
        {
          delay: Math.round(order * step),
          x: round(ux * offset),
          y: round(uy * offset),
        },
      ];
    }),
  );
}

const round = (value: number) => Math.round(value * 100) / 100;

/** The CSS variables a settling bubble and its label carry. */
export function coldStartStyle(
  settle: ColdStartSettle | undefined,
): CSSProperties | undefined {
  return settle
    ? ({
        "--settle-delay": `${settle.delay}ms`,
        "--settle-x": `${settle.x}px`,
        "--settle-y": `${settle.y}px`,
      } as CSSProperties)
    : undefined;
}
