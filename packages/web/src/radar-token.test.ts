import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { expect, it } from "vitest";
import type { CanvasItem } from "@heedwork/core";
import { checkPath, RadarBubble, type Bubble } from "./RadarBubble";
import { badgeCircle, labelWidth } from "./radar-geometry";
import { itemLabelText } from "./radar-labels";
import {
  BUBBLE_TOKEN_FONT,
  bubbleToken,
  bubbleTokenBox,
  bubbleTokenFont,
  bubbleTokenRadius,
  radarSubLine,
} from "./radar-token";
import { goal } from "./workspace-fixtures";

const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const now = Date.parse("2024-04-03T12:00:00Z");
const item = (extra: Partial<CanvasItem>): CanvasItem => ({
  ...goal,
  handoff: 0,
  progress: { done: 0, total: 0 },
  time_type: "flexible",
  time_at: null,
  ...extra,
});
// The real workspace's shapes: one done child, 1 of 3, a 14:00 meeting.
const zupaflow = item({
  id: "zupaflow",
  title: "trading game + zupaflow integration",
  progress: { done: 1, total: 1 },
});
const third = item({ id: "third", progress: { done: 1, total: 3 } });
const meeting = item({
  id: "meeting",
  time_type: "fixed",
  time_at: "2024-04-03T14:00:00Z",
});

it("picks at most one token: progress, ✓ when all done, else a set time", () => {
  expect(bubbleToken(zupaflow, timeFormatter)).toEqual({
    kind: "done",
    text: "✓",
  });
  expect(bubbleToken(third, timeFormatter)).toEqual({
    kind: "progress",
    text: "1/3",
  });
  expect(bubbleToken(meeting, timeFormatter)).toEqual({
    kind: "time",
    text: "14:00",
  });
  // Progress wins over a time; a plain item stays empty.
  expect(
    bubbleToken({ ...meeting, progress: third.progress }, timeFormatter)?.text,
  ).toBe("1/3");
  expect(bubbleToken(item({}), timeFormatter)).toBeNull();
  // A deadline keeps its "due" on the sub-line.
  expect(
    bubbleToken({ ...meeting, time_type: "deadline" }, timeFormatter),
  ).toBeNull();
});

it("removes only the token drawn inside from the sub-line", () => {
  expect(radarSubLine(zupaflow, timeFormatter)).toBe("1/1");
  expect(radarSubLine(zupaflow, timeFormatter, { inside: true })).toBe(
    undefined,
  );
  expect(radarSubLine(meeting, timeFormatter, { inside: true })).toBe(
    undefined,
  );
  // With both, progress goes inside and the time stays under the title.
  const both = { ...meeting, progress: third.progress };
  expect(radarSubLine(both, timeFormatter, { inside: true })).toBe("14:00");
  expect(radarSubLine(both, timeFormatter)).toBe("1/3 · 14:00");
  expect(
    radarSubLine(third, timeFormatter, { inside: true, ready: true }),
  ).toBe("ready");
  // The label is the title alone, on two lines at most.
  const label = itemLabelText(
    zupaflow.title,
    "today",
    radarSubLine(zupaflow, timeFormatter, { inside: true }),
  );
  expect(label.sub).toBeUndefined();
  expect(label.lines.length).toBeLessThanOrEqual(2);
  expect(label.height).toBe(label.lines.length * 14);
});

it("fits a token legibly inside, clear of the stroke and the badge, or not at all", () => {
  // Never below the minimum legible size: a small bubble keeps the sub-line.
  expect(bubbleTokenFont("14:00", 12)).toBeNull();
  expect(bubbleTokenFont("1/3", 8)).toBeNull();
  expect(bubbleTokenFont("✓", 9, "circle", false)).toBe(BUBBLE_TOKEN_FONT.min);
  for (const text of ["✓", "1/3", "14:00", "12/15"])
    for (let radius = 6; radius <= 60; radius += 0.5)
      for (const badge of [false, true])
        for (const shape of [
          "circle",
          "square",
          "diamond",
          "hexagon",
        ] as const) {
          const font = bubbleTokenFont(text, radius, shape, badge);
          if (font === null) continue;
          expect(font).toBeGreaterThanOrEqual(BUBBLE_TOKEN_FONT.min);
          expect(font).toBeLessThanOrEqual(BUBBLE_TOKEN_FONT.max);
          const { halfWidth, halfHeight } = bubbleTokenBox(text, font);
          // Inside the stroke.
          if (shape === "circle")
            expect(Math.hypot(halfWidth, halfHeight)).toBeLessThan(radius - 1);
          // Clear of the !, ▶ or padlock badge on the upper right edge.
          if (badge) {
            const corner = badgeCircle({ x: 0, y: 0 }, radius);
            const dx = Math.max(0, corner.x - halfWidth);
            const dy = Math.max(0, -corner.y - halfHeight);
            expect(Math.hypot(dx, dy)).toBeGreaterThan(corner.r);
          }
        }
  // A larger bubble takes "14:00" with room to spare.
  expect(bubbleTokenFont("14:00", 26)).toBeGreaterThan(BUBBLE_TOKEN_FONT.min);
  // The mono estimate is no narrower than the measured sans fallback.
  expect(bubbleTokenBox("14:00", 10).halfWidth * 2).toBeGreaterThanOrEqual(
    labelWidth("14:00", 10) * 0.9,
  );
});

it("draws the token centred, with the outline as a progress ring", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(`${import.meta.dirname}/radar.css`, "utf8");
  document.head.append(style);
  const noop = () => {};
  const draw = (
    target: CanvasItem,
    text: string,
    kind: "done" | "progress",
  ) => {
    const bubble: Bubble = {
      item: target,
      point: { x: 0, y: 0 },
      radius: 20,
      scale: 1,
      ring: null,
      rollup: null,
      opensGoal: true,
    };
    return render(
      createElement(
        "svg",
        null,
        createElement(RadarBubble, {
          bubble,
          selected: false,
          live: true,
          now,
          labelScale: 1,
          compact: true,
          project: { color: "violet", code: "TG" },
          timeFormatter,
          token: { token: { kind, text }, font: 11 },
          onActivate: noop,
          onGesture: noop,
          onPriority: noop,
          onTooltip: noop,
        }),
      ),
    ).container;
  };
  const full = draw(zupaflow, "✓", "done");
  // "✓" is drawn as a check mark centred on the bubble.
  const check = full.querySelector(".radar-bubble-token")!;
  expect(check.getAttribute("data-glyph")).toBe("✓");
  expect(check.getAttribute("d")).toBe(checkPath(11));
  const ring = full.querySelector(".radar-progress-ring")!;
  expect(ring.getAttribute("data-full")).toBe("true");
  expect(ring.getAttribute("stroke-dasharray")).toBeNull();
  // No pill or separate track in the overview: the outline is the ring.
  expect(full.querySelector(".radar-child-count")).toBeNull();
  expect(full.querySelector(".radar-progress-track")).toBeNull();
  const partial = draw(third, "1/3", "progress");
  const token = partial.querySelector(".radar-bubble-token")!;
  expect(token.textContent).toBe("1/3");
  expect(token.getAttribute("text-anchor")).toBe("middle");
  expect(token.getAttribute("font-size")).toBe("11");
  const arc = partial.querySelector(".radar-progress-ring")!;
  expect(arc.getAttribute("stroke-dasharray")).toBe(`${1 / 3} 1`);
  expect(arc.getAttribute("data-project")).toBe("violet");
  expect(getComputedStyle(arc).fill).toBe("none");
  style.remove();
});

it("gives the smallest bubble that holds a token, so a shrunk one loses it", () => {
  // A fixed time in a 20 px bubble without a badge fits; the packer may shrink
  // that bubble to 0.77 of its size, 15.4 px, which no longer holds it.
  expect(bubbleTokenFont("14:00", 20, "circle", false)).not.toBeNull();
  expect(bubbleTokenFont("14:00", 15.4, "circle", false)).toBeNull();
  const radius = bubbleTokenRadius("14:00", "circle", false);
  expect(radius).toBeGreaterThan(15.4);
  expect(radius).toBeLessThanOrEqual(20);
  // Every larger bubble holds it, and one a search step smaller does not.
  for (let r = radius; r <= 40; r += 0.1)
    expect(bubbleTokenFont("14:00", r, "circle", false)).not.toBeNull();
  expect(bubbleTokenFont("14:00", radius - 0.25, "circle", false)).toBeNull();
  // A badge asks for no smaller bubble; a lone "✓" for a smaller one.
  expect(bubbleTokenRadius("14:00", "circle", true)).toBeGreaterThanOrEqual(
    radius,
  );
  expect(bubbleTokenRadius("✓", "circle", false)).toBeLessThan(radius);
});
