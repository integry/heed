/**
 * The cold start: from the first paint the page shows its final layout with
 * quiet placeholders and the radar's rings pulse softly; on the first
 * snapshot it is revealed in one short, choreographed pass (about 850 ms):
 *
 * 1. the headline fades and rises over its placeholder,
 * 2. the right column's cards fade and rise in a short stagger,
 * 3. the radar's sector lines and project tags fade in, then the bubbles
 *    grow into place ring by ring from Today out, each label just after its
 *    bubble,
 * 4. the radar's key and zoom controls fade in last.
 *
 * It plays once per page load and again only after a workspace switch (a
 * reset), never for live updates, drags, zooms, lens switches or reply
 * highlights. Purely in the browser: CSS transforms and opacity, driven by
 * the values below (the CSS in `attention.css` and `radar.css` uses the same
 * numbers).
 */
import type { CSSProperties } from "react";
import { RADAR_BANDS } from "./radar-geometry";

/** The headline fades in and rises 4 px over this long. */
export const REVEAL_HEADLINE_MS = 200;
/** The right column's cards start after this and each takes 200 ms. */
export const REVEAL_CARDS_AT_MS = 80;
/** The gap between one card and the next (Needs you first). */
export const REVEAL_CARD_STEP_MS = 60;
/** The radar's sector lines and project tags start to fade in here. */
export const COLD_START_LINES_AT_MS = 120;
/** ...and fade in over this long. */
export const COLD_START_FADE_MS = 150;
/** The first bubble starts to grow here. */
export const COLD_START_BUBBLES_AT_MS = 220;
/** Each bubble grows from 0.4 to its size, with a slight overshoot. */
export const COLD_START_SETTLE_MS = 320;
/** A label starts to fade in this long after its bubble starts. */
export const COLD_START_LABEL_LAG_MS = 140;
/** The gap between bubbles within a ring (and from one ring to the next). */
export const COLD_START_STEP_MS = 25;
/** The last bubble is in place by this time. */
export const COLD_START_MAX_MS = 760;
/** The radar's key and zoom controls start to fade in here, for 200 ms. */
export const COLD_START_CHROME_AT_MS = 640;
/** The whole reveal, first headline frame to the controls' last. */
export const COLD_START_TOTAL_MS = 840;
/**
 * When the browser takes the reveal's attributes off again: once, after
 * everything has landed, so nothing later (a new card, a live update) can
 * replay it. No timer runs after this.
 */
export const COLD_START_CLEAR_MS = COLD_START_TOTAL_MS + 160;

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
