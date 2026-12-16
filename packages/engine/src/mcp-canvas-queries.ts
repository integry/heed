import { StatusSchema } from "@heedwork/core";
import type { Actor } from "@heedwork/core";
import { z } from "zod";

const timestamp = z.iso
  .datetime({ offset: true })
  .regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/);
const itemId = z.string().trim().min(1).max(120);

export const McpListItemsSchema = z.strictObject({
  project_ids: z.array(itemId).min(1).max(16).optional(),
  statuses: z.array(StatusSchema).min(1).max(5).optional(),
  parent_id: itemId.nullable().optional(),
  query: z.string().trim().min(1).max(120).optional(),
  updated_from: timestamp
    .optional()
    .describe("Inclusive timestamp with a timezone"),
  updated_before: timestamp
    .optional()
    .describe("Exclusive timestamp with a timezone"),
  include_done: z.boolean().default(false),
  include_hidden: z.boolean().default(false),
  limit: z.int().min(1).max(50).default(20),
  cursor: z.string().min(1).max(1024).optional(),
});

type ListQuery = z.output<typeof McpListItemsSchema>;

type ItemSummary = {
  id: string;
  project_id: string;
  parent_id: string | null;
  title: string;
  short_title: string | null;
  status: string;
  updated_at: string;
};

const cursorSchema = z.tuple([
  z.string(),
  z.iso.datetime({ precision: 3 }),
  z.string().min(1),
]);

async function cursorScope(
  workspaceId: string,
  actor: Actor,
  filter: readonly unknown[],
): Promise<string> {
  const identity =
    actor.kind === "agent"
      ? [actor.kind, actor.scope, actor.token_id ?? actor.name, actor.user?.id]
      : [actor.kind, actor.user?.id];
  const value = new TextEncoder().encode(
    JSON.stringify([1, workspaceId, identity, filter]),
  );
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", value)),
    (value) => value.toString(16).padStart(2, "0"),
  ).join("");
}

function decodeCursor(cursor: string, scope: string) {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
    const decoded = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const [bound, updated, id] = cursorSchema.parse(
      JSON.parse(
        new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
          Uint8Array.from(decoded, (value) => value.charCodeAt(0)),
        ),
      ),
    );
    if (bound !== scope) throw new Error();
    return { updated, id };
  } catch {
    throw new Error(
      "Invalid cursor. Reuse the same filters and connection, or start a new page without cursor.",
    );
  }
}

function encodeCursor(scope: string, item: ItemSummary): string {
  const encoded = new TextEncoder().encode(
    JSON.stringify([scope, item.updated_at, item.id]),
  );
  return btoa(String.fromCharCode(...encoded))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const normalizedSet = (value: string[] | undefined) =>
  value ? [...new Set(value)].sort() : null;

// Both Heed's ISO timestamps and SQLite default timestamps are normalized to
// UTC milliseconds. Missing/unparseable timestamps are not part of this view.
const normalizedUpdatedAt = "strftime('%Y-%m-%dT%H:%M:%fZ', i.updated_at)";

export async function listMcpItems(
  sql: SqlStorage,
  workspaceId: string,
  actor: Actor,
  input: ListQuery,
) {
  if (
    !input.project_ids &&
    !input.statuses &&
    input.parent_id === undefined &&
    !input.query &&
    !input.updated_from &&
    !input.updated_before
  ) {
    throw new Error(
      "Narrow the lookup with project_ids, statuses, parent_id, query, updated_from or updated_before.",
    );
  }
  const projects = normalizedSet(input.project_ids);
  const statuses = normalizedSet(input.statuses);
  const from = input.updated_from
    ? new Date(input.updated_from).toISOString()
    : null;
  const before = input.updated_before
    ? new Date(input.updated_before).toISOString()
    : null;
  if (from && before && from >= before)
    throw new Error("updated_from must be earlier than updated_before.");

  const constrainParent = input.parent_id !== undefined;
  const includeDone = statuses !== null || input.include_done;
  const scope = await cursorScope(workspaceId, actor, [
    projects,
    statuses,
    constrainParent,
    input.parent_id,
    input.query,
    from,
    before,
    includeDone,
    input.include_hidden,
  ]);
  const cursor = input.cursor ? decodeCursor(input.cursor, scope) : null;
  // Only requested columns are selected. Narrowing and pagination are applied
  // in SQL before any item with notes/history can cross the Workspace boundary.
  const rows = sql
    .exec<ItemSummary>(
      `SELECT i.id, i.project_id, i.parent_id, i.title, i.short_title, i.status,
              ${normalizedUpdatedAt} AS updated_at
       FROM items i JOIN projects p ON p.id = i.project_id
       WHERE (?1 IS NULL OR i.project_id IN (SELECT value FROM json_each(?1)))
         AND (?2 IS NULL OR i.status IN (SELECT value FROM json_each(?2)))
         AND (?3 = 0 OR i.parent_id IS ?4)
         AND (?5 IS NULL OR instr(lower(i.title), lower(?5)) > 0
              OR instr(lower(coalesce(i.short_title, '')), lower(?5)) > 0)
         AND (?6 OR i.status NOT IN ('done', 'cancelled'))
         AND (?7 OR (i.hidden = 0 AND p.hidden = 0))
         AND ${normalizedUpdatedAt} IS NOT NULL
         AND (?8 IS NULL OR ${normalizedUpdatedAt} >= ?8)
         AND (?9 IS NULL OR ${normalizedUpdatedAt} < ?9)
         AND (?10 IS NULL OR ${normalizedUpdatedAt} < ?10
              OR (${normalizedUpdatedAt} = ?10 AND i.id > ?11))
       ORDER BY updated_at DESC, i.id ASC
       LIMIT ?12`,
      projects ? JSON.stringify(projects) : null,
      statuses ? JSON.stringify(statuses) : null,
      Number(constrainParent),
      input.parent_id ?? null,
      input.query ?? null,
      Number(includeDone),
      Number(input.include_hidden),
      from,
      before,
      cursor?.updated ?? null,
      cursor?.id ?? null,
      input.limit + 1,
    )
    .toArray();
  const items = rows.slice(0, input.limit);
  return {
    items,
    next_cursor:
      rows.length > input.limit ? encodeCursor(scope, items.at(-1)!) : null,
  };
}
