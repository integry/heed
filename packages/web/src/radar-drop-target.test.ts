import { describe, expect, it } from "vitest";
import {
  dropAnnouncement,
  dropHighlightBounds,
  dropTargetText,
  MIN_DROP_HIGHLIGHT_PX,
  shortDay,
  spreadLabels,
} from "./radar-drop-target";
import { radarDrop, scheduleForRing } from "./radar-geometry";

const friday = Date.parse("2026-12-11T12:00:00Z");
const sunday = Date.parse("2026-12-13T12:00:00Z");
const monday = Date.parse("2026-12-14T12:00:00Z");

describe("drop target text", () => {
  it("names each ring with the date a drop there would schedule", () => {
    expect(dropTargetText("today", friday, "UTC")).toBe("Today");
    expect(dropTargetText("this-week", friday, "UTC")).toBe(
      "This week · Sat 12 – Sun 13",
    );
    expect(dropTargetText("this-week", monday, "UTC")).toBe(
      "This week · Tue 15 – Sun 20",
    );
    expect(dropTargetText("later", friday, "UTC")).toBe("Later · from Mon 14");
    expect(dropTargetText("backlog", friday, "UTC")).toBe("Backlog");
  });

  it("reads one day on a Sunday, when This week can only take Monday", () => {
    expect(dropTargetText("this-week", sunday, "UTC")).toBe(
      "This week · Mon 14",
    );
  });

  it("uses the workspace timezone, like the drop's scheduled_on", () => {
    // 23:30 UTC on Friday is already Saturday in Tokyo.
    const late = Date.parse("2026-12-11T23:30:00Z");
    expect(dropTargetText("this-week", late, "Asia/Tokyo")).toBe(
      "This week · Sun 13",
    );
  });

  it("starts from the same date the drop writes", () => {
    for (const now of [friday, sunday, monday]) {
      const drop = radarDrop(
        // Straight up from the centre, in the This week band at 1×.
        { x: 400, y: 380 - 220 },
        ["p"],
        { band: "today", project: "p", topLevel: true },
        now,
        "UTC",
      );
      expect(drop?.band).toBe("this-week");
      const date = scheduleForRing("this-week", now, "UTC")!;
      expect(drop?.scheduled_on).toBe(date);
      expect(dropTargetText("this-week", now, "UTC")).toContain(shortDay(date));
    }
  });

  it("says when the drop keeps the item's own ring", () => {
    expect(dropTargetText("today", friday, "UTC", true)).toBe(
      "Today (no change)",
    );
    expect(dropTargetText("later", friday, "UTC", true)).toBe(
      "Later (no change)",
    );
  });

  it("announces rings and finish targets", () => {
    expect(dropAnnouncement("This week · Sat 12 – Sun 13")).toBe(
      "Drop in This week · Sat 12 – Sun 13",
    );
    expect(dropAnnouncement("Done", true)).toBe("Drop on Done");
  });
});

describe("drop highlight bounds", () => {
  it("widens a thin ring evenly inwards and outwards", () => {
    const bounds = dropHighlightBounds({ inner: 200, outer: 204 }, 14);
    expect(bounds.inner).toBeCloseTo(195);
    expect(bounds.outer).toBeCloseTo(209);
    expect(bounds.outer - bounds.inner).toBeCloseTo(14);
  });

  it("leaves a thick ring as it is", () => {
    expect(dropHighlightBounds({ inner: 100, outer: 160 }, 14)).toEqual({
      inner: 100,
      outer: 160,
    });
  });

  it("grows a small disc outwards only", () => {
    expect(dropHighlightBounds({ inner: 0, outer: 6 }, 14)).toEqual({
      inner: 0,
      outer: 14,
    });
  });

  it("is at least 14 px on screen", () => {
    expect(MIN_DROP_HIGHLIGHT_PX).toBeGreaterThanOrEqual(14);
  });
});

describe("spreading ring labels", () => {
  it("keeps labels that already clear each other in place", () => {
    expect(spreadLabels([0, 50, 100], 20)).toEqual([0, 50, 100]);
  });

  it("spreads labels on thin rings evenly around where they want to be", () => {
    // Today far below; This week, Later and Backlog 4 units apart.
    const placed = spreadLabels([200, 60, 56, 52], 20);
    expect(placed[0]).toBe(200);
    const outer = placed.slice(1).sort((a, b) => a - b);
    expect(outer[1] - outer[0]).toBeCloseTo(20);
    expect(outer[2] - outer[1]).toBeCloseTo(20);
    // Centred on the group's wanted positions.
    expect(outer[1]).toBeCloseTo(56);
    // Order along the axis is kept.
    expect(placed[1]).toBeGreaterThan(placed[2]);
    expect(placed[2]).toBeGreaterThan(placed[3]);
  });

  it("merges a group that grows into its neighbour", () => {
    const placed = spreadLabels([0, 1, 22, 23], 10);
    const sorted = [...placed].sort((a, b) => a - b);
    for (let index = 1; index < sorted.length; index++)
      expect(sorted[index] - sorted[index - 1]).toBeGreaterThanOrEqual(
        10 - 1e-9,
      );
  });
});
