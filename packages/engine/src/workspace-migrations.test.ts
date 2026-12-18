import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { INBOX_PROJECT_ID } from "@heedwork/core";
import { getWorkspaceStub } from "./workspace";
import {
  migrateWorkspace,
  WORKSPACE_SCHEMA_VERSION,
} from "./workspace-migrations";

function newWorkspace() {
  return getWorkspaceStub(env, crypto.randomUUID());
}

// The step-by-step chain that built every live workspace up to version 18,
// frozen as it was, so the baseline can be checked against what it produced.
function reconcileWorkspaceColumns(sql: SqlStorage): void {
  const demo = "demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1))";
  for (const [table, column, definition] of [
    ["events", "actor_user", "actor_user TEXT"],
    ["projects", "demo", demo],
    ["items", "demo", demo],
  ]) {
    const hasColumn = sql
      .exec("SELECT 1 FROM pragma_table_info(?) WHERE name = ?", table, column)
      .toArray().length;
    if (!hasColumn) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
  }
}

function ensureHandoffColumns(sql: SqlStorage): void {
  const columns = new Set(
    sql
      .exec<{ name: string }>("SELECT name FROM pragma_table_info('items')")
      .toArray()
      .map(({ name }) => name),
  );
  for (const [name, definition] of [
    ["handoff_options", "TEXT NOT NULL DEFAULT '[]'"],
    ["handoff_answer", "TEXT"],
    ["handoff_answered_at", "TEXT"],
  ]) {
    if (!columns.has(name))
      sql.exec(`ALTER TABLE items ADD COLUMN ${name} ${definition}`);
  }
}

const version18Chain = [
  (sql: SqlStorage) => {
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
        hidden INTEGER NOT NULL DEFAULT 0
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
        ref_url TEXT,
        note TEXT,
        hidden INTEGER NOT NULL DEFAULT 0,
        last_heartbeat_at TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        at TEXT NOT NULL DEFAULT (datetime('now')),
        actor TEXT NOT NULL,
        kind TEXT NOT NULL,
        detail TEXT
      );

      CREATE TABLE push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        keys TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX idx_events_item ON events(item_id, at);
      -- UTC is the read fallback until the first signed-in browser sets a timezone.
      INSERT INTO settings (key, value) VALUES ('guidance', '');
    `);
    sql.exec(
      "INSERT INTO projects (id, name) VALUES (?, 'Inbox')",
      INBOX_PROJECT_ID,
    );
  },
  (sql: SqlStorage) => {
    sql.exec(
      "CREATE INDEX idx_tokens_hash_prefix ON tokens (substr(secret_hash, 1, 16))",
    );
  },
  (sql: SqlStorage) => {
    sql.exec("ALTER TABLE items ADD COLUMN completed_band TEXT");
  },
  (sql: SqlStorage) => {
    sql.exec(`
      CREATE TABLE push_rate_limits (
        token_id TEXT PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
        attempts TEXT NOT NULL
      );
    `);
  },
  (sql: SqlStorage) => {
    sql.exec("ALTER TABLE events ADD COLUMN actor_user TEXT");
  },
  reconcileWorkspaceColumns,
  (sql: SqlStorage) => {
    reconcileWorkspaceColumns(sql);
    sql.exec(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        id TEXT PRIMARY KEY,
        registration TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_consents (
        hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        request TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_grants (
        id TEXT PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE,
        client_name TEXT NOT NULL,
        authorization TEXT NOT NULL,
        resource TEXT NOT NULL,
        code_hash TEXT UNIQUE,
        code_expires_at INTEGER NOT NULL,
        access_expires_at INTEGER,
        refresh_hash TEXT UNIQUE,
        refresh_expires_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS oauth_used_refresh_tokens (
        hash TEXT PRIMARY KEY,
        grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_used_refresh_grant ON oauth_used_refresh_tokens(grant_id);
    `);
  },
  (sql: SqlStorage) => {
    sql.exec(
      "ALTER TABLE items ADD COLUMN acceptance TEXT NOT NULL DEFAULT '[]'",
    );
  },
  ensureHandoffColumns,
  (sql: SqlStorage) => {
    ensureHandoffColumns(sql);
    if (
      !sql
        .exec(
          "SELECT EXISTS(SELECT 1 FROM items WHERE demo = 1) OR EXISTS(SELECT 1 FROM projects WHERE demo = 1) AS present",
        )
        .one().present
    )
      return;
    sql.exec(
      `
        WITH RECURSIVE tree(id, surviving_parent, surviving_depth, next_parent, next_depth) AS (
          SELECT id, NULL, 1, CASE WHEN demo = 0 THEN id END, 1 + (demo = 0)
          FROM items WHERE parent_id IS NULL
          UNION ALL
          SELECT child.id, tree.next_parent, tree.next_depth,
                 CASE WHEN child.demo = 0 THEN child.id ELSE tree.next_parent END,
                 tree.next_depth + (child.demo = 0)
          FROM tree JOIN items AS child ON child.parent_id = tree.id
        )
        UPDATE items SET parent_id = tree.surviving_parent, depth = tree.surviving_depth,
          project_id = CASE WHEN project_id IN (SELECT id FROM projects WHERE demo = 1)
                            THEN ? ELSE project_id END
        FROM tree WHERE items.id = tree.id AND items.demo = 0
          AND (items.parent_id IS NOT tree.surviving_parent
            OR items.depth <> tree.surviving_depth
            OR items.project_id IN (SELECT id FROM projects WHERE demo = 1))
      `,
      INBOX_PROJECT_ID,
    );
    sql.exec("DELETE FROM items WHERE demo = 1");
    sql.exec(
      "UPDATE tokens SET default_project_id = NULL WHERE default_project_id IN (SELECT id FROM projects WHERE demo = 1)",
    );
    sql.exec("DELETE FROM projects WHERE demo = 1");
  },
  (sql: SqlStorage) => {
    sql.exec("ALTER TABLE oauth_grants ADD COLUMN assistant_user TEXT");
  },
  (sql: SqlStorage) => {
    const hasCode = sql
      .exec("SELECT 1 FROM pragma_table_info('projects') WHERE name = 'code'")
      .toArray().length;
    if (!hasCode) sql.exec("ALTER TABLE projects ADD COLUMN code TEXT");
  },
  (sql: SqlStorage) => {
    sql.exec("ALTER TABLE items ADD COLUMN short_title TEXT");
  },
  (sql: SqlStorage) => {
    sql.exec("ALTER TABLE projects ADD COLUMN logo TEXT");
    sql.exec(
      "UPDATE projects SET hidden = 0 WHERE id = ? AND hidden = 1",
      INBOX_PROJECT_ID,
    );
  },
  (sql: SqlStorage) => {
    sql.exec(`
      CREATE TABLE IF NOT EXISTS unwanted_rules (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        example_title TEXT,
        external_key TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        blocked_count INTEGER NOT NULL DEFAULT 0,
        last_blocked_at TEXT,
        last_blocked_agent TEXT
      )
    `);
    const hasMark = sql
      .exec(
        "SELECT 1 FROM pragma_table_info('items') WHERE name = 'unwanted_mark'",
      )
      .toArray().length;
    if (!hasMark) sql.exec("ALTER TABLE items ADD COLUMN unwanted_mark TEXT");
  },
  (sql: SqlStorage) => {
    const hasKept = sql
      .exec("SELECT 1 FROM pragma_table_info('items') WHERE name = 'kept_on'")
      .toArray().length;
    if (!hasKept) sql.exec("ALTER TABLE items ADD COLUMN kept_on TEXT");
  },
  (sql: SqlStorage) => {
    const hasReason = sql
      .exec(
        "SELECT 1 FROM pragma_table_info('items') WHERE name = 'blocked_by_reason_id'",
      )
      .toArray().length;
    if (!hasReason)
      sql.exec("ALTER TABLE items ADD COLUMN blocked_by_reason_id TEXT");
  },
  (sql: SqlStorage) => {
    if (
      !sql
        .exec("SELECT 1 FROM pragma_table_info('projects') WHERE name = 'area'")
        .toArray().length
    )
      sql.exec("ALTER TABLE projects ADD COLUMN area TEXT");
  },
];

function runVersion18Chain(storage: DurableObjectStorage) {
  const { sql } = storage;
  sql.exec("PRAGMA foreign_keys = ON");
  version18Chain.forEach((step, index) =>
    storage.transactionSync(() => {
      step(sql);
      sql.exec(
        `INSERT INTO settings (key, value) VALUES ('schema_version', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        String(index + 1),
      );
    }),
  );
}

/** What version 21 added, removed again to stand in for an older workspace. */
const WITHOUT_VERSION_23 = "DROP TABLE attachments;";

const WITHOUT_VERSION_22 = `
  ${WITHOUT_VERSION_23}
  ALTER TABLE items DROP COLUMN links;
  ALTER TABLE items ADD COLUMN ref_url TEXT;
`;

const WITHOUT_VERSION_21 = `
  ${WITHOUT_VERSION_22}
  DROP TABLE suggestions;
  ALTER TABLE tokens DROP COLUMN add_policy;
`;

/** Tables, their columns, foreign keys and indexes, as SQLite reports them. */
function describeSchema(sql: SqlStorage) {
  const tables = sql
    .exec<{ name: string }>(
      `SELECT name FROM sqlite_schema
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    )
    .toArray()
    .map(({ name }) => name);
  return tables.map((table) => ({
    table,
    columns: sql
      .exec(
        `SELECT name, type, "notnull", dflt_value, pk, hidden
         FROM pragma_table_xinfo(?) ORDER BY cid`,
        table,
      )
      .toArray(),
    foreignKeys: sql
      .exec(
        `SELECT "table", "from", "to", on_update, on_delete
         FROM pragma_foreign_key_list(?) ORDER BY "from"`,
        table,
      )
      .toArray(),
    indexes: sql
      .exec<{ name: string; unique: number; origin: string; partial: number }>(
        `SELECT name, "unique", origin, partial FROM pragma_index_list(?)
         ORDER BY origin, name`,
        table,
      )
      .toArray()
      .map((index) => ({
        // Automatic indexes are numbered in creation order; name them by role.
        ...index,
        name: index.origin === "c" ? index.name : index.origin,
        columns: sql
          .exec(
            `SELECT name, cid, "desc", coll, key FROM pragma_index_xinfo(?)
             ORDER BY seqno`,
            index.name,
          )
          .toArray(),
        sql:
          index.origin === "c"
            ? sql
                .exec<{ sql: string }>(
                  "SELECT sql FROM sqlite_schema WHERE name = ?",
                  index.name,
                )
                .one()
                .sql.replace(/\s+/g, " ")
            : null,
      })),
  }));
}

it("creates a fresh workspace at the current version with Inbox", async () => {
  const stub = newWorkspace();
  expect((await stub.getSettings()).schema_version).toBe(
    WORKSPACE_SCHEMA_VERSION,
  );
  expect(await stub.listProjects()).toEqual([
    {
      id: INBOX_PROJECT_ID,
      name: "Inbox",
      area: null,
      color: null,
      code: null,
      logo: null,
      sort: 0,
      hidden: 0,
    },
  ]);
});

it("creates the schema the version 18 chain produced, without the sample flags", async () => {
  const stub = newWorkspace();
  await runInDurableObject(stub, async (_, { storage }) => {
    const baseline = describeSchema(storage.sql);

    await storage.deleteAll();
    runVersion18Chain(storage);
    const chained = describeSchema(storage.sql);
    for (const table of ["projects", "items"])
      expect(
        chained
          .find((entry) => entry.table === table)!
          .columns.map(({ name }) => name),
      ).toContain("demo");

    // The one step a live version 18 workspace takes.
    migrateWorkspace(storage);
    expect(describeSchema(storage.sql)).toEqual(baseline);
    expect(
      storage.sql
        .exec("SELECT value FROM settings WHERE key = 'schema_version'")
        .one().value,
    ).toBe(String(WORKSPACE_SCHEMA_VERSION));
  });
});

it("drops the sample flags from a version 18 workspace and keeps its data", async () => {
  const stub = newWorkspace();
  await stub.setTimezone("Europe/Tallinn");
  const user = { id: "user", email: "user@example.com", name: "User" };
  const actor = { kind: "human", user } as const;
  const guidance = await stub.setGuidance(actor, "Start with billing");
  const project = await stub.createProject({ name: "Billing" });
  const { item_id } = await stub.addItem(actor, {
    title: "Send invoice",
    project: project.id,
  });
  await stub.flagHandoff(actor, {
    item_id,
    note: "Send this invoice today?",
    options: ["Send today"],
  });
  await stub.answerHandoff(actor, { item_id, text: "Send today" });
  const item = await stub.getItem({ item_id });
  const events = await stub.getItemEvents({ item_id });

  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(`
      ${WITHOUT_VERSION_21}
      ALTER TABLE projects ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
      ALTER TABLE items ADD COLUMN demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0, 1));
      UPDATE settings SET value = '18' WHERE key = 'schema_version';
    `);
  });
  await evictDurableObject(stub);

  expect(await stub.getSettings()).toEqual({
    schema_version: WORKSPACE_SCHEMA_VERSION,
    timezone: "Europe/Tallinn",
    ...guidance,
  });
  expect(await stub.listProjects()).toEqual([
    project,
    expect.objectContaining({ id: INBOX_PROJECT_ID }),
  ]);
  expect(await stub.getItem({ item_id })).toEqual(item);
  expect(await stub.getItemEvents({ item_id })).toEqual(events);
  const columns = await runInDurableObject(stub, (_, { storage: { sql } }) =>
    sql
      .exec(
        `SELECT 1 FROM pragma_table_info('projects') WHERE name = 'demo'
         UNION ALL SELECT 1 FROM pragma_table_info('items') WHERE name = 'demo'`,
      )
      .toArray(),
  );
  expect(columns).toEqual([]);
});

it("adds MCP usage to an existing v19 workspace without touching other data", async () => {
  const stub = newWorkspace();
  const guidance = await stub.setGuidance({ kind: "human" }, "Keep this.");
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(`
      ${WITHOUT_VERSION_21}
      DROP TABLE mcp_usage_daily;
      UPDATE settings SET value = '19' WHERE key = 'schema_version';
    `);
  });
  await evictDurableObject(stub);
  expect(await stub.getGuidance()).toEqual(guidance);
  expect((await stub.getSettings()).schema_version).toBe(
    WORKSPACE_SCHEMA_VERSION,
  );
  expect(await stub.getMcpUsage()).toEqual({
    days: 7,
    totals: { calls: 0, estimated_input_tokens: 0, estimated_output_tokens: 0 },
    tools: [],
    connections: [],
  });
});

it("adds the add policy and suggestions to a v20 workspace and keeps its tokens", async () => {
  const stub = newWorkspace();
  const token = await stub.createToken("Codex");
  const baseline = await runInDurableObject(stub, (_, { storage: { sql } }) => {
    const schema = describeSchema(sql);
    sql.exec(`
      ${WITHOUT_VERSION_21}
      UPDATE settings SET value = '20' WHERE key = 'schema_version';
    `);
    return schema;
  });
  await evictDurableObject(stub);
  expect((await stub.getSettings()).schema_version).toBe(
    WORKSPACE_SCHEMA_VERSION,
  );
  expect(await stub.listTokens()).toEqual([
    expect.objectContaining({ id: token.id, label: "Codex", add_policy: null }),
  ]);
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    expect(describeSchema(sql)).toEqual(baseline);
  });
});

it("migrates v21 item links, nulls, and pending add inputs without changing other data", async () => {
  const stub = newWorkspace();
  const human = { kind: "human" } as const;
  const agent = {
    kind: "agent",
    scope: "report",
    name: "Migrated agent",
  } as const;
  const { item_id } = await stub.addItem(human, {
    title: "Legacy parent",
    note: "Keep it",
    external_key: "legacy",
  });
  const { item_id: child } = await stub.addItem(human, {
    title: "Legacy child",
    parent_id: item_id,
  });
  const { suggestion_id } = await stub.suggestItem(agent, {
    title: "Pending link",
  });
  const previous = await stub.getItem({ item_id });
  const events = await stub.getItemEvents({ item_id });
  const pr = "https://github.com/acme/heed/pull/316?x=a%20b#review";
  const legacyScheme = "mailto:reviewer@example.test";
  const oldBrowserLink =
    "https://example.test/a b?review=ready now#first draft";
  const restoredHref =
    "https://example.test/a%20b?review=ready%20now#first%20draft";
  const { item_id: escaped } = await stub.addItem(human, {
    title: "Escaped link",
  });
  const { suggestion_id: escapedSuggestion } = await stub.suggestItem(agent, {
    title: "Escaped pending link",
  });
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(`${WITHOUT_VERSION_22}
      UPDATE settings SET value = '21' WHERE key = 'schema_version';`);
    sql.exec("UPDATE items SET ref_url = ? WHERE id = ?", pr, item_id);
    sql.exec(
      "UPDATE items SET ref_url = ? WHERE id = ?",
      oldBrowserLink,
      escaped,
    );
    sql.exec(
      "UPDATE suggestions SET input = ? WHERE id = ?",
      JSON.stringify({
        title: "Escaped pending link",
        ref_url: oldBrowserLink,
      }),
      escapedSuggestion!,
    );
    sql.exec(
      "INSERT INTO items (id, project_id, title, ref_url) VALUES (?, ?, ?, ?)",
      "credential-link",
      INBOX_PROJECT_ID,
      "Historic credential URL",
      "https://synthetic-user@example.test/path with spaces",
    );
    sql.exec(
      "UPDATE suggestions SET input = ? WHERE id = ?",
      JSON.stringify({ title: "Pending link", ref_url: legacyScheme }),
      suggestion_id!,
    );
    // Cross the migration's read page with punctuation intact.
    for (let i = 0; i < 103; i++) {
      sql.exec(
        "INSERT INTO items (id, project_id, title, ref_url) VALUES (?, ?, ?, ?)",
        `fixture-${i}`,
        INBOX_PROJECT_ID,
        "Migrate page",
        `https://example.test/a?i=${i}#name`,
      );
    }
  });
  await evictDurableObject(stub);
  const links = JSON.stringify([{ url: pr, label: "PR #316", kind: "pr" }]);
  expect(await stub.getItem({ item_id })).toEqual({ ...previous, links });
  expect(await stub.getItem({ item_id: child })).toMatchObject({
    links: "[]",
    parent_id: item_id,
  });
  expect(await stub.getItemEvents({ item_id })).toEqual(events);
  expect((await stub.getSettings()).schema_version).toBe(
    WORKSPACE_SCHEMA_VERSION,
  );
  expect(await stub.getItem({ link_url: restoredHref })).toMatchObject({
    id: escaped,
    links: JSON.stringify([
      { url: restoredHref, label: "example.test", kind: "link" },
    ]),
  });
  const credentialLink = await stub.getItem({ item_id: "credential-link" });
  expect(JSON.parse(credentialLink.links)).toEqual([
    {
      url: "https://synthetic-user@example.test/path with spaces",
      label: "Link",
      kind: "link",
    },
  ]);
  const acceptedEscaped = await stub.acceptSuggestion(human, {
    suggestion_id: escapedSuggestion!,
  });
  expect(JSON.parse(acceptedEscaped.items[0].links)).toEqual([
    { url: restoredHref, label: "example.test", kind: "link" },
  ]);
  const accepted = await stub.acceptSuggestion(human, {
    suggestion_id: suggestion_id!,
  });
  expect(JSON.parse(accepted.items[0].links)).toEqual([
    { url: legacyScheme, label: "Link", kind: "link" },
  ]);
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    expect(
      sql
        .exec("SELECT id FROM items WHERE json_array_length(links) = 1")
        .toArray(),
    ).toHaveLength(108);
    expect(
      sql
        .exec(
          "SELECT name FROM pragma_table_info('items') WHERE name = 'ref_url'",
        )
        .toArray(),
    ).toEqual([]);
  });
  await evictDurableObject(stub);
  expect(await stub.getItem({ item_id })).toEqual({ ...previous, links });
});

it("leaves a workspace at the current version as it is", async () => {
  const stub = newWorkspace();
  await runInDurableObject(stub, (_, { storage }) => {
    const before = describeSchema(storage.sql);
    storage.sql.exec(
      "UPDATE settings SET value = 'kept' WHERE key = 'guidance'",
    );
    migrateWorkspace(storage);
    expect(describeSchema(storage.sql)).toEqual(before);
    expect(
      storage.sql
        .exec("SELECT value FROM settings WHERE key = 'guidance'")
        .one().value,
    ).toBe("kept");
  });
});

it.each([
  ["17", "Workspace schema v17 is no longer supported"],
  ["5", "Workspace schema v5 is no longer supported"],
  ["0", "Workspace schema v0 is no longer supported"],
  ["x", "Workspace schema vx is no longer supported"],
  ["24", "Workspace schema v24 is newer than this engine supports (v23)"],
])("refuses a workspace at schema version %s", async (version, message) => {
  const stub = newWorkspace();
  await runInDurableObject(stub, (_, { storage }) => {
    storage.sql.exec(
      "UPDATE settings SET value = ? WHERE key = 'schema_version'",
      version,
    );
    expect(() => migrateWorkspace(storage)).toThrow(message);
    // Nothing was changed on the way.
    expect(
      storage.sql
        .exec("SELECT value FROM settings WHERE key = 'schema_version'")
        .one().value,
    ).toBe(version);
  });
});
