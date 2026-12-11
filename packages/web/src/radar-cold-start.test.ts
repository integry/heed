import { describe, expect, it } from "vitest";
import {
  COLD_START_FADE_MS,
  COLD_START_MAX_MS,
  COLD_START_OFFSET_PX,
  COLD_START_SETTLE_MS,
  COLD_START_STEP_MS,
  coldStartSettles,
  coldStartStyle,
  nextColdStartPhase,
} from "./radar-cold-start";

const center = { x: 500, y: 500 };
const bubble = (id: string, band: string, x: number, y: number) => ({
  item: { id },
  point: { x, y },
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
  it("settles ring by ring, Today first, 25 ms apart", () => {
    const settles = coldStartSettles(
      [
        bubble("backlog", "backlog", 500, 900),
        bubble("week", "this-week", 700, 500),
        bubble("today-1", "today", 500, 450),
        bubble("later", "later", 200, 500),
        bubble("today-2", "today", 540, 500),
      ],
      center,
    );
    expect([...settles].map(([id, { delay }]) => [id, delay])).toEqual([
      ["today-1", 0],
      ["today-2", COLD_START_STEP_MS],
      ["week", 2 * COLD_START_STEP_MS],
      ["later", 3 * COLD_START_STEP_MS],
      ["backlog", 4 * COLD_START_STEP_MS],
    ]);
  });

  it("starts each bubble just outside its spot, outwards from the centre", () => {
    const settles = coldStartSettles(
      [
        bubble("up", "today", 500, 400),
        bubble("right", "later", 800, 500),
        bubble("middle", "today", 500, 500),
      ],
      center,
      2,
    );
    const offset = COLD_START_OFFSET_PX / 2;
    expect(settles.get("up")).toMatchObject({ x: 0, y: -offset });
    expect(settles.get("right")).toMatchObject({ x: offset, y: 0 });
    // Right at the centre there is no outward: it comes up from below.
    expect(settles.get("middle")).toMatchObject({ x: 0, y: offset });
    expect(COLD_START_OFFSET_PX).toBeGreaterThanOrEqual(12);
    expect(COLD_START_OFFSET_PX).toBeLessThanOrEqual(20);
  });

  it("finishes under 800 ms with the real workspace's ~25 items, or many more", () => {
    for (const count of [25, 60, 200]) {
      const bands = ["today", "this-week", "later", "backlog"];
      const settles = coldStartSettles(
        Array.from({ length: count }, (_, index) =>
          bubble(`${index}`, bands[index % 4], 500 + index, 400),
        ),
        center,
      );
      const last = Math.max(...[...settles.values()].map(({ delay }) => delay));
      expect(
        COLD_START_FADE_MS + last + COLD_START_SETTLE_MS,
      ).toBeLessThanOrEqual(COLD_START_MAX_MS);
      // Still strictly ring by ring.
      const order = [...settles.keys()].map((id) => bands[Number(id) % 4]);
      expect(order).toEqual(
        [...order].sort((a, b) => bands.indexOf(a) - bands.indexOf(b)),
      );
    }
  });
});

it("hands the delay and offset to CSS as variables", () => {
  expect(coldStartStyle(undefined)).toBeUndefined();
  expect(coldStartStyle({ delay: 75, x: 4.5, y: -8 })).toEqual({
    "--settle-delay": "75ms",
    "--settle-x": "4.5px",
    "--settle-y": "-8px",
  });
});
