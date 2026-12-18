import {
  clickableItemLink,
  describeItemLink,
  INBOX_PROJECT_ID,
} from "@heedwork/core";
import { createAttachmentSchema } from "./attachment-ledger.js";
import { createMcpUsageSchema } from "./mcp-usage.js";

/** The schema version `createSchema` writes and every request expects. */
export const WORKSPACE_SCHEMA_VERSION = 23;

/** Creates the current schema in an empty workspace and seeds Inbox. */
function createSchema(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      color TEXT,
      sort INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      -- Badge code; null derives one from the project name.
      code TEXT,
      logo TEXT,
      -- Area membership lives on the project itself.
      area TEXT
    );

    CREATE TABLE items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      parent_id TEXT REFERENCES items(id) ON DELETE CASCADE,
      external_key TEXT UNIQUE,
      title TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      depth INTEGER NOT NULL DEFAULT 1 CHECK (depth BETWEEN 1 AND 3),
      priority INTEGER NOT NULL DEFAULT 5,
      scheduled_on TEXT,
      sort_key REAL,
      layout_pos TEXT NOT NULL DEFAULT '{}',
      locked_fields TEXT NOT NULL DEFAULT '[]',
      time_type TEXT NOT NULL DEFAULT 'flexible',
      time_at TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      handoff INTEGER NOT NULL DEFAULT 0,
      handoff_note TEXT,
      reopen_count INTEGER NOT NULL DEFAULT 0,
      reopen_reason TEXT,
      agent_name TEXT,
      created_by TEXT NOT NULL DEFAULT 'human',
      note TEXT,
      hidden INTEGER NOT NULL DEFAULT 0,
      last_heartbeat_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_band TEXT,
      acceptance TEXT NOT NULL DEFAULT '[]',
      handoff_options TEXT NOT NULL DEFAULT '[]',
      handoff_answer TEXT,
      handoff_answered_at TEXT,
      short_title TEXT,
      unwanted_mark TEXT,
      -- "Keep today" in the rolled-over review: a workspace-local date. No index.
      kept_on TEXT,
      -- The prerequisite a reported block is about. No index: a finish scans.
      blocked_by_reason_id TEXT,
      links TEXT NOT NULL DEFAULT '[]'
    );

    CREATE TABLE dependencies (
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      blocked_by_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      PRIMARY KEY (item_id, blocked_by_id),
      CHECK (item_id <> blocked_by_id)
    );

    CREATE TABLE tokens (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'report',
      default_project_id TEXT REFERENCES projects(id),
      secret_hash TEXT NOT NULL,
      last_used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      -- How this connection's new items are taken; null follows the workspace.
      add_policy TEXT
    );

    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      at TEXT NOT NULL DEFAULT (datetime('now')),
      actor TEXT NOT NULL,
      kind TEXT NOT NULL,
      detail TEXT,
      actor_user TEXT
    );

    CREATE TABLE push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      keys TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE push_rate_limits (
      token_id TEXT PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
      attempts TEXT NOT NULL
    );

    CREATE TABLE oauth_clients (
      id TEXT PRIMARY KEY,
      registration TEXT NOT NULL
    );

    CREATE TABLE oauth_consents (
      hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      request TEXT NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE oauth_grants (
      id TEXT PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
      client_name TEXT NOT NULL,
      authorization TEXT NOT NULL,
      resource TEXT NOT NULL,
      code_hash TEXT UNIQUE,
      code_expires_at INTEGER NOT NULL,
      access_expires_at INTEGER,
      refresh_hash TEXT UNIQUE,
      refresh_expires_at INTEGER,
      assistant_user TEXT
    );

    CREATE TABLE oauth_used_refresh_tokens (
      hash TEXT PRIMARY KEY,
      grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE
    );

    -- "Not wanted" rules checked before agents add items.
    CREATE TABLE unwanted_rules (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      example_title TEXT,
      external_key TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      blocked_count INTEGER NOT NULL DEFAULT 0,
      last_blocked_at TEXT,
      last_blocked_agent TEXT
    );

    CREATE INDEX idx_events_item ON events(item_id, at);
    CREATE INDEX idx_tokens_hash_prefix ON tokens (substr(secret_hash, 1, 16));
    CREATE INDEX idx_oauth_used_refresh_grant ON oauth_used_refresh_tokens(grant_id);

  `);
  createMcpUsageSchema(sql);
  createSuggestionsTable(sql);
  createAttachmentSchema(sql);
  seedWorkspace(sql);
}

function seedWorkspace(sql: SqlStorage) {
  // UTC is the read fallback until the first signed-in browser sets a timezone.
  sql.exec("INSERT INTO settings (key, value) VALUES ('guidance', '')");
  sql.exec(
    "INSERT INTO projects (id, name) VALUES (?, 'Inbox')",
    INBOX_PROJECT_ID,
  );
}

/**
 * Agents' new items waiting for the user's approval (the "Suggest" add
 * policy). Expiry is derived from created_at; rows are pruned on writes.
 */
function createSuggestionsTable(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE suggestions (
      id TEXT PRIMARY KEY,
      token_id TEXT,
      agent TEXT NOT NULL,
      title TEXT NOT NULL,
      short_title TEXT,
      note TEXT,
      project_id TEXT,
      project TEXT,
      parent_id TEXT,
      scheduled_on TEXT,
      priority INTEGER,
      reason TEXT,
      -- The add_item arguments, replayed exactly on accept.
      input TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `);
}

/**
 * Version 21 added the add policy and suggestions. Workspaces at version 20
 * take this one step.
 */
function addSuggestions(sql: SqlStorage): void {
  sql.exec("ALTER TABLE tokens ADD COLUMN add_policy TEXT");
  createSuggestionsTable(sql);
}

// v21's anchor used the parsed href, including escapes added by URL.parse.
// Retain already usable values exactly. Restore the browser's safe href for
// parseable legacy spelling such as a literal space in a path; unsupported
// protocols or user information remain stored but are never clickable.
function legacyItemLinkUrl(value: string): string {
  if (clickableItemLink(value)) return value;
  const href = URL.parse(value)?.href;
  return href && clickableItemLink(href) ? href : value;
}

/** v22 replaces the single reference without changing other item fields. */
function migrateItemLinks(sql: SqlStorage): void {
  sql.exec("ALTER TABLE items ADD COLUMN links TEXT NOT NULL DEFAULT '[]'");
  let after: string | undefined;
  while (true) {
    const rows = sql
      .exec<{ id: string; ref_url: string }>(
        `SELECT id, ref_url FROM items WHERE ${after === undefined ? "" : "id > ? AND "}
         ref_url IS NOT NULL ORDER BY id LIMIT 100`,
        ...(after === undefined ? [] : [after]),
      )
      .toArray();
    for (const { id, ref_url } of rows) {
      sql.exec(
        "UPDATE items SET links = ? WHERE id = ?",
        JSON.stringify([describeItemLink({ url: legacyItemLinkUrl(ref_url) })]),
        id,
      );
    }
    if (rows.length < 100) break;
    after = rows.at(-1)!.id;
  }
  sql.exec("ALTER TABLE items DROP COLUMN ref_url");

  // Pending adds are saved as input JSON and replayed later. Rewrite only
  // their old link field, in the same schema transaction.
  after = undefined;
  while (true) {
    const rows = sql
      .exec<{ id: string; input: string }>(
        `SELECT id, input FROM suggestions WHERE ${after === undefined ? "" : "id > ? AND "}
         json_type(input, '$.ref_url') IS NOT NULL ORDER BY id LIMIT 100`,
        ...(after === undefined ? [] : [after]),
      )
      .toArray();
    for (const { id, input } of rows) {
      const { ref_url, ...fields } = JSON.parse(input) as Record<
        string,
        unknown
      >;
      if (typeof ref_url === "string")
        fields.links = [{ url: legacyItemLinkUrl(ref_url) }];
      sql.exec(
        "UPDATE suggestions SET input = ? WHERE id = ?",
        JSON.stringify(fields),
        id,
      );
    }
    if (rows.length < 100) break;
    after = rows.at(-1)!.id;
  }
}

/**
 * Version 19 dropped the sample-data flags. Workspaces still at version 18
 * have them, with every row already 0, and take this one step.
 */
function dropSampleFlags(sql: SqlStorage): void {
  sql.exec(`
    ALTER TABLE projects DROP COLUMN demo;
    ALTER TABLE items DROP COLUMN demo;
  `);
}

function writeVersion(sql: SqlStorage): void {
  sql.exec(
    `INSERT INTO settings (key, value) VALUES ('schema_version', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    String(WORKSPACE_SCHEMA_VERSION),
  );
}

/**
 * Brings the workspace to `WORKSPACE_SCHEMA_VERSION` before any request is
 * served: an empty one gets the current schema, version 18 first drops the
 * sample flags, versions 18 and 19 get MCP measurement, and versions 18 to
 * 20 get the add policy and suggestions, then v18–21 replace the single
 * reference URL with the item links column. Versions 18–22 then gain the
 * attachment ledger. A workspace
 * already at the current version is left alone; other versions are refused.
 */
export function migrateWorkspace(storage: DurableObjectStorage): void {
  const { sql } = storage;
  sql.exec("PRAGMA foreign_keys = ON");

  const hasSettings =
    sql
      .exec(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'",
      )
      .toArray().length > 0;
  if (!hasSettings) {
    storage.transactionSync(() => {
      createSchema(sql);
      writeVersion(sql);
    });
    return;
  }

  const stored = sql
    .exec<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'schema_version'",
    )
    .toArray()[0]?.value;
  const version = Number(stored ?? 0);
  if (version === WORKSPACE_SCHEMA_VERSION) return;
  if (Number.isInteger(version) && version >= 18 && version <= 22) {
    storage.transactionSync(() => {
      if (version === 18) dropSampleFlags(sql);
      if (version < 20) createMcpUsageSchema(sql);
      if (version < 21) addSuggestions(sql);
      if (version < 22) migrateItemLinks(sql);
      createAttachmentSchema(sql);
      writeVersion(sql);
    });
    return;
  }
  throw new Error(
    Number.isSafeInteger(version) && version > WORKSPACE_SCHEMA_VERSION
      ? `Workspace schema v${version} is newer than this engine supports (v${WORKSPACE_SCHEMA_VERSION})`
      : `Workspace schema v${stored ?? 0} is no longer supported`,
  );
}

/** Keep external object cleanup evidence across a complete workspace reset. */
export function resetWorkspaceWithAttachments(storage: DurableObjectStorage) {
  const { sql } = storage;
  storage.transactionSync(() => {
    sql.exec("PRAGMA defer_foreign_keys = ON");
    // Removing items first tombstones their objects, including uploads in flight.
    sql.exec("DELETE FROM items");
    const tables = sql
      .exec<{ name: string }>(
        `SELECT name FROM sqlite_schema WHERE type = 'table'
         AND name <> 'attachments'
         AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'`,
      )
      .toArray();
    for (const { name } of tables) {
      // SQLite identifiers can contain quotes; do not address reserved storage tables.
      sql.exec(`DELETE FROM "${name.replaceAll('"', '""')}"`);
    }
    // SQLite-backed Durable Objects can clear KV in this same SQL transaction.
    for (;;) {
      const keys = Array.from(storage.kv.list({ limit: 128 }), ([key]) => key);
      if (!keys.length) break;
      for (const key of keys) storage.kv.delete(key);
    }
    seedWorkspace(sql);
    writeVersion(sql);
  });
}
