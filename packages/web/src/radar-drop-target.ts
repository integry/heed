import { workspaceCalendar } from "@heedwork/core";
import type { RadarBand } from "@heedwork/core";
import {
  RADAR_LABELS,
  scheduleForRing,
  type RadialBounds,
} from "./radar-geometry";

/** The least thickness, in screen pixels, a drop highlight is drawn with. */
export const MIN_DROP_HIGHLIGHT_PX = 14;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function shortWeekday(date: string) {
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
}

/** "Mon 14" for a workspace calendar date ("2026-12-14"). */
export function shortDay(date: string) {
  const day = new Date(`${date}T00:00:00Z`);
  return `${shortWeekday(date)} ${day.getUTCDate()}`;
}

/**
 * What a radar drop into `band` would mean, in the words the pill beside the
 * dragged bubble shows: the ring's name and, where the drop sets a date, the
 * days it implies. The date is the `scheduled_on` the drop writes
 * (`scheduleForRing`), so This week runs from that day to the week's Sunday
 * and Later starts on it. Today and Backlog need no date. Dropping back into
 * the item's own ring and project changes nothing, and says so.
 */
export function dropTargetText(
  band: RadarBand,
  now: number,
  timezone: string,
  unchanged = false,
  project?: string,
) {
  const name = project
    ? `${project} · ${RADAR_LABELS[band]}`
    : RADAR_LABELS[band];
  if (unchanged) return `${name} (no change)`;
  const date = scheduleForRing(band, now, timezone);
  if (!date || band === "today") return name;
  if (band === "later") return `${name} · from ${shortDay(date)}`;
  const { dateAfter, nextWeek } = workspaceCalendar(now, timezone);
  // This week ends on the day before next Monday; a drop on Sunday schedules
  // Monday, which reads as one day.
  const sunday = [1, 2, 3, 4, 5, 6, 7]
    .map(dateAfter)
    .filter((day) => day < nextWeek)
    .pop();
  return sunday && sunday > date
    ? `${name} · ${shortDay(date)} – ${shortDay(sunday)}`
    : `${name} · ${shortDay(date)}`;
}

/** The screen reader's line for a drop target ("Drop in This week"). */
export function dropAnnouncement(target: string, finish = false) {
  return `Drop ${finish ? "on" : "in"} ${target}`;
}

/**
 * A band's radial bounds widened, evenly inwards and outwards, to at least
 * `min` thick (both in scene units), so a thin ring's highlight stays visible.
 * The radar's own geometry does not change; only the highlight is drawn wider.
 */
export function dropHighlightBounds(
  { inner, outer }: RadialBounds,
  min: number,
): RadialBounds {
  const missing = min - (outer - inner);
  if (missing <= 0) return { inner, outer };
  const pad = missing / 2;
  // A disc (Today) cannot grow inwards past its centre: it grows outwards.
  const grownInner = Math.max(0, inner - pad);
  return {
    inner: grownInner,
    outer: outer + pad + (grownInner - (inner - pad)),
  };
}

/**
 * Spreads labels along one axis so no two are closer than `step`, moving each
 * as little as it can: labels that would touch form a group centred on their
 * wanted positions. Positions come back in the order given.
 */
export function spreadLabels(wanted: readonly number[], step: number) {
  const order = wanted
    .map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value);
  type Group = { start: number; members: number[] };
  const groups: Group[] = [];
  for (const { value, index } of order) {
    groups.push({ start: value, members: [index] });
    // Merge back while the newest group overlaps the one before it.
    while (groups.length > 1) {
      const last = groups[groups.length - 1];
      const previous = groups[groups.length - 2];
      if (previous.start + previous.members.length * step <= last.start) break;
      const members = [...previous.members, ...last.members];
      const mean =
        members.reduce((sum, member) => sum + wanted[member], 0) /
        members.length;
      groups.splice(-2, 2, {
        start: mean - ((members.length - 1) * step) / 2,
        members,
      });
    }
  }
  const placed = new Array<number>(wanted.length);
  for (const { start, members } of groups)
    members.forEach((member, offset) => {
      placed[member] = start + offset * step;
    });
  return placed;
}
