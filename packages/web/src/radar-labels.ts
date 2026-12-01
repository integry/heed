import {
  itemShape,
  readTags,
  workspaceInstant,
  type CanvasItem,
  type TagShapes,
} from "@heedwork/core";
import { useCallback, useRef, useState } from "react";
import type { Bubble } from "./RadarBubble";
import { CENTER } from "./radar-geometry";
import { shapeContains } from "./radar-shapes";

export const RADAR_LABEL_WIDTH = 132;
export const RADAR_LABEL_HEIGHT = 30;

type LabelSize = { width: number; height: number };

export function useRadarLabelSizes() {
  const [sizes, setSizes] = useState(new Map<string, LabelSize>());
  const observer = useRef<ResizeObserver>(null);
  const observeTitle = useCallback((title: HTMLSpanElement | null) => {
    if (!title || typeof ResizeObserver === "undefined") return;
    const id = title
      .closest("[data-label-for]")!
      .getAttribute("data-label-for")!;
    observer.current ??= new ResizeObserver((entries) => {
      setSizes((previous) => {
        const next = new Map(previous);
        for (const { target, contentRect } of entries) {
          const id = target
            .closest("[data-label-for]")
            ?.getAttribute("data-label-for");
          if (id !== null && id !== undefined) next.set(id, contentRect);
        }
        return next;
      });
    });
    const source = observer.current;
    source.observe(title);
    return () => {
      source.unobserve(title);
      setSizes((previous) => {
        if (!previous.has(id)) return previous;
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
    };
  }, []);
  return { sizes, observeTitle };
}

/** Work in scene coordinates using the measured, wrapped titles in screen pixels. */
export function radarLabelBackings(
  bubbles: readonly Bubble[],
  sizes: ReadonlyMap<string, LabelSize>,
  scale: number,
  rings: readonly number[],
  tagShapes?: TagShapes,
  hiddenTitleId?: string,
) {
  const nodes = bubbles.map(({ item, point, radius }) => {
    const size = item.id === hiddenTitleId ? undefined : sizes.get(item.id);
    return {
      id: item.id,
      point,
      radius,
      shape: itemShape(readTags(item.tags), tagShapes),
      label: size && {
        x: (size.width / 2 + 1) / scale,
        y: (size.height / 2 + 1) / scale,
      },
    };
  });
  const backed = new Set<string>();
  for (const { id, label, point, shape, radius } of nodes) {
    if (!label) continue;
    // These outlines are symmetric and narrow monotonically in each quadrant.
    // The farthest corner tests containment. The nearest point tests overlap.
    const gap = 1 / scale;
    if (!shapeContains(shape, radius, label.x + gap, label.y + gap)) {
      backed.add(id);
      continue;
    }

    const dx = Math.abs(point.x - CENTER.x);
    const dy = Math.abs(point.y - CENTER.y);
    const near = Math.hypot(
      Math.max(0, dx - label.x),
      Math.max(0, dy - label.y),
    );
    const far = Math.hypot(dx + label.x, dy + label.y);
    if (
      rings.some((r) => near <= r + 0.5 && far >= r - 0.5) ||
      nodes.some((other) => {
        if (other.id === id) return false;
        const dx = Math.abs(other.point.x - point.x);
        const dy = Math.abs(other.point.y - point.y);
        return (
          (other.label &&
            dx < label.x + other.label.x &&
            dy < label.y + other.label.y) ||
          shapeContains(
            other.shape,
            other.radius,
            Math.max(0, dx - label.x),
            Math.max(0, dy - label.y),
          )
        );
      })
    )
      backed.add(id);
  }
  return backed;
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
