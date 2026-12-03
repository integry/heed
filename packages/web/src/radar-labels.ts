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
import { shapeContains } from "./radar-shapes";

export const RADAR_LABEL_WIDTH = 132;
export const RADAR_LABEL_HEIGHT = 30;

const RIM_LABEL_PADDING = 35;

/** Reserve screen space on every side for the rotating names and wide logos. */
export function radarRimViewport(width: number, height: number) {
  const side = Math.min(width, height);
  const padding = Math.min(RIM_LABEL_PADDING, side / 5);
  const scale = (side - 2 * padding) / (2 * RADAR_RADIUS);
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
