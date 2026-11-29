import { workspaceInstant } from "@heedwork/core";
import type { CanvasItem, ItemShape } from "@heedwork/core";
import type { RadarBand } from "@heedwork/core";
import {
  CENTER,
  labelWidth,
  RADAR_LABEL_FONT,
  RADAR_RADIUS,
  ringLabel,
  truncateLabel,
  type Point,
} from "./radar-geometry";
import { shapeReach, shapeTop } from "./radar-shapes";

/** Wrap whole words, keeping track of how much of the title fits. */
export function wrapLines(
  title: string,
  width: number,
  font: number,
  max: number,
): string[] {
  const lines: string[] = [];
  for (const word of title.trim().split(/\s+/u)) {
    const last = lines.at(-1);
    if (last && labelWidth(`${last} ${word}`, font) <= width) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else if (lines.length < max && labelWidth(word, font) <= width) {
      lines.push(word);
    } else {
      break;
    }
  }
  return lines;
}

const visibleLength = (text: string) =>
  Array.from(text.replace(/\s/gu, "")).length;

function outsideTitle(title: string, width: number, font: number) {
  const lines = wrapLines(title, width, font, 2);
  const wrapped = lines.join(" ");
  if (wrapped === title) return lines;
  while (lines.length && visibleLength(lines.join("")) >= 10) {
    const last = lines.at(-1)!;
    if (labelWidth(last + "…", font) <= width) {
      lines[lines.length - 1] = last + "…";
      return lines;
    }
    const space = last.lastIndexOf(" ");
    if (space < 0) lines.pop();
    else lines[lines.length - 1] = last.slice(0, space);
  }
  // A long token can prevent a readable callout at a word boundary.
  const nextWord = title.slice(wrapped.length).trimStart().split(" ", 1)[0]!;
  if (labelWidth(nextWord, font) <= width) return [];
  const shortened = truncateLabel(title, width, font);
  return visibleLength(shortened.slice(0, -1)) >= 10 ? [shortened] : [];
}

export function bubbleLabel(
  title: string,
  stamp: string | null,
  badge: string | null,
  radius: number,
  scale: number,
  shape: ItemShape = "circle",
) {
  title = title.trim().replace(/\s+/gu, " ");
  const innerRadius = Math.min(
    shapeReach(shape, radius, 0),
    shapeReach(shape, radius, Math.PI / 4),
  );
  const font = RADAR_LABEL_FONT / scale;
  const inset = Math.max(0, innerRadius - 2 / scale);
  const badgeY = inset >= 24 / scale ? 11 / scale : 0;
  const visibleBadge = [
    { text: stamp, padding: 6, height: 14 },
    { text: badge, padding: 2, height: 11 },
  ].flatMap(({ text, padding, height }) => {
    if (!text) return [];
    const width = labelWidth(text, font) + padding / scale;
    const badgeInset = innerRadius - 0.75 / scale;
    if (Math.hypot(width / 2, badgeY + height / (2 * scale)) > badgeInset)
      return [];
    return [{ text, width, height: height / scale }];
  })[0];
  const labelY = visibleBadge ? -6 / scale : 0;
  // Text may run up to the outline; each line gets the width at its own
  // outer edge, where a glyph reaches about 0.42 em from its centre.
  const edge = Math.max(0, innerRadius - 0.5 / scale);
  const span = (height: number) =>
    2 * Math.sqrt(Math.max(0, edge ** 2 - height ** 2));
  const reach = 0.42 * font;
  const singleWidth = span(Math.abs(labelY) + reach);
  const doubleWidth = span(font / 2 + reach);
  const tripleWidth = span(font + reach);
  const widths = visibleBadge
    ? badgeY === 0
      ? []
      : [singleWidth]
    : [singleWidth, doubleWidth, tripleWidth];
  const fit = (text: string) =>
    widths
      .map((width, index) => wrapLines(text, width, font, index + 1))
      .find((lines) => lines.join(" ") === text);
  const full = fit(title);
  // In the disc, only elide the final word, and keep enough text to identify it.
  const lastSpace = title.lastIndexOf(" ");
  const prefix = lastSpace < 0 ? "" : title.slice(0, lastSpace);
  const lines =
    full ?? (visibleLength(prefix) >= 10 ? fit(prefix + "…") : undefined) ?? [];
  return { labelY, lines, complete: Boolean(full), badgeY, visibleBadge, font };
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

type LabelItem = {
  id: string;
  title: string;
  point: Point;
  radius: number;
  stamp: string | null;
  badge: string | null;
  shape?: ItemShape;
};

export type LabelBox = {
  x: number;
  y: number;
  halfWidth: number;
  halfHeight: number;
};

export type OutsideLabel = LabelBox & {
  lines: string[];
  stamp: string | null;
};

// On narrow charts, a small shift along an edge can clear a neighbour
// while keeping the label near the bubble it belongs to.
const sideShifts = [0, -16, 16, -32, 32, -48, 48];
const extraClearances = [0, 14, 30, 46];

const anchors = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
  [1, -1],
  [-1, -1],
  [1, 1],
  [-1, 1],
];

function labelBoxOverlaps(a: LabelBox, b: LabelBox, gap: number) {
  return (
    Math.abs(a.x - b.x) < a.halfWidth + b.halfWidth + gap &&
    Math.abs(a.y - b.y) < a.halfHeight + b.halfHeight + gap
  );
}

export function outsideLabels(
  items: readonly LabelItem[],
  scale: number,
  visibleBands: readonly RadarBand[],
  reserved: readonly LabelBox[] = [],
  boundary = RADAR_RADIUS,
  area?: LabelBox,
) {
  const labels = new Map<string, OutsideLabel>();
  const occupied = [
    ...reserved,
    ...visibleBands.map((band) => {
      const { point, halfWidth, halfHeight } = ringLabel(band);
      return {
        ...point,
        halfWidth: halfWidth / scale,
        halfHeight: halfHeight / scale,
      };
    }),
  ];
  const bubbles = items.map(({ point, radius, shape = "circle" }) => ({
    ...point,
    radius,
    shape,
    halfWidth: shapeReach(shape, radius, 0),
    halfHeight: shapeTop(shape, radius),
  }));
  const withinRing = ({ x, y, halfWidth, halfHeight }: LabelBox) =>
    Math.hypot(
      Math.abs(x - CENTER.x) + halfWidth,
      Math.abs(y - CENTER.y) + halfHeight,
    ) <=
    boundary - 2;
  const withinArea = ({ x, y, halfWidth, halfHeight }: LabelBox) =>
    area &&
    Math.abs(x - area.x) + halfWidth <= area.halfWidth &&
    Math.abs(y - area.y) + halfHeight <= area.halfHeight;
  const candidates = [...items].sort(
    (a, b) =>
      Number(Boolean(b.stamp)) - Number(Boolean(a.stamp)) ||
      b.radius - a.radius ||
      a.id.localeCompare(b.id),
  );
  for (const item of candidates) {
    const { point, radius, stamp, badge, shape = "circle" } = item;
    const title = item.title.trim().replace(/\s+/gu, " ");
    const inside = bubbleLabel(title, stamp, badge, radius, scale, shape);
    const outsideStamp = stamp === inside.visibleBadge?.text ? null : stamp;
    if (inside.complete && !outsideStamp) continue;

    const font = RADAR_LABEL_FONT / scale;
    const titles = inside.complete
      ? []
      : [145, 120, 105, 90, 75, 60]
          .map((width) => outsideTitle(title, width / scale, font))
          .filter((lines) => lines.length > 0)
          .sort((a, b) => b.join(" ").length - a.join(" ").length);
    const uniqueTitles = new Map(
      titles.map((lines) => [lines.join("\n"), lines]),
    );
    const titleOnly = [...uniqueTitles.values()].map((lines) => ({
      lines,
      stamp: null,
    }));
    const variants = titleOnly.flatMap(
      (label): Pick<OutsideLabel, "lines" | "stamp">[] => {
        if (!outsideStamp) return [label];
        const timed = { ...label, stamp: outsideStamp };
        return inside.visibleBadge ? [timed, label] : [timed];
      },
    );
    if (outsideStamp) {
      variants.push({ lines: [], stamp: outsideStamp });
      if (!inside.visibleBadge) {
        if (badge) variants.push({ lines: [], stamp: badge });
        variants.push(...titleOnly);
      }
    }
    const offsets = anchors.map(([dx, dy]) => {
      const reach = shapeReach(shape, radius, Math.atan2(dy, dx));
      return { dx, dy, gap: (reach + 5 / scale) / Math.hypot(dx, dy) };
    });
    const nearby =
      area && scale < 0.65
        ? extraClearances.flatMap((clearance) =>
            sideShifts.flatMap((shift) =>
              offsets.slice(0, 4).map(({ dx, dy, gap }) => ({
                dx,
                dy,
                gap: gap + clearance / scale,
                shift: shift / scale,
              })),
            ),
          )
        : [];
    for (const { lines, stamp } of variants) {
      const halfWidth =
        Math.max(
          ...lines.map((line) => labelWidth(line, font)),
          stamp ? labelWidth(stamp, font) : 0,
        ) /
          2 +
        4 / scale;
      const halfHeight =
        (((lines.length + Number(Boolean(stamp))) * RADAR_LABEL_FONT) / 2 + 3) /
        scale;
      const slots = offsets.map(({ dx, dy, gap }) => ({
        x: point.x + dx * (halfWidth + gap),
        y: point.y + dy * (halfHeight + gap),
        halfWidth,
        halfHeight,
      }));
      const free = (box: LabelBox) =>
        !occupied.some((other) => labelBoxOverlaps(box, other, 2 / scale)) &&
        bubbles.every((other) => {
          const gap = 4 / scale;
          if (other.shape !== "circle")
            return !labelBoxOverlaps(box, other, gap);
          return (
            Math.hypot(
              Math.max(0, Math.abs(box.x - other.x) - halfWidth),
              Math.max(0, Math.abs(box.y - other.y) - halfHeight),
            ) >=
            other.radius + gap
          );
        });
      const slot =
        slots.find((box) => withinRing(box) && free(box)) ??
        slots.find((box) => withinArea(box) && free(box)) ??
        nearby
          .map(({ dx, dy, gap, shift }) => ({
            x: point.x + dx * (halfWidth + gap) + Math.abs(dy) * shift,
            y: point.y + dy * (halfHeight + gap) + Math.abs(dx) * shift,
            halfWidth,
            halfHeight,
          }))
          .find((box) => withinArea(box) && free(box));
      if (slot) {
        occupied.push(slot);
        labels.set(item.id, { ...slot, lines, stamp });
        break;
      }
    }
  }
  return labels;
}
