/**
 * The cold start: from the first paint the page shows its final layout with
 * quiet placeholders and the radar's rings pulse softly; on the first
 * snapshot it is revealed in one short, choreographed pass (about 900 ms):
 *
 * 1. the headline replaces its placeholder immediately and rises,
 * 2. the right column's cards appear at once and rise in a short stagger,
 * 3. the radar's rings ease from their loading radii to their final ones
 *    while the sector lines and project tags fade in; once the rings are
 *    home the bubbles grow into place ring by ring from Today out, each
 *    label just after its bubble,
 * 4. the radar's key and zoom controls, and the hint links under the radar,
 *    fade in last.
 *
 * It plays once per page load and again only after a workspace switch (a
 * reset), never for live updates, drags, zooms, lens switches or reply
 * highlights. Purely in the browser: CSS transforms, opacity and the rings'
 * radii, driven by the values below (the CSS in `attention.css` and
 * `radar.css` uses the same numbers).
 */
import type { CSSProperties } from "react";
import { RADAR_BANDS, RADAR_FULL_BAND_ITEMS } from "./radar-geometry";

/** The headline rises 4 px over this long. */
export const REVEAL_HEADLINE_MS = 200;
/** The right column's cards start after this and each takes 200 ms. */
export const REVEAL_CARDS_AT_MS = 80;
/** The gap between one card and the next (Needs you first). */
export const REVEAL_CARD_STEP_MS = 60;
/**
 * The rings ease from their loading radii to their final ones over this long,
 * from the snapshot, ease-out.
 */
export const COLD_START_RINGS_MS = 300;
/** The radar's sector lines and project tags start to fade in here. */
export const COLD_START_LINES_AT_MS = 120;
/** ...and fade in over this long. */
export const COLD_START_FADE_MS = 150;
/** The first bubble starts to grow here, once the rings are in place. */
export const COLD_START_BUBBLES_AT_MS = COLD_START_RINGS_MS;
/** Each bubble grows from 0.4 to its size, with a slight overshoot. */
export const COLD_START_SETTLE_MS = 320;
/** A label starts to fade in this long after its bubble starts. */
export const COLD_START_LABEL_LAG_MS = 140;
/** The gap between bubbles within a ring (and from one ring to the next). */
export const COLD_START_STEP_MS = 25;
/** The last bubble is in place by this time. */
export const COLD_START_MAX_MS = 800;
/**
 * The radar's key and zoom controls, and the hint links, start to fade in
 * here, for 200 ms.
 */
export const COLD_START_CHROME_AT_MS = 680;
/** The whole reveal, first headline frame to the controls' last. */
export const COLD_START_TOTAL_MS = 880;
/**
 * When the browser takes the reveal's attributes off again: once, after
 * everything has landed, so nothing later (a new card, a live update) can
 * replay it. No timer runs after this.
 */
export const COLD_START_CLEAR_MS = COLD_START_TOTAL_MS + 160;

/**
 * The items per band the loading rings are shaped for: a full Today, an item
 * this week and nothing further out, the shape most workspaces have, so
 * Today takes about three quarters of the radius and the rings move only a
 * little when the snapshot comes.
 */
export const COLD_START_LOADING_BANDS: readonly number[] = [
  RADAR_FULL_BAND_ITEMS,
  1,
  0,
  0,
];

/**
 * Where each ring's edge starts its move on the reveal, in the loaded
 * scene's units: the loading ring's size on screen (its radius times the
 * loading view's scale) at the loaded view's scale, so a ring that only
 * changes view does not jump either.
 */
export function coldStartRingsFrom(
  loadingScreenRadii: readonly number[] | null,
  scale: number,
): number[] | undefined {
  if (!loadingScreenRadii || !(scale > 0)) return undefined;
  return loadingScreenRadii.map((radius) => radius / scale);
}

/** Where the page is in its cold start; null once it has played. */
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
  slot?: { cell: { band: string } };
};

export type ColdStartSettle = {
  /** Delay before this bubble starts to grow, after the first one. */
  delay: number;
};

/**
 * Each bubble's delay. Rings grow in order, Today first, then This week,
 * Later and Backlog, `COLD_START_STEP_MS` apart (less when there are many),
 * so the last bubble is in place by `COLD_START_MAX_MS`.
 */
export function coldStartSettles(
  bubbles: readonly SettleBubble[],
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
  const budget =
    COLD_START_MAX_MS - COLD_START_BUBBLES_AT_MS - COLD_START_SETTLE_MS;
  const step =
    ordered.length > 1
      ? Math.min(COLD_START_STEP_MS, budget / (ordered.length - 1))
      : 0;
  return new Map(
    ordered.map(({ bubble }, order) => [
      bubble.item.id,
      { delay: Math.round(order * step) },
    ]),
  );
}

/** The CSS variable a growing bubble and its label carry. */
export function coldStartStyle(
  settle: ColdStartSettle | undefined,
): CSSProperties | undefined {
  return settle
    ? ({ "--settle-delay": `${settle.delay}ms` } as CSSProperties)
    : undefined;
}
