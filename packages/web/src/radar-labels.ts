import { workspaceInstant, type CanvasItem } from "@heedwork/core";
import { RADAR_LABEL_FONT } from "./radar-geometry";

export const RADAR_LABEL_HEIGHT = 30;

export function radarLabel(
  item: Pick<CanvasItem, "title" | "short_title">,
  scale: number,
) {
  return {
    text: item.short_title ?? item.title,
    font: RADAR_LABEL_FONT / scale,
    width: 132 / scale,
    height: RADAR_LABEL_HEIGHT / scale,
  };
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
