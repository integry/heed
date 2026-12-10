import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { expect, it } from "vitest";
import type { CanvasItem } from "@heedwork/core";
import { checkPath, RadarBubble, type Bubble } from "./RadarBubble";
import { badgeCircle } from "./radar-geometry";
import { itemLabelText } from "./radar-labels";
import {
  BUBBLE_TOKEN_FONT,
  bubbleToken,
  bubbleTokenBox,
  bubbleTokenFont,
  bubbleTokenMinFont,
  bubbleTokenRadius,
  fitBubbleToken,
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

it("picks at most one token: progress, ✓ when all done, else a time", () => {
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
  // A deadline reads "by 14:00" where that fits, else "14:00".
  expect(
    bubbleToken({ ...meeting, time_type: "deadline" }, timeFormatter),
  ).toEqual({ kind: "deadline", text: "14:00", wide: "by 14:00" });
  // A flexible item, or a time that does not parse, has none.
  expect(
    bubbleToken({ ...meeting, time_type: "flexible" }, timeFormatter),
  ).toBeNull();
  expect(bubbleToken({ ...meeting, time_at: null }, timeFormatter)).toBeNull();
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
  expect(bubbleTokenFont("by 14:00", 18)).toBeNull();
  expect(bubbleTokenFont("1/3", 8)).toBeNull();
  expect(bubbleTokenFont("✓", 9, "circle", false)).toBe(BUBBLE_TOKEN_FONT.min);
  for (const text of ["✓", "1/3", "14:00", "12/15", "by 14:00"])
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
          expect(font).toBeGreaterThanOrEqual(bubbleTokenMinFont(text));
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
  // A time may run a little smaller than a count, never below 9 px.
  expect(bubbleTokenMinFont("14:00")).toBe(BUBBLE_TOKEN_FONT.time);
  expect(bubbleTokenMinFont("by 14:00")).toBe(BUBBLE_TOKEN_FONT.time);
  expect(bubbleTokenMinFont("1/3")).toBe(BUBBLE_TOKEN_FONT.min);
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
  // A fixed time in a 16 px bubble without a badge fits; the packer may shrink
  // that bubble to 0.77 of its size, 12.3 px, which no longer holds it.
  expect(bubbleTokenFont("14:00", 16, "circle", false)).not.toBeNull();
  expect(bubbleTokenFont("14:00", 12.3, "circle", false)).toBeNull();
  const radius = bubbleTokenRadius("14:00", "circle", false);
  expect(radius).toBeGreaterThan(12.3);
  expect(radius).toBeLessThanOrEqual(16);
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

it("fits a time in the mid-size bubbles that hold a count", () => {
  // At 1400×990 Today's mid-size bubbles are 15.5–18 px. "Set up hosted propr
  // for Katja" (fixed, 14:00, no sub-items) drew an empty circle there with
  // "14:00" on its sub-line, while "1/3" went inside the same size: the time
  // was sized as mono, 0.6 em a glyph, though its colon is far narrower.
  for (const badge of [false, true]) {
    expect(bubbleTokenRadius("1/3", "circle", badge)).toBeLessThanOrEqual(15.5);
    expect(bubbleTokenRadius("14:00", "circle", badge)).toBeLessThanOrEqual(
      15.5,
    );
  }
  // The estimate still covers the drawn face: Hanken Grotesk semibold with
  // tabular digits, measured in Chromium at 2.48 em for "14:00", 1.54 em for
  // "1/3" and 3.83 em for "by 14:00".
  for (const [text, em] of [
    ["14:00", 2.48],
    ["1/3", 1.54],
    ["by 14:00", 3.83],
  ] as const)
    expect(bubbleTokenBox(text, 10).halfWidth * 2, text).toBeGreaterThanOrEqual(
      em * 10,
    );
  const css = readFileSync(`${import.meta.dirname}/radar.css`, "utf8");
  expect(css).toMatch(/\.radar-bubble-token \{[^}]*font-family: var\(--body\)/);

  // Both a fixed time and a deadline go inside and leave the sub-line; a
  // deadline reads "by 14:00" where that fits, else "14:00".
  const deadline = { ...meeting, time_type: "deadline" as const };
  for (const target of [meeting, deadline]) {
    const token = bubbleToken(target, timeFormatter)!;
    expect(fitBubbleToken(token, 15.5, "circle", false)?.text).toBe("14:00");
    expect(radarSubLine(target, timeFormatter, { inside: true })).toBe(
      undefined,
    );
  }
  expect(radarSubLine(deadline, timeFormatter)).toBe("due 14:00");
  const token = bubbleToken(deadline, timeFormatter)!;
  expect(fitBubbleToken(token, 24, "circle", false)?.text).toBe("by 14:00");
  expect(fitBubbleToken(token, 12, "circle", false)).toBeNull();
});
