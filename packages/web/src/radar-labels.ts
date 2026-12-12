import {
  workspaceInstant,
  type CanvasItem,
  type ItemShape,
} from "@heedwork/core";
import { useLayoutEffect, useState } from "react";
import {
  CENTER,
  labelWidth,
  RADAR_LABEL_FONT,
  RADAR_RADIUS,
  type Point,
} from "./radar-geometry";
import { projectBadgeWidth } from "./project-logo";
import { shapeContains } from "./radar-shapes";

export const RADAR_LABEL_WIDTH = 132;
export const RADAR_LABEL_HEIGHT = 30;

/** Project labels outside the circle, in CSS pixels. */
export const RIM_LABEL = {
  /** The leader starts this far outside the circle... */
  leaderStart: 3,
  /** ...runs out to here... */
  leaderEnd: 22,
  /** ...and turns horizontal for this long. */
  leaderFlat: 10,
  /** Between the leader and the label. */
  gap: 6,
  /** Between the badge, the name and the count. */
  spacing: 6,
  font: 14.5,
  countFont: 12,
  badgeHeight: 18,
  /** Longer names end in an ellipsis. */
  nameWidth: 170,
} as const;
/** Space kept around the drawing, labels included. */
const FRAME_MARGIN = 14;
/** The globe keeps at least this share of the view's shorter side. */
export const MIN_GLOBE_SHARE = 0.55;

/**
 * The width of a rim badge, the same pill as in the lists (see
 * `projectBadgeWidth`), so the name follows it with the badge's gap.
 */
export function rimBadgeWidth(code: string, logo?: string | null) {
  return projectBadgeWidth(code, logo);
}

/** A project label's angle on screen (radians) and its width in CSS pixels. */
export type RimLabelBox = { angle: number; width: number };

/**
 * Where a project label sits for a scale (CSS pixels per scene unit), in scene
 * units: its leader line, and the left of its box, centred on `y`. Labels on
 * the right read outward from the leader, and those on the left end at it.
 */
export function rimLabelPlace(angle: number, width: number, scale: number) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const right = cos >= -0.05;
  const at = (pixels: number) => RADAR_RADIUS + pixels / scale;
  const start = {
    x: CENTER.x + at(RIM_LABEL.leaderStart) * cos,
    y: CENTER.y + at(RIM_LABEL.leaderStart) * sin,
  };
  const elbow = {
    x: CENTER.x + at(RIM_LABEL.leaderEnd) * cos,
    y: CENTER.y + at(RIM_LABEL.leaderEnd) * sin,
  };
  const end = {
    x: elbow.x + ((right ? 1 : -1) * RIM_LABEL.leaderFlat) / scale,
    y: elbow.y,
  };
  const left = right
    ? end.x + RIM_LABEL.gap / scale
    : end.x - (RIM_LABEL.gap + width) / scale;
  return { right, leader: [start, elbow, end], x: left, y: elbow.y };
}

/** How far a pinned rim label keeps from the view's edge, in CSS pixels. */
export const RIM_PIN_MARGIN = 8;
/** Between two rim labels pinned to the same edge, in CSS pixels. */
const RIM_PIN_GAP = 12;

/** A rim label pinned inside the view: its box's left and middle. */
export type RimPin = { x: number; y: number };

/** A pinned tag's backdrop reaches this far past its box, in CSS pixels. */
export const RIM_PIN_PAD = 4;

/**
 * Where rim labels go in a magnified view whose globe centre is on screen:
 * each label that would fall even partly outside the view is pinned just
 * inside the view's edge, where its slice's middle direction from the centre
 * leaves the view, badge and name whole. Labels pinned to one edge are spread
 * along it so none covers another. `zoom` maps globe scene units to the
 * view's scene units, `view` is the visible area in the latter and `scale` is
 * CSS pixels per view unit. Returns the pinned labels by ID, in view units;
 * labels left where they are, and every label when the globe centre is off
 * screen (its slices' directions then say nothing), are absent.
 */
export function pinRimLabels(
  labels: readonly (RimLabelBox & { id: string })[],
  zoom: { k: number; x: number; y: number },
  view: { x: number; y: number; width: number; height: number },
  scale: number,
): Map<string, RimPin> {
  const pins = new Map<string, RimPin>();
  if (zoom.k <= 1) return pins;
  const margin = RIM_PIN_MARGIN / scale;
  const height = RIM_LABEL.badgeHeight / scale;
  const gap = RIM_PIN_GAP / scale;
  const minX = view.x + margin;
  const maxX = view.x + view.width - margin;
  const minY = view.y + margin;
  const maxY = view.y + view.height - margin;
  const center = {
    x: zoom.k * CENTER.x + zoom.x,
    y: zoom.k * CENTER.y + zoom.y,
  };
  if (center.x < minX || center.x > maxX || center.y < minY || center.y > maxY)
    return pins;
  type Pinned = {
    id: string;
    width: number;
    edge: "left" | "right" | "top" | "bottom";
    x: number;
    y: number;
  };
  const pinned: Pinned[] = [];
  for (const { id, angle, width: pixels } of labels) {
    const width = pixels / scale;
    const place = rimLabelPlace(angle, pixels, scale * zoom.k);
    const left = zoom.k * place.x + zoom.x;
    const middle = zoom.k * place.y + zoom.y;
    if (
      left >= minX &&
      left + width <= maxX &&
      middle - height / 2 >= minY &&
      middle + height / 2 <= maxY
    )
      continue;
    // The box's centre runs out along the slice's direction until the box
    // meets the view's edge.
    const half = { x: width / 2, y: height / 2 };
    const lowX = Math.min(minX + half.x, (minX + maxX) / 2);
    const highX = Math.max(maxX - half.x, (minX + maxX) / 2);
    const lowY = minY + half.y;
    const highY = maxY - half.y;
    const from = {
      x: Math.min(highX, Math.max(lowX, center.x)),
      y: Math.min(highY, Math.max(lowY, center.y)),
    };
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const tx =
      cos > 1e-9
        ? (highX - from.x) / cos
        : cos < -1e-9
          ? (lowX - from.x) / cos
          : Infinity;
    const ty =
      sin > 1e-9
        ? (highY - from.y) / sin
        : sin < -1e-9
          ? (lowY - from.y) / sin
          : Infinity;
    const t = Math.max(0, Math.min(tx, ty));
    const x = from.x + t * cos;
    const y = from.y + t * sin;
    const edge =
      tx <= ty ? (cos > 0 ? "right" : "left") : sin > 0 ? "bottom" : "top";
    pinned.push({ id, width, edge, x, y });
  }
  // Spread labels sharing an edge along it, then back inside the view.
  const spread = (
    row: Pinned[],
    axis: "x" | "y",
    size: (label: Pinned) => number,
    low: number,
    high: number,
  ) => {
    row.sort((a, b) => a[axis] - b[axis]);
    for (let index = 1; index < row.length; index++) {
      const before = row[index - 1];
      const least = before[axis] + (size(before) + size(row[index])) / 2 + gap;
      row[index][axis] = Math.max(row[index][axis], least);
    }
    for (let index = row.length - 1; index >= 0; index--) {
      const label = row[index];
      const next = row[index + 1];
      const most = next
        ? next[axis] - (size(label) + size(next)) / 2 - gap
        : high - size(label) / 2;
      label[axis] = Math.max(
        low + size(label) / 2,
        Math.min(label[axis], most),
      );
    }
  };
  for (const edge of ["left", "right"] as const)
    spread(
      pinned.filter((label) => label.edge === edge),
      "y",
      () => height,
      minY,
      maxY,
    );
  for (const edge of ["top", "bottom"] as const) {
    // Labels already pinned to a side edge keep the corners.
    const row = pinned.filter((label) => label.edge === edge);
    const sides = pinned.filter(
      (label) =>
        (label.edge === "left" || label.edge === "right") &&
        row.some((other) => Math.abs(other.y - label.y) < height + gap),
    );
    const low = Math.max(
      minX,
      ...sides
        .filter(({ edge }) => edge === "left")
        .map((label) => label.x + label.width / 2 + gap),
    );
    const high = Math.min(
      maxX,
      ...sides
        .filter(({ edge }) => edge === "right")
        .map((label) => label.x - label.width / 2 - gap),
    );
    spread(row, "x", (label) => label.width, low, high);
  }
  // No leader: the opaque tag already sits at its wedge (see `RimPin`).
  for (const label of pinned)
    pins.set(label.id, { x: label.x - label.width / 2, y: label.y });
  return pins;
}

function frameMargin(width: number, height: number) {
  return Math.min(FRAME_MARGIN, Math.min(width, height) / 20);
}

/** How far a drawing reaches from the globe's centre at a scale, in pixels. */
function rimExtent(labels: readonly RimLabelBox[], scale: number) {
  const radius = RADAR_RADIUS * scale;
  let left = radius;
  let right = radius;
  let top = radius;
  let bottom = radius;
  const half = RIM_LABEL.badgeHeight / 2;
  for (const { angle, width } of labels) {
    const place = rimLabelPlace(angle, width, scale);
    const x = (place.x - CENTER.x) * scale;
    const y = (place.y - CENTER.y) * scale;
    left = Math.max(left, -x);
    right = Math.max(right, x + width);
    top = Math.max(top, half - y);
    bottom = Math.max(bottom, y + half);
  }
  return { left, right, top, bottom };
}

/**
 * Wide desktop: keep the exact same centred circle before and after the
 * snapshot, including when a pinned rail leaves less room for long names.
 * Allow for a vertical leader and half a badge on both sides. A taller or
 * narrower chart falls back to the adaptive fit below.
 */
export function wideRadarViewport(width: number, height: number) {
  if (width <= 1050 || height <= 100 || width - height < 360) return;
  const gutter = RIM_LABEL.leaderEnd + RIM_LABEL.badgeHeight / 2 + RIM_PIN_PAD;
  const scale = (height - 2 * gutter) / (2 * RADAR_RADIUS);
  return {
    scale,
    x: CENTER.x - width / (2 * scale),
    y: CENTER.y - height / (2 * scale),
    width: width / scale,
    height: height / scale,
  };
}

/**
 * Fits the globe and its project labels in the view, centred on their whole
 * bounding box.
 */
export function radarRimViewport(
  width: number,
  height: number,
  labels: readonly RimLabelBox[] = [],
) {
  const fits = (scale: number) => rimFits(width, height, labels, scale);
  const margin = frameMargin(width, height);
  const side = Math.min(width, height);
  // The globe keeps at least this much of the view; on a narrow screen the
  // labels then run to its edges rather than shrinking the globe away.
  const floor = (MIN_GLOBE_SHARE * side) / (2 * RADAR_RADIUS);
  let low = floor;
  let high = Math.max(low, (side - 2 * margin) / (2 * RADAR_RADIUS));
  if (fits(high)) low = high;
  else if (fits(low))
    for (let step = 0; step < 40; step++) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
  const scale = low;
  const extent = rimExtent(labels, scale);
  const sceneWidth = width / scale;
  const sceneHeight = height / scale;
  const middle = {
    x: CENTER.x + (extent.right - extent.left) / 2 / scale,
    y: CENTER.y + (extent.bottom - extent.top) / 2 / scale,
  };
  return {
    scale,
    x: middle.x - sceneWidth / 2,
    y: middle.y - sceneHeight / 2,
    width: sceneWidth,
    height: sceneHeight,
  };
}

/**
 * A phone's compact project badges: the colour chip with the count under
 * it, just outside the rim at the slice's middle, in CSS pixels. They have
 * no name and no leader line.
 */
export const PHONE_RIM = {
  /** Between the rim and the badge's box. */
  gap: 2,
  /** The globe keeps this far from the view's sides at most. */
  gutter: 12,
  /** Every badge keeps this far inside the view. */
  margin: 3,
  /** The count under the chip. */
  countFont: 10.5,
  countHeight: 12,
  /**
   * The globe's width is at least this share of the view's width, so it
   * keeps over 80% of the card's (the card adds its border).
   */
  minShare: 0.82,
} as const;

/** A phone's item labels are cut to about this many characters. */
export const PHONE_LABEL_CHARS = 12;

function phoneCharacters(title: string) {
  const clean = title.trim().replace(/\s+/g, " ");
  return graphemes
    ? Array.from(graphemes.segment(clean), ({ segment }) => segment)
    : Array.from(clean);
}

/** A title as a phone's radar labels it: about 12 characters, then "…". */
export function phoneLabelTitle(title: string) {
  const chars = phoneCharacters(title);
  if (chars.length <= PHONE_LABEL_CHARS) return chars.join("");
  return (
    chars
      .slice(0, PHONE_LABEL_CHARS - 1)
      .join("")
      .trimEnd() + "…"
  );
}

/** Offer the packer a word, then a recognizable prefix, never initials.
 * Keep the time/status line even on the smallest candidate. */
export function phoneTodayLabels(
  title: string,
  sub: string | undefined,
  measure: Measure,
  budget = 1,
  offerFull = false,
): ItemLabelVariants {
  const cut = phoneLabelTitle(title);
  const variants = itemLabelVariants(
    offerFull ? title : cut,
    "today",
    sub,
    measure,
    budget,
  );
  const chars = phoneCharacters(cut);
  let end = 0;
  let letters = 0;
  while (end < chars.length && letters < 4) {
    if (chars[end++] !== " ") letters++;
  }
  const prefix = end < chars.length ? chars.slice(0, end).join("") + "…" : cut;
  // Measure this cut as-is: re-wrapping at a narrow budget could leave
  // only "…" or the first two letters of a multi-word title.
  const single = (line: string) =>
    itemLabelText(line, "today", sub, measure, 1, Infinity);
  const minimum = single(prefix);
  const word = cut.split(" ")[0];
  const short =
    word !== cut && readLength(word) >= 4 ? single(word + "…") : minimum;
  for (const [key, variant] of Object.entries(variants)) {
    const label = variant.lines.join(" ");
    if (
      label.endsWith("…") &&
      label !== cut &&
      readLength(label.slice(0, -1).replace(/\s/g, "")) < 4
    )
      variants[key as keyof ItemLabelVariants] = minimum;
  }
  if (variants.short && short.width < variants.short.width)
    variants.short = short;
  if (variants.tight && minimum.width < variants.tight.width)
    variants.tight = minimum;
  return variants;
}

/** A compact badge's box: the chip over its count, in CSS pixels. */
export function phoneRimBox(badgeWidth: number, count: number) {
  const countWidth = String(count).length * PHONE_RIM.countFont * 0.62;
  return {
    width: Math.ceil(Math.max(badgeWidth, countWidth)),
    height: RIM_LABEL.badgeHeight + PHONE_RIM.countHeight,
  };
}

/** A compact badge's angle on screen (radians) and its box in CSS pixels. */
export type PhoneRimBox = { angle: number; width: number; height: number };

/**
 * Where a compact badge's centre sits from the globe's centre, in CSS pixels,
 * for a globe of `radius` pixels: just outside the rim along its angle, so
 * the box's nearest side keeps `PHONE_RIM.gap` from the circle.
 */
export function phoneRimPlace(
  { angle, width, height }: PhoneRimBox,
  radius: number,
): Point {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const reach =
    radius +
    PHONE_RIM.gap +
    (Math.abs(cos) * width) / 2 +
    (Math.abs(sin) * height) / 2;
  return { x: reach * cos, y: reach * sin };
}

/**
 * Keeps a compact badge's centre inside a view of `width` × `height` pixels
 * centred on the globe, so no badge is ever clipped.
 */
export function clampPhoneRim(
  point: Point,
  box: { width: number; height: number },
  width: number,
  height: number,
): Point {
  const roomX = Math.max(0, width / 2 - PHONE_RIM.margin - box.width / 2);
  const roomY = Math.max(0, height / 2 - PHONE_RIM.margin - box.height / 2);
  return {
    x: Math.max(-roomX, Math.min(roomX, point.x)),
    y: Math.max(-roomY, Math.min(roomY, point.y)),
  };
}

/** Whether the globe and its compact badges fit the view at a radius. */
function phoneRimFits(
  width: number,
  height: number,
  labels: readonly PhoneRimBox[],
  radius: number,
) {
  return labels.every((label) => {
    const { x, y } = phoneRimPlace(label, radius);
    return (
      Math.abs(x) + label.width / 2 <= width / 2 - PHONE_RIM.margin + 0.5 &&
      Math.abs(y) + label.height / 2 <= height / 2 - PHONE_RIM.margin + 0.5
    );
  });
}

/**
 * The phone's radar view: the globe as large as the view allows, at most its
 * width less a `PHONE_RIM.gutter` on each side (and the same of its height),
 * shrunk only as far as its compact badges need to fit inside the view, and
 * never under `PHONE_RIM.minShare` of the width (badges are then clamped
 * inside the view). The globe sits in the middle of the view.
 */
export function phoneRadarViewport(
  width: number,
  height: number,
  labels: readonly PhoneRimBox[] = [],
) {
  const gutter = PHONE_RIM.gutter;
  const high = Math.max(
    1,
    Math.min(width - 2 * gutter, height - 2 * gutter) / 2,
  );
  const low = Math.min(high, (PHONE_RIM.minShare * width) / 2);
  let radius = low;
  if (phoneRimFits(width, height, labels, high)) radius = high;
  else if (phoneRimFits(width, height, labels, low)) {
    let fits = low;
    let fails = high;
    for (let step = 0; step < 30; step++) {
      const middle = (fits + fails) / 2;
      if (phoneRimFits(width, height, labels, middle)) fits = middle;
      else fails = middle;
    }
    radius = fits;
  }
  const scale = radius / RADAR_RADIUS;
  const sceneWidth = width / scale;
  const sceneHeight = height / scale;
  return {
    scale,
    x: CENTER.x - sceneWidth / 2,
    y: CENTER.y - sceneHeight / 2,
    width: sceneWidth,
    height: sceneHeight,
  };
}

/** Whether the globe and its labels fit the view at a scale. */
function rimFits(
  width: number,
  height: number,
  labels: readonly RimLabelBox[],
  scale: number,
) {
  const margin = frameMargin(width, height);
  const extent = rimExtent(labels, scale);
  return (
    extent.left + extent.right <= width - 2 * margin + 0.5 &&
    extent.top + extent.bottom <= height - 2 * margin + 0.5
  );
}

/** A project name cut at a character, with "…", to fit `room` pixels. */
export function clipRimName(name: string, room: number, measure: Measure) {
  if (measure(name, RIM_LABEL.font) <= room) return name;
  let kept = name;
  while (kept.length > 1 && measure(`${kept}…`, RIM_LABEL.font) > room)
    kept = kept.slice(0, -1);
  return `${kept.trimEnd()}…`;
}

/** A project label before fitting: its angle, name and the rest of its width. */
export type RimLabelSpec = {
  angle: number;
  name: string;
  /** The badge, the count and the spacing between them, in CSS pixels. */
  fixed: number;
};

/** The narrowest a cut name gets, in CSS pixels. */
const MIN_RIM_NAME = 40;

/**
 * Fits project names on the rim. Whole names come first: the globe shrinks,
 * down to its smallest share of the view, to make room for them. Only when
 * they still do not fit is a name cut, and each to the space its own angle
 * leaves: labels near the top and bottom start near the middle and have
 * more room than those level with the globe's centre.
 */
export function fitRimNames(
  width: number,
  height: number,
  specs: readonly RimLabelSpec[],
  measure: Measure,
): string[] {
  const wide = wideRadarViewport(width, height);
  if (wide)
    return specs.map(({ angle, name, fixed }) => {
      const place = rimLabelPlace(angle, 0, wide.scale);
      const room =
        (place.right ? wide.x + wide.width - place.x : place.x - wide.x) *
        wide.scale;
      return clipRimName(
        name,
        Math.min(RIM_LABEL.nameWidth, room - fixed - RIM_PIN_PAD),
        measure,
      );
    });
  const whole = specs.map(({ name }) =>
    clipRimName(name, RIM_LABEL.nameWidth, measure),
  );
  const boxes = (names: readonly string[]) =>
    specs.map(({ angle, fixed }, index) => ({
      angle,
      width: Math.ceil(fixed + measure(names[index], RIM_LABEL.font)),
    }));
  const margin = frameMargin(width, height);
  let names = whole;
  // The view recentres on the cut labels, so settle over a few passes.
  for (let pass = 0; pass < 4; pass++) {
    const labels = boxes(names);
    const view = radarRimViewport(width, height, labels);
    if (rimFits(width, height, labels, view.scale)) return names;
    const next = specs.map(({ angle, fixed }, index) => {
      // With no width, a left label's box ends where it would start.
      const place = rimLabelPlace(angle, 0, view.scale);
      const room =
        (place.right
          ? (view.x + view.width - place.x) * view.scale
          : (place.x - view.x) * view.scale) -
        margin -
        fixed;
      return clipRimName(
        whole[index],
        Math.max(MIN_RIM_NAME, Math.min(RIM_LABEL.nameWidth, room)),
        measure,
      );
    });
    if (next.every((name, index) => name === names[index])) break;
    names = next;
  }
  return names;
}

export function radarNodeTransform({ x, y }: Point, scale = 1) {
  return `translate(${x}px,${y}px) rotate(var(--radar-counter-rotation, 0deg)) scale(${scale})`;
}

const MIN_LABEL_FONT = 9;

export function radarLabelFont(screenRadius: number) {
  return Math.max(
    MIN_LABEL_FONT,
    Math.min(RADAR_LABEL_FONT, Math.round(screenRadius * 0.78)),
  );
}
const LINE_HEIGHT = 1.15;
export type Measure = (text: string, fontSize: number) => number;
export type RadarLabelFit = {
  fontSize: number;
  lines: string[];
  width: number;
};

const graphemes =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

/** Both the measured text and the outline are in CSS pixels. */
export function fitRadarLabel(
  title: string,
  shape: ItemShape,
  radius: number,
  measure: Measure,
  maxFontSize = RADAR_LABEL_FONT,
): RadarLabelFit | undefined {
  const text = title.trim().replace(/\s+/g, " ");
  // Measure from the middle out to find a balanced wrap first.
  const balanced = (a: number, b: number) =>
    Math.abs(a - text.length / 2) - Math.abs(b - text.length / 2);
  const breaks = [...text.matchAll(/ /g)]
    .map(({ index }) => index)
    .sort(balanced);
  function fit(lines: string[], fontSize: number): RadarLabelFit | undefined {
    const width = Math.max(...lines.map((line) => measure(line, fontSize)));
    const halfHeight = (lines.length * fontSize * LINE_HEIGHT) / 2;
    if (shapeContains(shape, radius, width / 2 + 2, halfHeight + 2))
      return { fontSize, lines, width };
  }

  function wrap(indices: Iterable<number>, fontSize: number) {
    for (const index of indices) {
      const result = fit(
        [text.slice(0, index).trimEnd(), text.slice(index).trimStart()],
        fontSize,
      );
      if (result) return result;
    }
  }

  for (let fontSize = maxFontSize; fontSize >= MIN_LABEL_FONT; fontSize--) {
    const result = fit([text], fontSize) ?? wrap(breaks, fontSize);
    if (result) return result;
  }

  // At minimum size, also allow wrapping within an unbroken word.
  if (graphemes) {
    const characters = Array.from(
      graphemes.segment(text),
      ({ index }) => index,
    );
    return wrap(characters.slice(1).sort(balanced), MIN_LABEL_FONT);
  }
}

export const RADAR_LINE = LINE_HEIGHT;

/** Words and signs a cut label should not end on, before its "…". */
const DANGLING =
  /^(?:[&+/:,;\-–—|·]+|a|an|the|and|or|of|to|for|in|on|at|by|with|from|per|via|into|vs\.?)$/i;

/** Wraps words greedily at `width`, each line as long as it goes. */
function greedyLines(
  words: readonly string[],
  width: number,
  fontSize: number,
  measure: Measure,
) {
  const lines: string[][] = [];
  for (const word of words) {
    const line = lines[lines.length - 1];
    if (line && measure([...line, word].join(" "), fontSize) <= width)
      line.push(word);
    else lines.push([word]);
  }
  return lines;
}

/**
 * A whole title on as few lines as greedy wrapping takes, but as narrow as
 * that many lines allow: "Twitter publish / release notes" rather than
 * "Twitter publish release / notes", so the box fits more places.
 */
function balanced(
  words: readonly string[],
  lines: string[][],
  width: number,
  fontSize: number,
  measure: Measure,
) {
  let best = lines;
  if (lines.length > 1) {
    let low = Math.max(...words.map((word) => measure(word, fontSize)));
    let high = width;
    for (let step = 0; step < 12 && high - low > 0.5; step++) {
      const middle = (low + high) / 2;
      const tried = greedyLines(words, middle, fontSize, measure);
      if (tried.length <= lines.length) {
        best = tried;
        high = middle;
      } else low = middle;
    }
  }
  return best.map((line) => line.join(" "));
}

/**
 * Wraps a title on word boundaries into at most `maxLines` lines, balanced
 * so a whole title takes the narrowest box on that many lines. When it
 * still does not fit, whole words are dropped from the last line and it ends
 * with "…"; a word is never cut. A word wider than the line ends the label
 * there, so every line, the ellipsis included, stays within `width`; a title
 * whose first word is too wide shows only "…".
 */
export function wrapWords(
  title: string,
  width: number,
  maxLines: number,
  fontSize: number,
  measure: Measure = labelWidth,
) {
  const words = title.trim().split(/\s+/).filter(Boolean);
  const lines = greedyLines(words, width, fontSize, measure);
  // Only a line holding one word can be too wide: the label stops before it.
  const wide = lines.findIndex(
    (line) => measure(line.join(" "), fontSize) > width,
  );
  const end = Math.min(maxLines, wide < 0 ? lines.length : wide);
  if (end === lines.length)
    return balanced(words, lines, width, fontSize, measure);
  const kept = lines.slice(0, Math.max(1, end));
  if (end === 0) kept[0] = [];
  const last = kept[kept.length - 1];
  while (last.length > 0 && measure(`${last.join(" ")}…`, fontSize) > width)
    last.pop();
  // A cut never ends on a joining word or sign ("Client repo &…").
  while (last.length > 1 && DANGLING.test(last[last.length - 1])) last.pop();
  return kept.map((line, index) =>
    index === kept.length - 1 ? `${line.join(" ")}…` : line.join(" "),
  );
}

/** Item labels in the overview, in CSS pixels. */
export const ITEM_LABEL = {
  /** Two lines of about 22 characters. */
  today: { font: 12, line: 14, width: 148, lines: 2 },
  outer: { font: 11, line: 13, width: 112, lines: 1 },
  selected: { font: 12, line: 14, width: 160, lines: 3 },
  /** A label cut to fit a narrow slice: room for `MIN_LABEL_CHARS`. */
  tight: 80,
  /** Progress and fixed time, in mono under a Today label. */
  sub: { font: 10.5, line: 13 },
} as const;

/** How much wider the selected label's bold face runs than the measured one. */
const SELECTED_BOLD = 1.07;

export type ItemLabelKind = "today" | "outer" | "selected";
export type ItemLabelText = {
  kind: ItemLabelKind;
  lines: string[];
  sub?: string;
  width: number;
  height: number;
};

/** An overview label's lines and size, with at most `lines` title lines. */
export function itemLabelText(
  title: string,
  kind: ItemLabelKind,
  sub: string | undefined,
  measure: Measure = labelWidth,
  lines: number = ITEM_LABEL[kind].lines,
  width: number = ITEM_LABEL[kind].width,
): ItemLabelText {
  const style = ITEM_LABEL[kind];
  // The selected label is drawn bold, so it is measured wider.
  const measured: Measure =
    kind === "selected"
      ? (text, size) => measure(text, size) * SELECTED_BOLD
      : measure;
  const wrapped = wrapWords(title, width, lines, style.font, measured);
  const subWidth = sub ? sub.length * ITEM_LABEL.sub.font * 0.6 : 0;
  return {
    kind,
    lines: wrapped,
    sub: sub || undefined,
    width: Math.ceil(
      Math.max(subWidth, ...wrapped.map((line) => measured(line, style.font))),
    ),
    height: wrapped.length * style.line + (sub ? ITEM_LABEL.sub.line : 0),
  };
}

/** A label cut short keeps at least this many characters before its "…". */
export const MIN_LABEL_CHARS = 12;

/**
 * Whether a label is a stub: cut with "…" after fewer than `MIN_LABEL_CHARS`
 * characters of its title, such as "Add…". A whole title is never a stub.
 */
export function isLabelStub(lines: readonly string[]) {
  const text = lines.join(" ").trim();
  if (!text.endsWith("…")) return false;
  const kept = text.slice(0, -1).trim();
  const length = graphemes
    ? Array.from(graphemes.segment(kept)).length
    : Array.from(kept).length;
  return length < MIN_LABEL_CHARS;
}

export type ItemLabelVariants = Partial<
  Record<"full" | "narrow" | "short" | "tight" | "mini", ItemLabelText>
>;

/**
 * The label for a `highlightedId` item that has no packed variant to show:
 * the first readable cut of one line at its kind's width, then at the selected
 * width, then wrapped to two lines there. It is drawn on top of its neighbours,
 * so an outer title too long for any packed variant still names its bubble.
 */
export function highlightedLabelText(
  title: string,
  kind: Exclude<ItemLabelKind, "selected">,
  sub: string | undefined,
  measure: Measure = labelWidth,
): ItemLabelText {
  const wide = ITEM_LABEL.selected.width;
  const candidates = [
    itemLabelText(title, kind, sub, measure, 1),
    itemLabelText(title, kind, sub, measure, 1, wide),
    itemLabelText(title, kind, sub, measure, 2, wide),
  ];
  return (
    candidates.find((text) => !isLabelStub(text.lines)) ??
    candidates[candidates.length - 1]
  );
}

/** The narrowest width that wraps a title onto at most `maxLines` lines. */
function narrowestWidth(
  title: string,
  maxLines: number,
  fontSize: number,
  measure: Measure,
) {
  const words = title.trim().split(/\s+/).filter(Boolean);
  let low = Math.max(...words.map((word) => measure(word, fontSize)));
  let high = measure(words.join(" "), fontSize);
  if (greedyLines(words, low, fontSize, measure).length <= maxLines) return low;
  for (let step = 0; step < 14 && high - low > 0.5; step++) {
    const middle = (low + high) / 2;
    if (greedyLines(words, middle, fontSize, measure).length <= maxLines)
      high = middle;
    else low = middle;
  }
  return Math.ceil(high);
}

/** A text's length in characters as read (graphemes). */
const readLength = (text: string) =>
  graphemes
    ? Array.from(graphemes.segment(text)).length
    : Array.from(text).length;

/**
 * The shortest readable cut of a title on one line: whole words until at
 * least `MIN_LABEL_CHARS` characters, never ending on a joining word, then
 * "…"; the whole title when that is all of it. Its width is what it measures.
 */
export function minimumLabelText(
  title: string,
  kind: Exclude<ItemLabelKind, "selected">,
  measure: Measure = labelWidth,
): ItemLabelText {
  const style = ITEM_LABEL[kind];
  const words = title.trim().split(/\s+/).filter(Boolean);
  let count = 0;
  while (
    count < words.length &&
    (readLength(words.slice(0, count).join(" ")) < MIN_LABEL_CHARS ||
      DANGLING.test(words[count - 1]))
  )
    count++;
  const text =
    count >= words.length
      ? words.join(" ")
      : `${words.slice(0, count).join(" ")}…`;
  return {
    kind,
    lines: [text],
    width: Math.ceil(measure(text, style.font)),
    height: style.line,
  };
}

/**
 * An outer label's last try before its dot goes without one: about
 * `MIN_MINI_LABEL_CHARS` characters and "…". It ends after a whole word where
 * that keeps 8 to 12 characters, and otherwise mid-word after 8 ("Twitter…",
 * "Logo, fa…"), so a dot in a tight spot keeps a readable start of its name.
 */
export function miniLabelText(
  title: string,
  kind: Exclude<ItemLabelKind, "selected">,
  measure: Measure = labelWidth,
): ItemLabelText {
  const style = ITEM_LABEL[kind];
  const clean = title.trim().replace(/\s+/g, " ");
  const words = clean.split(" ").filter(Boolean);
  let count = 0;
  while (
    count < words.length &&
    (readLength(words.slice(0, count).join(" ")) < MIN_MINI_LABEL_CHARS ||
      DANGLING.test(words[count - 1]))
  )
    count++;
  const byWord = words.slice(0, count).join(" ");
  let text: string;
  if (count >= words.length && readLength(clean) <= MIN_LABEL_CHARS)
    text = clean;
  else if (readLength(byWord) <= MIN_LABEL_CHARS) text = `${byWord}…`;
  else {
    const parts = graphemes
      ? Array.from(graphemes.segment(clean), ({ segment }) => segment)
      : Array.from(clean);
    let cut = parts.slice(0, MIN_MINI_LABEL_CHARS).join("").trimEnd();
    // Never ending on a whole joining word ("Add the…"): a little of the
    // next word instead ("Add the in…").
    const next = parts.slice(MIN_MINI_LABEL_CHARS).join("").trimStart();
    if (
      cut.length < clean.length &&
      clean[cut.length] === " " &&
      DANGLING.test(cut.split(" ").at(-1)!)
    )
      cut = `${cut} ${Array.from(next).slice(0, 2).join("")}`;
    text = `${cut.replace(/[\s,;:&+/-]+$/u, "")}…`;
  }
  return {
    kind,
    lines: [text],
    width: Math.ceil(measure(text, style.font)),
    height: style.line,
  };
}

/** The shortest cut an outer label tries before it goes (see `miniLabelText`). */
export const MIN_MINI_LABEL_CHARS = 8;

/**
 * The overview label variants the packer chooses from, best first: as wrapped,
 * cut to one line, then cut to a narrow line. The cuts end in a word-boundary
 * ellipsis. In the outer rings, a cut that would be a stub (see `isLabelStub`)
 * gives way to the longer variant, and with no variant long enough the label
 * is the shortest readable cut (see `minimumLabelText`), a little wider than
 * the line, so every outer bubble with room beside it is named. Last, an outer
 * label also has `mini`, about 8 characters and "…" (see `miniLabelText`),
 * which it takes only where none of the others fits.
 */
export function itemLabelVariants(
  title: string,
  kind: Exclude<ItemLabelKind, "selected">,
  sub: string | undefined,
  measure: Measure = labelWidth,
  budget = 1,
): ItemLabelVariants {
  const width = ITEM_LABEL[kind].width * budget;
  const full = itemLabelText(title, kind, sub, measure, undefined, width);
  const short = itemLabelText(title, kind, sub, measure, 1, width);
  const tight = itemLabelText(title, kind, sub, measure, 1, ITEM_LABEL.tight);
  if (kind === "today") {
    // A long whole line (past two thirds of the width, about 14
    // characters, so "Client repo & builds" may wrap before it is cut), or a
    // whole title on two lines, may also go on two balanced lines: a
    // narrower box, which a small cell tries before cutting it. The sub-line
    // keeps its own row in either box and never costs a title line.
    const style = ITEM_LABEL[kind];
    const words = title.trim().split(/\s+/).length;
    const whole = !full.lines[full.lines.length - 1].endsWith("…");
    const long =
      whole &&
      words > 1 &&
      (full.lines.length === 2 ||
        measure(full.lines[0], style.font) > (2 / 3) * style.width);
    const narrow =
      long &&
      itemLabelText(
        title,
        kind,
        sub,
        measure,
        2,
        narrowestWidth(title, 2, style.font, measure),
      );
    return {
      full,
      ...(narrow &&
        narrow.width < full.width && {
          narrow,
        }),
      short,
      // A first word wider than the narrow line would leave only "…".
      tight: tight.lines[0] === "…" ? short : tight,
    };
  }
  const readable = (text: ItemLabelText) =>
    isLabelStub(text.lines) ? undefined : text;
  const outerFull = readable(full) ?? minimumLabelText(title, kind, measure);
  const outerShort = readable(short) ?? outerFull;
  const outerTight = readable(tight) ?? outerShort;
  // Before the dot goes without, a shorter cut of about 8 characters.
  const mini = miniLabelText(title, kind, measure);
  return {
    ...(outerFull && { full: outerFull }),
    ...(outerShort && { short: outerShort }),
    ...(outerTight && { tight: outerTight }),
    ...(mini.width < outerTight.width && { mini }),
  };
}

/** Wraps a whole title to a width, breaking words only where they must. */
export function wrapRadarLabel(
  title: string,
  width: number,
  fontSize: number,
  measure: Measure = labelWidth,
) {
  const lines: string[] = [];
  let line = "";
  for (const word of title.trim().split(/\s+/)) {
    const joined = line ? `${line} ${word}` : word;
    if (measure(joined, fontSize) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    if (measure(word, fontSize) <= width) {
      line = word;
      continue;
    }
    const parts = graphemes
      ? Array.from(graphemes.segment(word), ({ segment }) => segment)
      : Array.from(word);
    for (const part of parts) {
      if (line && measure(line + part, fontSize) > width) {
        lines.push(line);
        line = "";
      }
      line += part;
    }
  }
  if (line) lines.push(line);
  return {
    lines,
    width: Math.max(0, ...lines.map((text) => measure(text, fontSize))),
    height: lines.length * fontSize * LINE_HEIGHT,
  };
}

export function useRadarLabelMeasure() {
  const [measure, setMeasure] = useState<Measure>();
  useLayoutEffect(() => {
    const fonts = document.fonts;
    if (!fonts) return;
    const family = getComputedStyle(document.documentElement).getPropertyValue(
      "--body",
    );
    const font = (size: number) => `600 ${size}px ${family}`;
    let active = true;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return;
    // Load the same face and weight used by the labels before measuring.
    void fonts
      .load(font(RADAR_LABEL_FONT))
      .catch(() => [])
      .then(() => {
        if (!active) return;
        const measureText: Measure = (text, size) => {
          context.font = font(size);
          return context.measureText(text).width;
        };
        setMeasure(() => measureText);
      });
    return () => {
      active = false;
    };
  }, []);
  return measure;
}

export function radarTimeBadge(
  item: CanvasItem,
  timeFormatter: Intl.DateTimeFormat,
) {
  const time = workspaceInstant(item.time_at);
  const badge =
    item.time_type !== "flexible" && Number.isFinite(time)
      ? item.time_type === "fixed"
        ? "Fixed"
        : "Due"
      : null;
  const stamp = badge ? `${badge} ${timeFormatter.format(time)}` : null;
  return { badge, stamp };
}
