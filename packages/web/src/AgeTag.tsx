import {
  daysInToday,
  isRolledOver,
  type Item,
  type workspaceCalendar,
} from "@heedwork/core";

/**
 * The one age rule for every list and the item card: the tag shows only while
 * the item is rolled over (`isRolledOver`), with its true age in Today. A kept
 * or younger item shows no tag. Null when there is no tag to show.
 */
export function rolledOverAge(
  item: Item,
  items: ReadonlyMap<string, Item>,
  calendar: ReturnType<typeof workspaceCalendar>,
): number | null {
  return isRolledOver(item, items, calendar)
    ? daysInToday(item, items, calendar)
    : null;
}

/** The "3d" age tag of a rolled-over item, shared by the lists and the card. */
export function AgeTag({ days, id }: { days: number | null; id?: string }) {
  if (days === null) return null;
  const label = `In Today for ${days} ${days === 1 ? "day" : "days"}`;
  return (
    <span
      id={id}
      className="attention-age"
      data-rolled-over
      title={label}
      aria-label={label}
    >
      {days}d
    </span>
  );
}
