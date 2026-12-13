import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { expect, it } from "vitest";
import { rollUpRing, type CanvasItem } from "@heedwork/core";
import {
  RadarBubble,
  RadarResize,
  rollUpBadge,
  stateBadge,
  type Bubble,
} from "./RadarBubble";
import { goal } from "./workspace-fixtures";

const now = Date.parse("2024-04-03T12:00:00Z");
const parent: CanvasItem = { ...goal, progress: { done: 0, total: 3 } };
const child = (id: string, extra: Partial<CanvasItem>): CanvasItem => ({
  ...goal,
  id,
  parent_id: parent.id,
  depth: 2,
  progress: { done: 0, total: 0 },
  ...extra,
});
const reopened = child("reopened", { reopen_count: 1 });
const blocked = child("blocked", { status: "blocked" });
const working = child("working", {
  status: "active",
  last_heartbeat_at: "2024-04-03T11:59:00Z",
});
const handoff = child("handoff", { handoff: 1 });

it("keeps a blocked or working descendant's badge beside a reopened one", () => {
  const items = [parent, reopened, blocked];
  // The roll-up ring still ranks reopened first for its other consumers.
  expect(rollUpRing(parent, items, [], now)).toBe("reopened");
  expect(rollUpBadge(parent, items, now)).toBe("blocked");
  expect(stateBadge(parent, null, rollUpBadge(parent, items, now), now)).toBe(
    "blocked",
  );
  expect(rollUpBadge(parent, [parent, reopened, working], now)).toBe("working");
  expect(rollUpBadge(parent, [parent, reopened], now)).toBeNull();
});

it("ranks needs, then blocked, then working, through grandchildren", () => {
  const grandchild = child("grand", { parent_id: blocked.id, handoff: 1 });
  expect(rollUpBadge(parent, [parent, working, blocked], now)).toBe("blocked");
  expect(rollUpBadge(parent, [parent, working, blocked, handoff], now)).toBe(
    "needs",
  );
  expect(rollUpBadge(parent, [parent, working, blocked, grandchild], now)).toBe(
    "needs",
  );
  // The parent's own state wins over its descendants'.
  expect(
    stateBadge({ ...parent, status: "blocked" }, "blocked", "needs", now),
  ).toBe("blocked");
});

it("draws the selection as a clean ring under the corner badge, with no dot on it", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(`${import.meta.dirname}/radar.css`, "utf8");
  document.head.append(style);
  const item: CanvasItem = { ...goal, handoff: 1, priority: 8 };
  const bubble: Bubble = {
    item,
    point: { x: 100, y: 100 },
    radius: 20,
    scale: 1,
    ring: "handoff",
    rollup: null,
    opensGoal: false,
  };
  const noop = () => {};
  const { container } = render(
    createElement(
      "svg",
      null,
      createElement(RadarBubble, {
        bubble,
        selected: true,
        live: true,
        now,
        labelScale: 1,
        compact: true,
        timeFormatter: new Intl.DateTimeFormat("en-GB"),
        onActivate: noop,
        onGesture: noop,
        onPriority: noop,
        onTooltip: noop,
      }),
      createElement(RadarResize, {
        bubble,
        screenScale: 0.5,
        onGesture: noop,
        onPriority: noop,
      }),
    ),
  );
  const node = container.querySelector(".radar-node")!;
  // The gap in the card colour, then the dark ring, then the bubble, and the
  // "!" badge last, over the ring.
  const parts = [...node.querySelectorAll(".radar-bubble > :not(title)")].map(
    (child) => child.getAttribute("class"),
  );
  expect(parts).toEqual([
    "radar-selection-gap",
    "radar-selection",
    "radar-disc",
    "radar-state-badge",
  ]);
  for (const ring of node.querySelectorAll(
    ".radar-selection, .radar-selection-gap",
  )) {
    expect(ring.tagName).toBe("circle");
    expect(getComputedStyle(ring).fill).toBe("none");
  }
  // The resize handle on the ring at the lower right shows only while it is
  // pointed at or focused: at rest the ring carries no dot.
  expect(
    Number(container.querySelector(".radar-resize circle")!.getAttribute("r")) *
      2 *
      0.5,
  ).toBeGreaterThanOrEqual(24);
  const handle = container.querySelector(".radar-resize .radar-handle")!;
  expect(getComputedStyle(handle).opacity).toBe("0");
  style.remove();
});
