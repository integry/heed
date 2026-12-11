import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { RadarBubbleLabel, type Bubble } from "./RadarBubble";
import { CENTER, radarViewport, sliceMiddle } from "./radar-geometry";
import { fitToday } from "./radar-zoom";
import { bandBounds } from "./radar-geometry";
import {
  clipRimName,
  fitRadarLabel,
  fitRimNames,
  highlightedLabelText,
  ITEM_LABEL,
  itemLabelText,
  itemLabelVariants,
  minimumLabelText,
  isLabelStub,
  MIN_LABEL_CHARS,
  MIN_MINI_LABEL_CHARS,
  miniLabelText,
  radarRimViewport,
  RIM_LABEL,
  rimBadgeWidth,
  pinRimLabels,
  rimLabelPlace,
  RIM_PIN_MARGIN,
  RIM_PIN_PAD,
  wrapWords,
} from "./radar-labels";
import { RADAR_RADIUS } from "./radar-geometry";
import { goal } from "./workspace-fixtures";

const measure = (text: string, size: number) => text.length * size * 0.6;

it("shrinks and wraps labels within the circle's outline", () => {
  expect(fitRadarLabel("Deploy", "circle", 22, measure)).toMatchObject({
    fontSize: 10,
    lines: ["Deploy"],
  });
  expect(fitRadarLabel("Ship beta", "circle", 22, measure)).toMatchObject({
    fontSize: 11,
    lines: ["Ship", "beta"],
  });
  expect(fitRadarLabel("Deploy", "diamond", 14, measure)).toBeUndefined();
});

it("uses the short title when supplied and gives only overflow a pill", () => {
  const title =
    "Review the payment reconciliation report with the operations team";
  const bubble: Bubble = {
    item: { ...goal, title, short_title: "Pay" },
    point: CENTER,
    radius: 25,
    scale: 1,
    ring: null,
    rollup: null,
    opensGoal: false,
  };
  const label = (bubble: Bubble, scale = 1) =>
    createElement(
      "svg",
      null,
      createElement(RadarBubbleLabel, {
        bubble,
        shape: "circle",
        scale,
        measure,
      }),
    );
  const { container, rerender } = render(label(bubble));
  const rendered = () => container.querySelector(".radar-bubble-label")!;
  expect(rendered().textContent).toBe("Pay");
  expect(rendered().hasAttribute("data-backed")).toBe(false);

  rerender(label({ ...bubble, item: { ...bubble.item, short_title: null } }));
  expect(rendered().textContent).toBe(title);
  expect(rendered().hasAttribute("data-backed")).toBe(true);

  rerender(label(bubble, 0.3));
  expect(rendered().hasAttribute("data-backed")).toBe(true);
});

it("wraps titles on word boundaries and ends a cut title with an ellipsis", () => {
  // 0.6 em a character at 10 px: 6 px, so a 100 px line holds 16 characters.
  const wrap = (title: string, lines: number, width = 100) =>
    wrapWords(title, width, lines, 10, measure);
  expect(wrap("Approve Goforex launch copy", 2)).toEqual([
    "Approve Goforex",
    "launch copy",
  ]);
  expect(wrap("Fix login", 2)).toEqual(["Fix login"]);
  // Too long for two lines: whole words go from the end, then "…".
  const cut = wrap("Stripe webhook signing secret rotation for staging", 2);
  expect(cut).toEqual(["Stripe webhook", "signing secret…"]);
  // Never a word cut in two: every word shown is a whole word of the title.
  const words = new Set(
    "Stripe webhook signing secret rotation for staging".split(" "),
  );
  for (const line of cut)
    for (const word of line.replace("…", "").split(" "))
      expect(words.has(word)).toBe(true);
  // Dropping words makes room for the ellipsis on the last line.
  expect(wrap("Broker comparison tables", 1)).toEqual(["Broker…"]);
  // A word wider than the line is dropped whole, never cut, so every line
  // stays within the width; a title that starts with one shows only "…".
  expect(wrap("Internationalisation", 1)).toEqual(["…"]);
  expect(wrap("Internationalisation of everything", 1)).toEqual(["…"]);
  expect(wrap("Internationalisation of everything", 2)).toEqual(["…"]);
  expect(wrap("Fix Internationalisation of everything", 2)).toEqual(["Fix…"]);
  // A cut never ends on a joining word or sign.
  expect(wrap("Ship the Internationalisation", 1)).toEqual(["Ship…"]);
  // 16 characters fit: "Client repo &…" and "Add pagination to…" would.
  expect(wrap("Client repo & infrastructure", 1)).toEqual(["Client repo…"]);
  expect(wrap("Add pagination to history", 1, 114)).toEqual([
    "Add pagination…",
  ]);
  for (const title of [
    "Internationalisation",
    "Internationalisation of everything",
    "Fix Internationalisation of everything",
    "Ship the Internationalisation",
  ])
    for (const lines of [1, 2, 3])
      for (const line of wrap(title, lines))
        expect(measure(line, 10)).toBeLessThanOrEqual(100);
});

it("sizes Today labels for two lines and a mono sub-line, and outer ones for one", () => {
  const today = itemLabelText(
    "Stripe webhook signing secret rotation",
    "today",
    "1/3 · 14:00",
    measure,
  );
  expect(today.lines).toHaveLength(2);
  expect(today.sub).toBe("1/3 · 14:00");
  expect(today.height).toBe(2 * ITEM_LABEL.today.line + ITEM_LABEL.sub.line);
  expect(today.width).toBeLessThanOrEqual(ITEM_LABEL.today.width);
  const outer = itemLabelText(
    "Stripe webhook signing secret rotation",
    "outer",
    undefined,
    measure,
  );
  expect(outer.lines).toHaveLength(1);
  expect(outer.lines[0]).toMatch(/…$/);
  expect(outer.height).toBe(ITEM_LABEL.outer.line);
  const selected = itemLabelText(
    "Stripe webhook signing secret rotation for the staging and production environments",
    "selected",
    undefined,
    measure,
  );
  expect(selected.lines).toHaveLength(3);
});

it("places project labels outside the circle on a leader, reading outward", () => {
  for (const angle of [-Math.PI / 2, 0, 1, Math.PI, 2.5, Math.PI / 2]) {
    const place = rimLabelPlace(angle, 120, 1);
    const [start, elbow, end] = place.leader;
    expect(Math.hypot(start.x - CENTER.x, start.y - CENTER.y)).toBeCloseTo(
      RADAR_RADIUS + 3,
    );
    expect(elbow.y).toBe(end.y);
    // The label box clears the circle completely.
    const nearestX = Math.max(place.x, Math.min(CENTER.x, place.x + 120));
    const nearestY = Math.max(place.y - 9, Math.min(CENTER.y, place.y + 9));
    expect(
      Math.hypot(nearestX - CENTER.x, nearestY - CENTER.y),
    ).toBeGreaterThan(RADAR_RADIUS);
    // On the right it starts after the leader; on the left it ends before it.
    if (place.right) expect(place.x).toBeGreaterThan(end.x);
    else expect(place.x + 120).toBeLessThan(end.x);
  }
});

it("centres the view on the drawing's whole bounding box, labels included", () => {
  const plain = radarRimViewport(800, 600);
  // A wide label on the right moves the globe left and makes it smaller.
  const wide = radarRimViewport(800, 600, [{ angle: 0, width: 200 }]);
  expect(wide.scale).toBeLessThanOrEqual(plain.scale);
  expect(wide.x + wide.width / 2).toBeGreaterThan(CENTER.x);
  const place = rimLabelPlace(0, 200, wide.scale);
  const left = CENTER.x - RADAR_RADIUS;
  const right = place.x + 200 / wide.scale;
  // Equal margins on both sides of the drawing.
  expect(left - wide.x).toBeCloseTo(wide.x + wide.width - right);
});

it("offers labels as wrapped, then on one line, then cut short at a word", () => {
  const title = "Prepare the quarterly investor update deck";
  const variants = itemLabelVariants(title, "today", "14:00", measure);
  const { full, short, tight } = variants as Required<typeof variants>;
  expect(full.lines).toHaveLength(2);
  expect(short.lines).toHaveLength(1);
  expect(tight.lines).toHaveLength(1);
  for (const { lines, width } of [full, short, tight]) {
    expect(lines[lines.length - 1].endsWith("…")).toBe(true);
    // Every cut lands on a word boundary.
    for (const line of lines)
      expect(title.split(" ")).toEqual(
        expect.arrayContaining(line.replace(/…$/, "").split(" ")),
      );
    expect(width).toBeLessThanOrEqual(ITEM_LABEL.today.width);
  }
  expect(tight.width).toBeLessThanOrEqual(ITEM_LABEL.tight);
  // The sub-line counts toward the box both ways.
  expect(full.height).toBe(2 * ITEM_LABEL.today.line + ITEM_LABEL.sub.line);
  expect(short.height).toBe(ITEM_LABEL.today.line + ITEM_LABEL.sub.line);
});

it("never cuts a label down to a bare ellipsis", () => {
  // "Reconciliation" alone is wider than the narrow line.
  const { short, tight } = itemLabelVariants(
    "Reconciliation of ledger batches",
    "today",
    undefined,
    measure,
  );
  expect(short).toBeDefined();
  expect(short!.lines).toEqual(["Reconciliation…"]);
  expect(tight).toEqual(short);
});

it("keeps at least 12 characters in an outer label, cut after a whole word", () => {
  expect(MIN_LABEL_CHARS).toBe(12);
  expect(isLabelStub(["Add…"])).toBe(true);
  expect(isLabelStub(["Add the bill…"])).toBe(false);
  expect(isLabelStub(["Add the bil…"])).toBe(true);
  // A whole title is never a stub, however short.
  expect(isLabelStub(["Ship"])).toBe(false);
  expect(itemLabelVariants("Ship", "outer", undefined, measure)).toMatchObject({
    full: { lines: ["Ship"] },
    tight: { lines: ["Ship"] },
  });
  // The narrow cut would be "Add the…": it gives way to the one-line cut.
  const kept = itemLabelVariants(
    "Add the invoice reminders",
    "outer",
    undefined,
    measure,
  );
  expect(kept.short?.lines).toEqual(["Add the invoice…"]);
  expect(kept.tight).toEqual(kept.short);
  // Only the last try before the dot goes without, `mini`, is shorter.
  for (const variant of ["full", "short", "tight"] as const)
    expect(isLabelStub(kept[variant]!.lines)).toBe(false);
  // Only "Add…" would fit the line: the label is the shortest readable cut
  // instead, a little wider than the line, never a stub and never none.
  const minimum = itemLabelVariants(
    "Add reconciliation checks",
    "outer",
    undefined,
    measure,
  );
  for (const variant of ["full", "short", "tight"] as const)
    expect(minimum[variant]?.lines).toEqual(["Add reconciliation…"]);
  expect(minimum.full!.width).toBeGreaterThan(ITEM_LABEL.outer.width);
  expect(minimum.full!.width).toBe(
    Math.ceil(measure("Add reconciliation…", ITEM_LABEL.outer.font)),
  );
  // It never ends on a joining word: "Fix pricing &…" keeps going.
  expect(
    minimumLabelText("Fix pricing & refunds for partners", "outer", measure)
      .lines,
  ).toEqual(["Fix pricing & refunds…"]);
  // A short title stays whole.
  expect(minimumLabelText("Ship it", "outer", measure).lines).toEqual([
    "Ship it",
  ]);
  // Today labels wrap to two lines and keep their variants.
  expect(
    Object.keys(
      itemLabelVariants(
        "Add reconciliation checks",
        "today",
        undefined,
        measure,
      ),
    ),
  ).toEqual(["full", "short", "tight"]);
});

it("tries an outer label cut to about 8 characters before it goes", () => {
  expect(MIN_MINI_LABEL_CHARS).toBe(8);
  // A whole word where that keeps 8 to 12 characters.
  expect(miniLabelText("Twitter publish", "outer", measure).lines).toEqual([
    "Twitter…",
  ]);
  expect(
    miniLabelText("Backtest the strategy", "outer", measure).lines,
  ).toEqual(["Backtest…"]);
  // Never ending on a joining word: a little of the next word instead.
  expect(
    miniLabelText("Add the invoice reminders", "outer", measure).lines,
  ).toEqual(["Add the in…"]);
  // Otherwise cut after 8 characters, never ending on a space or sign.
  expect(
    miniLabelText("Post propr.dev launch notes", "outer", measure).lines,
  ).toEqual(["Post pro…"]);
  expect(
    miniLabelText("Logo, favicon & branding", "outer", measure).lines,
  ).toEqual(["Logo, fa…"]);
  // A short title stays whole.
  expect(miniLabelText("Ship it", "outer", measure).lines).toEqual(["Ship it"]);
  // It is offered as `mini`, narrower than the other cuts, and only outside
  // Today and the focused band.
  const variants = itemLabelVariants(
    "Post propr.dev launch notes",
    "outer",
    undefined,
    measure,
  );
  expect(variants.mini?.lines).toEqual(["Post pro…"]);
  expect(variants.mini!.width).toBeLessThan(variants.tight!.width);
  expect(
    itemLabelVariants(
      "Post propr.dev launch notes",
      "today",
      undefined,
      measure,
    ).mini,
  ).toBeUndefined();
  expect(
    itemLabelVariants("Ship it", "outer", undefined, measure).mini,
  ).toBeUndefined();
});

it("gives a highlighted outer item a readable label", () => {
  const title = "Add reconciliation checks";
  const text = highlightedLabelText(title, "outer", undefined, measure);
  expect(text.kind).toBe("outer");
  expect(text.lines).toEqual(["Add reconciliation…"]);
  expect(isLabelStub(text.lines)).toBe(false);
  // A title that fits keeps its narrowest whole line.
  expect(
    highlightedLabelText("Ship it", "outer", undefined, measure).lines,
  ).toEqual(["Ship it"]);
});

it("measures the bold selected label wider than the plain one", () => {
  const plain = itemLabelText("Ship it", "today", undefined, measure, 3, 160);
  const selected = itemLabelText("Ship it", "selected", undefined, measure);
  expect(selected.width).toBeGreaterThan(plain.width);
  for (const line of selected.lines)
    expect(measure(line, ITEM_LABEL.selected.font) * 1.07).toBeLessThanOrEqual(
      ITEM_LABEL.selected.width,
    );
});

// The radar's drawing area in a 1280×760 window, measured in Chromium.
const DESKTOP_CHART = { width: 818, height: 426 };
const longNames = [
  "Zupaflowbase",
  "Goforexchart",
  "Heedwork web",
  "Inbox",
  "MCP testing",
  "Propr cloud",
  "Tradinggames",
];

function rimSpecs(names: readonly string[], turn = 0) {
  const fixed = rimBadgeWidth("ZU") + 2 * RIM_LABEL.spacing + 3 * 12 * 0.6;
  return names.map((name, sector) => ({
    name,
    fixed,
    angle: sliceMiddle(sector, names.length) + turn,
  }));
}

it.each([0, Math.PI / 7, Math.PI / 3])(
  "keeps project names of up to 12 characters whole at 1280×760 (turn %f)",
  (turn) => {
    const specs = rimSpecs(longNames, turn);
    const names = fitRimNames(
      DESKTOP_CHART.width,
      DESKTOP_CHART.height,
      specs,
      measure,
    );
    expect(names).toEqual(longNames);
    // The globe gives way only a little to make room for them.
    const widths = specs.map(({ angle, fixed }, index) => ({
      angle,
      width: Math.ceil(fixed + measure(names[index], RIM_LABEL.font)),
    }));
    const view = radarRimViewport(
      DESKTOP_CHART.width,
      DESKTOP_CHART.height,
      widths,
    );
    const bare = radarRimViewport(DESKTOP_CHART.width, DESKTOP_CHART.height);
    expect(view.scale).toBeGreaterThan(bare.scale * 0.7);
    // Every label stays inside the view.
    for (const { angle, width } of widths) {
      const place = rimLabelPlace(angle, width, view.scale);
      expect(place.x).toBeGreaterThanOrEqual(view.x);
      expect(place.x + width / view.scale).toBeLessThanOrEqual(
        view.x + view.width + 0.01,
      );
    }
  },
);

it("cuts only the names that do not fit a truly narrow view, by angle", () => {
  const specs = rimSpecs(longNames);
  const names = fitRimNames(300, 420, specs, measure);
  expect(names.some((name) => name.endsWith("…"))).toBe(true);
  // A label near the top or bottom starts near the middle and keeps more of
  // its name than one level with the globe's centre.
  const lift = specs.map(({ angle }) => Math.abs(Math.sin(angle)));
  const vertical = lift.indexOf(Math.max(...lift));
  const level = lift.indexOf(Math.min(...lift));
  expect(names[vertical].length).toBeGreaterThan(names[level].length);
});

it("clips a rim name at a character and ends it with an ellipsis", () => {
  expect(clipRimName("Goforexchart", 200, measure)).toBe("Goforexchart");
  const cut = clipRimName("Goforexchart", 60, measure);
  expect(cut).toMatch(/^Gofo.*…$/);
  expect(measure(cut, RIM_LABEL.font)).toBeLessThanOrEqual(60);
});

it("balances a wrapped title and offers a long line on two narrow ones", () => {
  // Two lines as narrow as they go, never one long and one short.
  const { full } = itemLabelVariants(
    "Twitter publish release notes",
    "today",
    undefined,
    measure,
  );
  expect(full?.lines).toEqual(["Twitter publish", "release notes"]);
  expect(full!.width).toBeLessThan(ITEM_LABEL.today.width);
  // Up to two lines of about 22 characters each hold these whole.
  for (const title of [
    "Twitter publish release notes",
    "add google analytics",
    "trading game + zupaflow integration",
  ])
    expect(
      itemLabelVariants(title, "today", undefined, measure).full?.lines.join(
        " ",
      ),
    ).toBe(title);
  // A long one-line title may also go on two narrower lines, whole.
  const long = itemLabelVariants(
    "add google analytics",
    "today",
    undefined,
    measure,
  );
  expect(long.full?.lines).toEqual(["add google analytics"]);
  expect(long.narrow?.lines).toEqual(["add google", "analytics"]);
  expect(long.narrow!.width).toBeLessThan(long.full!.width);
  // So may a short title the radar uses for a long one.
  expect(
    itemLabelVariants("Client repo & builds", "today", undefined, measure)
      .narrow?.lines,
  ).toEqual(["Client repo", "& builds"]);
  // A short one stays on one line only.
  expect(
    itemLabelVariants("Ship the page", "today", undefined, measure).narrow,
  ).toBeUndefined();
});

describe("rim labels zoomed into Today", () => {
  // The live windows: 2113×1339 and 1400×850 CSS px (radar panel sizes).
  for (const [width, height] of [
    [1380, 1180],
    [900, 700],
  ] as const) {
    it(`pins every label whole inside a ${width}×${height} view`, () => {
      const viewport = radarViewport(width, height, false);
      const zoom = fitToday(bandBounds("today").outer, viewport);
      const sectors = 7;
      const weights = Array.from({ length: sectors }, () => 1 / sectors);
      const labels = Array.from({ length: sectors }, (_, sector) => ({
        id: `p${sector}`,
        angle: sliceMiddle(sector, sectors, weights),
        // "solv.chat · 1" and longer names.
        width: 110 + sector * 12,
      }));
      const pins = pinRimLabels(labels, zoom, viewport, viewport.scale);
      // Zoomed in, the rim is far off screen: every label is pinned.
      expect([...pins.keys()].sort()).toEqual(labels.map(({ id }) => id));
      const margin = RIM_PIN_MARGIN / viewport.scale - 1e-6;
      const half = RIM_LABEL.badgeHeight / 2 / viewport.scale;
      const boxes = labels.map(({ id, width: pixels, angle }) => {
        const pin = pins.get(id)!;
        const box = {
          left: pin.x,
          right: pin.x + pixels / viewport.scale,
          top: pin.y - half,
          bottom: pin.y + half,
        };
        // Badge and name whole, inside the view's edge.
        expect(box.left).toBeGreaterThanOrEqual(viewport.x + margin);
        expect(box.right).toBeLessThanOrEqual(
          viewport.x + viewport.width - margin,
        );
        expect(box.top).toBeGreaterThanOrEqual(viewport.y + margin);
        expect(box.bottom).toBeLessThanOrEqual(
          viewport.y + viewport.height - margin,
        );
        // Along its slice's direction from the globe's centre.
        const center = {
          x: zoom.k * CENTER.x + zoom.x,
          y: zoom.k * CENTER.y + zoom.y,
        };
        const middle = {
          x: (box.left + box.right) / 2 - center.x,
          y: (box.top + box.bottom) / 2 - center.y,
        };
        expect(
          middle.x * Math.cos(angle) + middle.y * Math.sin(angle),
        ).toBeGreaterThan(0);
        return box;
      });
      // No label covers another.
      for (const [index, a] of boxes.entries())
        for (const b of boxes.slice(index + 1))
          expect(
            a.right <= b.left ||
              b.right <= a.left ||
              a.bottom <= b.top ||
              b.bottom <= a.top,
          ).toBe(true);
    });
  }

  for (const [width, height] of [
    [1380, 1180],
    [900, 700],
  ] as const)
    it(`links every pinned tag to its slice by a leader (${width}×${height})`, () => {
      // Live 0.4.47: "solv.chat · 1" floated in the top-left corner with no
      // link to its wedge.
      const viewport = radarViewport(width, height, false);
      const zoom = fitToday(bandBounds("today").outer, viewport);
      const sectors = 7;
      const weights = Array.from({ length: sectors }, () => 1 / sectors);
      const labels = Array.from({ length: sectors }, (_, sector) => ({
        id: `p${sector}`,
        angle: sliceMiddle(sector, sectors, weights),
        width: 110 + sector * 12,
      }));
      const pins = pinRimLabels(labels, zoom, viewport, viewport.scale);
      const center = {
        x: zoom.k * CENTER.x + zoom.x,
        y: zoom.k * CENTER.y + zoom.y,
      };
      const pad = (RIM_PIN_PAD + RIM_LABEL.gap / 2) / viewport.scale;
      const half = RIM_LABEL.badgeHeight / 2 / viewport.scale;
      for (const { id, angle, width: pixels } of labels) {
        const pin = pins.get(id)!;
        expect(pin.leader, id).toBeDefined();
        const [from, to] = pin.leader!;
        // It leaves the middle of the slice, inside the view and the circle...
        const along = {
          x: from.x - center.x,
          y: from.y - center.y,
        };
        expect(
          Math.abs(along.x * Math.sin(angle) - along.y * Math.cos(angle)),
        ).toBeLessThan(1e-6);
        expect(
          along.x * Math.cos(angle) + along.y * Math.sin(angle),
        ).toBeGreaterThanOrEqual(0);
        expect(Math.hypot(along.x, along.y)).toBeLessThanOrEqual(
          zoom.k * RADAR_RADIUS + 1e-6,
        );
        for (const point of [from, to]) {
          expect(point.x).toBeGreaterThanOrEqual(viewport.x);
          expect(point.x).toBeLessThanOrEqual(viewport.x + viewport.width);
          expect(point.y).toBeGreaterThanOrEqual(viewport.y);
          expect(point.y).toBeLessThanOrEqual(viewport.y + viewport.height);
        }
        // ...and ends on the tag's backdrop, outside its badge and name.
        const box = {
          left: pin.x - pad,
          right: pin.x + pixels / viewport.scale + pad,
          top: pin.y - half - pad,
          bottom: pin.y + half + pad,
        };
        expect(to.x).toBeGreaterThanOrEqual(box.left - 1e-6);
        expect(to.x).toBeLessThanOrEqual(box.right + 1e-6);
        expect(to.y).toBeGreaterThanOrEqual(box.top - 1e-6);
        expect(to.y).toBeLessThanOrEqual(box.bottom + 1e-6);
        expect(
          Math.min(
            Math.abs(to.x - box.left),
            Math.abs(to.x - box.right),
            Math.abs(to.y - box.top),
            Math.abs(to.y - box.bottom),
          ),
        ).toBeLessThan(1e-6);
        expect(
          Math.hypot(to.x - from.x, to.y - from.y) * viewport.scale,
        ).toBeGreaterThanOrEqual(4);
      }
    });

  it("leaves labels in place at rest and when the centre is off screen", () => {
    const viewport = radarViewport(900, 700, false);
    const labels = [{ id: "a", angle: -2.5, width: 110 }];
    expect(
      pinRimLabels(labels, { k: 1, x: 0, y: 0 }, viewport, viewport.scale).size,
    ).toBe(0);
    expect(
      pinRimLabels(
        labels,
        { k: 4, x: -4 * CENTER.x + viewport.x, y: 0 },
        viewport,
        viewport.scale,
      ).size,
    ).toBe(0);
  });
});
