import { openPrerequisites, readiness } from "@heedwork/core";
import type { Item, ItemReference } from "@heedwork/core";

/** Agent responses list at most this many related items, with a count. */
export const MAX_DEPENDENCY_REFERENCES = 5;

type Prerequisite = Pick<
  Item,
  "id" | "title" | "status" | "completed_at" | "updated_at"
> & { item_id: string };

function reference({ id, title }: Pick<Item, "id" | "title">): ItemReference {
  return { id, title: title.slice(0, 200) };
}

/** The first few references and, when cut, the full count. */
export function boundedReferences(
  rows: readonly Pick<Item, "id" | "title">[],
): {
  references: ItemReference[];
  count?: number;
} {
  return {
    references: rows.slice(0, MAX_DEPENDENCY_REFERENCES).map(reference),
    ...(rows.length > MAX_DEPENDENCY_REFERENCES && { count: rows.length }),
  };
}

/** `unblocked` (and `unblocked_count`) for a response, empty when none. */
export function unblockedFields(rows: readonly Pick<Item, "id" | "title">[]): {
  unblocked?: ItemReference[];
  unblocked_count?: number;
} {
  if (rows.length === 0) return {};
  const { references, count } = boundedReferences(rows);
  return {
    unblocked: references,
    ...(count !== undefined && { unblocked_count: count }),
  };
}

/** The prerequisites of each listed item, read through the edge primary key. */
export function readPrerequisites(
  sql: SqlStorage,
  ids: readonly string[],
): Map<string, Prerequisite[]> {
  const byItem = new Map<string, Prerequisite[]>();
  if (ids.length === 0) return byItem;
  const rows = sql
    .exec<Prerequisite>(
      `SELECT d.item_id, i.id, i.title, i.status, i.completed_at, i.updated_at
       FROM dependencies d JOIN items i ON i.id = d.blocked_by_id
       WHERE d.item_id IN (SELECT value FROM json_each(?))
       ORDER BY i.title, i.id`,
      JSON.stringify(ids),
    )
    .toArray();
  for (const row of rows) {
    if (!byItem.has(row.item_id)) byItem.set(row.item_id, []);
    byItem.get(row.item_id)!.push(row);
  }
  return byItem;
}

/**
 * `waiting_on` for an item with open prerequisites, or `ready: true` for one
 * whose last prerequisite finished within the last 24 hours.
 */
export function dependencyFields(
  item: Pick<Item, "id" | "status">,
  prerequisites: readonly Prerequisite[] | undefined,
  now: number,
): { waiting_on?: ItemReference[]; waiting_on_count?: number; ready?: true } {
  if (!prerequisites?.length) return {};
  const items = new Map(prerequisites.map((row) => [row.id, row]));
  const edges = prerequisites.map(({ id }) => ({
    item_id: item.id,
    blocked_by_id: id,
  }));
  const open = openPrerequisites(item, items, edges);
  if (open.length && item.status !== "done" && item.status !== "cancelled") {
    const { references, count } = boundedReferences(open);
    return {
      waiting_on: references,
      ...(count !== undefined && { waiting_on_count: count }),
    };
  }
  return readiness(item, items, edges, now) ? { ready: true } : {};
}

/**
 * The open items that wait on `id` and have no other open prerequisite. Read
 * after `id` is saved as done or cancelled, these are the ones it unblocked.
 */
export function readUnblocked(
  sql: SqlStorage,
  id: string,
): Pick<Item, "id" | "title">[] {
  return sql
    .exec<Pick<Item, "id" | "title">>(
      `SELECT i.id, i.title FROM dependencies d JOIN items i ON i.id = d.item_id
       WHERE d.blocked_by_id = ?1 AND i.status NOT IN ('done', 'cancelled')
         AND NOT EXISTS (
           SELECT 1 FROM dependencies other
           JOIN items p ON p.id = other.blocked_by_id
           WHERE other.item_id = i.id AND p.status NOT IN ('done', 'cancelled')
         )
       ORDER BY i.title, i.id`,
      id,
    )
    .toArray();
}
