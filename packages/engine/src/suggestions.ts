import {
  AddPolicySchema,
  DEFAULT_ADD_POLICY,
  SUGGESTION_TTL_MS,
} from "@heedwork/core";
import type { AddItemInput, AddPolicy, Suggestion } from "@heedwork/core";

type SuggestionRow = Suggestion & { input: string };

const SUGGESTION_COLUMNS =
  "id, token_id, agent, title, short_title, note, project_id, project, parent_id, scheduled_on, priority, reason, created_at";

/** Suggestions made before this instant have expired. */
export function suggestionCutoff(now: number): string {
  return new Date(now - SUGGESTION_TTL_MS).toISOString();
}

/** The workspace's add policy: the stored setting, else the default. */
export function workspaceAddPolicy(sql: SqlStorage): AddPolicy {
  const stored = sql
    .exec<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'add_policy'",
    )
    .toArray()[0]?.value;
  return AddPolicySchema.catch(DEFAULT_ADD_POLICY).parse(stored);
}

/** A token's own add policy, or null when it follows the workspace. */
export function tokenAddPolicy(
  sql: SqlStorage,
  tokenId: string | undefined,
): AddPolicy | null {
  if (!tokenId) return null;
  const stored = sql
    .exec<{ add_policy: string | null }>(
      "SELECT add_policy FROM tokens WHERE id = ?",
      tokenId,
    )
    .toArray()[0]?.add_policy;
  return AddPolicySchema.nullable()
    .catch(null)
    .parse(stored ?? null);
}

/** Drops expired suggestions. Returns whether any were dropped. */
export function pruneSuggestions(sql: SqlStorage, now: number): boolean {
  return (
    sql.exec(
      "DELETE FROM suggestions WHERE created_at <= ?",
      suggestionCutoff(now),
    ).rowsWritten > 0
  );
}

/** Pending suggestions, newest first. Expired ones are never listed. */
export function listSuggestions(sql: SqlStorage, now: number): Suggestion[] {
  return sql
    .exec<Suggestion>(
      `SELECT ${SUGGESTION_COLUMNS} FROM suggestions
        WHERE created_at > ? ORDER BY created_at DESC, id`,
      suggestionCutoff(now),
    )
    .toArray();
}

/** One pending suggestion with the add_item arguments it carries. */
export function findSuggestion(
  sql: SqlStorage,
  id: string,
  now: number,
): (Suggestion & { input: AddItemInput }) | undefined {
  const row = sql
    .exec<SuggestionRow>(
      `SELECT ${SUGGESTION_COLUMNS}, input FROM suggestions
        WHERE id = ? AND created_at > ?`,
      id,
      suggestionCutoff(now),
    )
    .toArray()[0];
  return row && { ...row, input: JSON.parse(row.input) as AddItemInput };
}

/** The pending suggestion this connection already made with the same title. */
export function findSameSuggestion(
  sql: SqlStorage,
  owner: { token_id: string | null; agent: string },
  title: string,
  now: number,
): string | undefined {
  return sql
    .exec<{ id: string }>(
      `SELECT id FROM suggestions
        WHERE created_at > ? AND lower(trim(title)) = lower(trim(?))
          AND (token_id = ? OR (token_id IS NULL AND ? IS NULL AND agent = ?))
        LIMIT 1`,
      suggestionCutoff(now),
      title,
      owner.token_id,
      owner.token_id,
      owner.agent,
    )
    .toArray()[0]?.id;
}

/** Pending suggestions one connection has made. */
export function countPendingSuggestions(
  sql: SqlStorage,
  owner: { token_id: string | null; agent: string },
  now: number,
): number {
  return sql
    .exec<{ count: number }>(
      `SELECT COUNT(*) AS count FROM suggestions
        WHERE created_at > ?
          AND (token_id = ? OR (token_id IS NULL AND ? IS NULL AND agent = ?))`,
      suggestionCutoff(now),
      owner.token_id,
      owner.token_id,
      owner.agent,
    )
    .one().count;
}

export function insertSuggestion(
  sql: SqlStorage,
  suggestion: Suggestion,
  input: AddItemInput,
): void {
  const row: SuggestionRow = { ...suggestion, input: JSON.stringify(input) };
  const columns = Object.keys(row);
  sql.exec(
    `INSERT INTO suggestions (${columns.join(", ")})
     VALUES (${columns.map(() => "?").join(", ")})`,
    ...Object.values(row),
  );
}
