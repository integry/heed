import { describe, expect, it } from "vitest";
import {
  COLD_START_BUBBLES_AT_MS,
  COLD_START_CHROME_AT_MS,
  COLD_START_CLEAR_MS,
  COLD_START_LABEL_LAG_MS,
  COLD_START_LINES_AT_MS,
  COLD_START_LOADING_BANDS,
  COLD_START_MAX_MS,
  COLD_START_RINGS_MS,
  COLD_START_SETTLE_MS,
  COLD_START_STEP_MS,
  COLD_START_TOTAL_MS,
  REVEAL_CARDS_AT_MS,
  REVEAL_CARD_STEP_MS,
  REVEAL_HEADLINE_MS,
  coldStartRingsFrom,
  coldStartSettles,
  coldStartStyle,
  nextColdStartPhase,
} from "./radar-cold-start";
import {
  RADAR_RADIUS,
  radarBoundaries,
  todayDiscFloor,
  usedBandFloor,
} from "./radar-geometry";

const bubble = (id: string, band: string) => ({
  item: { id },
  slot: { cell: { band } },
});
describe("nextColdStartPhase", () => {
  it("pulses while loading, settles on the first snapshot, then stays put", () => {
    expect(nextColdStartPhase(null, true)).toBe("loading");
    expect(nextColdStartPhase("loading", true)).toBe("loading");
    expect(nextColdStartPhase("loading", false)).toBe("settle");
    expect(nextColdStartPhase("settle", false)).toBe("settle");
    expect(nextColdStartPhase(null, false)).toBeNull();
  });

  it("plays again after a workspace switch resets the snapshot", () => {
    expect(nextColdStartPhase(null, true)).toBe("loading");
    expect(nextColdStartPhase("settle", true)).toBe("loading");
  });

  it("ends the settle for good when a drag starts during it", () => {
    expect(nextColdStartPhase("settle", false, true)).toBeNull();
    expect(nextColdStartPhase("loading", false, true)).toBeNull();
    // Once ended, dropping the bubble does not bring it back.
    expect(nextColdStartPhase(null, false, false)).toBeNull();
    // A drag does not cut a load short.
    expect(nextColdStartPhase("loading", true, true)).toBe("loading");
  });
});

describe("coldStartSettles", () => {
  it("grows ring by ring, Today first, 25 ms apart", () => {
    const settles = coldStartSettles([
      bubble("backlog", "backlog"),
      bubble("week", "this-week"),
      bubble("today-1", "today"),
      bubble("later", "later"),
      bubble("today-2", "today"),
    ]);
    expect([...settles].map(([id, { delay }]) => [id, delay])).toEqual([
      ["today-1", 0],
      ["today-2", COLD_START_STEP_MS],
      ["week", 2 * COLD_START_STEP_MS],
      ["later", 3 * COLD_START_STEP_MS],
      ["backlog", 4 * COLD_START_STEP_MS],
    ]);
  });

  it("has every bubble in place by the limit with ~25 items, or many more", () => {
    for (const count of [25, 60, 200]) {
      const bands = ["today", "this-week", "later", "backlog"];
      const settles = coldStartSettles(
        Array.from({ length: count }, (_, index) =>
          bubble(`${index}`, bands[index % 4]),
        ),
      );
      const last = Math.max(...[...settles.values()].map(({ delay }) => delay));
      expect(
        COLD_START_BUBBLES_AT_MS + last + COLD_START_SETTLE_MS,
      ).toBeLessThanOrEqual(COLD_START_MAX_MS);
      // Each label lands no later than its bubble.
      expect(COLD_START_LABEL_LAG_MS + 160).toBeLessThanOrEqual(
        COLD_START_SETTLE_MS,
      );
      // Still strictly ring by ring.
      const order = [...settles.keys()].map((id) => bands[Number(id) % 4]);
      expect(order).toEqual(
        [...order].sort((a, b) => bands.indexOf(a) - bands.indexOf(b)),
      );
    }
  });
});

describe("the reveal's choreography", () => {
  it("goes headline, cards, radar, then the radar's controls, in 700–900 ms", () => {
    expect(REVEAL_HEADLINE_MS).toBe(200);
    expect(REVEAL_CARDS_AT_MS).toBeLessThan(COLD_START_LINES_AT_MS);
    expect(REVEAL_CARD_STEP_MS).toBe(60);
    expect(COLD_START_LINES_AT_MS).toBeLessThan(COLD_START_BUBBLES_AT_MS);
    // The rings ease to their radii in about 300 ms, and the bubbles land on
    // rings that have stopped moving.
    expect(COLD_START_RINGS_MS).toBe(300);
    expect(COLD_START_BUBBLES_AT_MS).toBeGreaterThanOrEqual(
      COLD_START_RINGS_MS,
    );
    expect(COLD_START_MAX_MS).toBeLessThanOrEqual(
      COLD_START_CHROME_AT_MS + 200,
    );
    expect(COLD_START_TOTAL_MS).toBe(COLD_START_CHROME_AT_MS + 200);
    expect(COLD_START_TOTAL_MS).toBeGreaterThanOrEqual(700);
    expect(COLD_START_TOTAL_MS).toBeLessThanOrEqual(900);
    // The attributes come off once, after everything has landed.
    expect(COLD_START_CLEAR_MS).toBeGreaterThan(COLD_START_TOTAL_MS);
  });
});

describe("the rings on the reveal", () => {
  it("are shaped while loading so Today takes about three quarters", () => {
    for (const screenRadius of [150, 230, 400]) {
      const edges = radarBoundaries(
        0,
        COLD_START_LOADING_BANDS,
        usedBandFloor(screenRadius),
        todayDiscFloor(screenRadius),
      );
      const today = edges[1] / RADAR_RADIUS;
      expect(today).toBeGreaterThanOrEqual(0.72);
      expect(today).toBeLessThanOrEqual(0.82);
    }
  });

  it("start from the loading rings' size on screen", () => {
    expect(coldStartRingsFrom(null, 2)).toBeUndefined();
    expect(coldStartRingsFrom([100, 200], 0)).toBeUndefined();
    // Drawn 100 and 200 px wide at 2 px a unit while loading; the loaded view
    // shows 2.5 px a unit, so they start at 40 and 80 units.
    expect(coldStartRingsFrom([100, 200], 2.5)).toEqual([40, 80]);
  });
});

it("hands the delay to CSS as a variable", () => {
  expect(coldStartStyle(undefined)).toBeUndefined();
  expect(coldStartStyle({ delay: 75 })).toEqual({ "--settle-delay": "75ms" });
});
