import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import {
  INBOX_PROJECT_ID,
  MAX_GUIDANCE_LENGTH,
  MAX_PROJECT_LOGO_LENGTH,
  SettingsSchema,
} from "@heedwork/core";
import { getWorkspaceStub } from "./workspace";

function newWorkspace() {
  return getWorkspaceStub(env, crypto.randomUUID());
}

it("isolates explicitly named workspaces", async () => {
  const first = newWorkspace();
  const second = newWorkspace();
  await first.createProject({ name: "Engineering" });
  expect(await second.listProjects()).toEqual([
    expect.objectContaining({ id: INBOX_PROJECT_ID }),
  ]);
});

it("migrates a fresh object and seeds Inbox", async () => {
  const stub = newWorkspace();
  const settings = await stub.getSettings();
  expect(SettingsSchema.parse(settings)).toEqual({
    schema_version: 18,
    timezone: "UTC",
    guidance: "",
    guidance_updated_at: null,
  });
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
      demo: 0,
    },
  ]);

  const schema = await runInDurableObject(stub, (_, { storage: { sql } }) =>
    sql
      .exec(
        `SELECT name FROM sqlite_master
       WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'
       ORDER BY name`,
      )
      .toArray(),
  );
  expect(schema.map(({ name }) => name)).toEqual([
    "dependencies",
    "events",
    "idx_events_item",
    "idx_oauth_used_refresh_grant",
    "idx_tokens_hash_prefix",
    "items",
    "oauth_clients",
    "oauth_consents",
    "oauth_grants",
    "oauth_used_refresh_tokens",
    "projects",
    "push_rate_limits",
    "push_subscriptions",
    "settings",
    "tokens",
    "unwanted_rules",
  ]);
});

it.each([
  { layout: "version 13", version: 13, dropColumns: [], hasOAuth: true },
  { layout: "version 12", version: 12, dropColumns: [], hasOAuth: true },
  { layout: "version 11", version: 11, dropColumns: [], hasOAuth: true },
  {
    layout: "target branch version 9",
    version: 9,
    dropColumns: [],
    hasOAuth: true,
  },
  {
    layout: "PR branch version 9",
    version: 9,
    dropColumns: [],
    hasOAuth: true,
    hasHandoffColumns: false,
  },
  { layout: "version 8", version: 8, dropColumns: [], hasOAuth: true },
  { layout: "version 7", version: 7, dropColumns: [], hasOAuth: true },
  {
    layout: "version 5 with demo flags",
    version: 5,
    dropColumns: ["events.actor_user"],
    hasOAuth: false,
  },
  {
    layout: "version 5 with actor attribution",
    version: 5,
    dropColumns: ["projects.demo", "items.demo"],
    hasOAuth: false,
  },
  {
    layout: "version 6 with onboarding",
    version: 6,
    dropColumns: [],
    hasOAuth: false,
  },
  {
    layout: "version 6 with OAuth",
    version: 6,
    dropColumns: ["projects.demo", "items.demo"],
    hasOAuth: true,
  },
])(
  "preserves stored data when opening the $layout schema after eviction",
  async ({
    version,
    dropColumns,
    hasOAuth,
    hasHandoffColumns = version >= 9,
  }) => {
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
      options: hasHandoffColumns ? ["Send today"] : undefined,
    });
    if (hasHandoffColumns)
      await stub.answerHandoff(actor, { item_id, text: "Send today" });
    const item = await stub.getItem({ item_id });
    const client = {
      id: "client",
      name: "MCP client",
      redirectUris: ["https://client.example.com/callback"],
      authMethod: "none" as const,
      secretHash: null,
      refresh: false,
    };
    if (hasOAuth) await stub.registerOAuthClient(client);

    // Recreate the schema persisted by the older workspace.
    await runInDurableObject(stub, (_, { storage: { sql } }) => {
      sql.exec("ALTER TABLE projects DROP COLUMN logo");
      sql.exec("UPDATE projects SET hidden = 1 WHERE id = ?", INBOX_PROJECT_ID);
      if (version < 13) sql.exec("ALTER TABLE items DROP COLUMN short_title");
      if (version < 11) {
        if (!hasHandoffColumns)
          sql.exec(`
            ALTER TABLE items DROP COLUMN handoff_options;
            ALTER TABLE items DROP COLUMN handoff_answer;
            ALTER TABLE items DROP COLUMN handoff_answered_at;
          `);
        if (version < 8) sql.exec("ALTER TABLE items DROP COLUMN acceptance");
        for (const path of dropColumns) {
          const [table, column] = path.split(".");
          sql.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
        }
        if (hasOAuth) {
          sql.exec("ALTER TABLE oauth_grants DROP COLUMN assistant_user");
        } else {
          sql.exec(`
            DROP TABLE oauth_used_refresh_tokens;
            DROP TABLE oauth_grants;
            DROP TABLE oauth_consents;
            DROP TABLE oauth_clients;
          `);
        }
      }
      sql.exec(
        "UPDATE settings SET value = ? WHERE key = 'schema_version'",
        String(version),
      );
    });
    await evictDurableObject(stub);

    expect(await stub.getSettings()).toEqual({
      schema_version: 18,
      timezone: "Europe/Tallinn",
      ...guidance,
    });
    expect(await stub.listProjects()).toEqual([
      project,
      expect.objectContaining({ id: INBOX_PROJECT_ID, hidden: 0 }),
    ]);
    expect(await stub.getItem({ item_id })).toEqual(item);
    expect(await stub.getItemEvents({ item_id })).toMatchObject([
      ...(hasHandoffColumns ? [{ kind: "answered" }] : []),
      { kind: "handoff" },
      {
        kind: "created",
        actor: dropColumns.some((column) => column === "events.actor_user")
          ? user.name
          : user,
      },
    ]);
    expect(await stub.findOAuthClient(client.id)).toEqual(
      hasOAuth ? client : null,
    );
  },
);

it("creates, lists, updates and deletes projects", async () => {
  const stub = newWorkspace();
  const project = await stub.createProject({ name: "Dev", color: "#0033ff" });
  expect(project).toEqual({
    area: null,
    id: expect.any(String),
    name: "Dev",
    color: "#0033ff",
    code: null,
    logo: null,
    sort: 0,
    hidden: 0,
    demo: 0,
  });
  const updated = await stub.updateProject(project.id, {
    name: "Engineering",
    sort: -1,
    hidden: 1,
  });
  expect(updated).toEqual({
    ...project,
    name: "Engineering",
    sort: -1,
    hidden: 1,
  });
  expect(await stub.listProjects()).toEqual([
    updated,
    expect.objectContaining({ id: INBOX_PROJECT_ID }),
  ]);
  expect(await stub.updateProject(project.id, { color: null })).toEqual({
    ...updated,
    color: null,
  });
  await stub.deleteProject(project.id);
  expect(await stub.listProjects()).toEqual([
    expect.objectContaining({ id: INBOX_PROJECT_ID }),
  ]);
  // Assert expected throws inside the object to avoid duplicate RPC rejections
  // from the Workers Vitest harness.
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.updateProject(project.id, {})).toThrow(
      "Project not found",
    );
    expect(() => workspace.deleteProject(project.id)).toThrow(
      "Project not found",
    );
  });
});

it("writes a duplicate palette colour back once and leaves hex alone", async () => {
  const stub = newWorkspace();
  const tg = await stub.createProject({
    name: "Trading Game",
    color: "violet",
    sort: 1,
  });
  const dv = await stub.createProject({
    name: "dig.vin",
    color: "violet",
    sort: 2,
  });
  const custom = await stub.createProject({
    name: "Custom",
    color: "#0033ff",
    sort: 3,
  });
  const repaired = await stub.repairProjectColors();
  // A duplicate takes the first unused colour.
  expect(repaired).toEqual([{ ...dv, color: "blue" }]);
  expect(await stub.repairProjectColors()).toEqual([]);
  const stored = new Map(
    (await stub.listProjects()).map(({ id, color }) => [id, color]),
  );
  expect(stored.get(tg.id)).toBe("violet");
  expect(stored.get(dv.id)).toBe("blue");
  expect(stored.get(custom.id)).toBe("#0033ff");
});

it("rejects duplicate project names and protects Inbox", async () => {
  const stub = newWorkspace();
  const dev = await stub.createProject({ name: "Dev" });
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.createProject({ name: "Dev" })).toThrow(
      "UNIQUE constraint",
    );
    expect(() => workspace.updateProject(dev.id, { name: "Inbox" })).toThrow(
      "UNIQUE constraint",
    );
    expect(() =>
      workspace.updateProject(INBOX_PROJECT_ID, { name: "Other" }),
    ).toThrow("Inbox cannot be renamed");
    expect(() => workspace.deleteProject(INBOX_PROJECT_ID)).toThrow(
      "Inbox cannot be deleted",
    );
    expect(() =>
      workspace.updateProject(INBOX_PROJECT_ID, { hidden: 1 }),
    ).toThrow("Inbox cannot be hidden");
  });
});

it("rejects oversized project logos and data URLs outside the supported image formats", async () => {
  const stub = newWorkspace();
  const project = await stub.createProject({ name: "Design" });
  await runInDurableObject(stub, (workspace) => {
    const oversized = `data:image/png;base64,${"A".repeat(MAX_PROJECT_LOGO_LENGTH)}`;
    expect(() =>
      workspace.updateProject(project.id, { logo: oversized }),
    ).toThrow();
    expect(() =>
      workspace.updateProject(project.id, {
        logo: "data:image/svg+xml;base64,AAAA",
      }),
    ).toThrow("Use a WebP or PNG data URL");
    expect(workspace.findProject(project.id).logo).toBeNull();
  });
});

it("enforces project foreign keys and rejects deleting a project with items", async () => {
  const stub = newWorkspace();
  const project = await stub.createProject({ name: "Dev" });
  await runInDurableObject(stub, (workspace, { storage: { sql } }) => {
    expect(() =>
      sql.exec(
        "INSERT INTO items (id, project_id, title) VALUES ('orphan', 'missing', 'Orphan')",
      ),
    ).toThrow("FOREIGN KEY constraint");
    sql.exec(
      "INSERT INTO items (id, project_id, title) VALUES ('item', ?, 'Task')",
      project.id,
    );
    expect(() => workspace.deleteProject(project.id)).toThrow(
      "Project still has items",
    );
  });
  expect(await stub.listProjects()).toContainEqual(project);
});

it("persists guidance and timestamps within the character limit", async () => {
  const stub = newWorkspace();
  expect(await stub.getGuidance()).toEqual({
    guidance: "",
    guidance_updated_at: null,
  });

  const text = "🙂".repeat(MAX_GUIDANCE_LENGTH);
  const saved = await stub.setGuidance({ kind: "human" }, text);
  expect(saved.guidance).toBe(text);
  expect(new Date(saved.guidance_updated_at!).toISOString()).toBe(
    saved.guidance_updated_at,
  );
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.setGuidance({ kind: "human" }, text + "!")).toThrow(
      "at most 2000 characters",
    );
  });
  expect(await stub.getGuidance()).toEqual(saved);

  const cleared = await stub.setGuidance({ kind: "human" }, "");
  expect(cleared.guidance).toBe("");
  expect(cleared.guidance_updated_at! > saved.guidance_updated_at!).toBe(true);
  expect(await stub.getGuidance()).toEqual(cleared);
});

it("accepts IANA timezone names and rejects invalid names and offsets", async () => {
  const stub = newWorkspace();
  await stub.setTimezone("Asia/Kathmandu");
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.setTimezone("Nowhere/Imaginary")).toThrow(
      "IANA timezone",
    );
    expect(() => workspace.setTimezone("+05:45")).toThrow("IANA timezone");
  });
  expect((await stub.getSettings()).timezone).toBe("Asia/Kathmandu");
});

it("returns a compact canvas with bands inherited from ancestors outside the query", async () => {
  const stub = newWorkspace();
  const guidance = await stub.setGuidance(
    { kind: "human" },
    "Start with billing",
  );
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(`
      INSERT INTO items (id, project_id, title, scheduled_on)
      VALUES ('goal', 'inbox', 'Billing', '2000-01-01');
      INSERT INTO items (id, project_id, title, parent_id, depth, ref_url, agent_name)
      VALUES ('task', 'inbox', 'Payment flow', 'goal', 2, NULL, NULL),
             ('child', 'inbox', 'Repair retries', 'task', 3, 'https://example.com/pull/1', 'Builder');
      INSERT INTO items (id, project_id, title, status, completed_at)
      VALUES ('archive', 'inbox', 'Retry tests', 'done', '2000-01-01 00:00:00');
    `);
  });

  expect(
    await stub.getCanvas({
      project: "Inbox",
      query: "RETRIES",
      parent_id: "task",
    }),
  ).toEqual({
    ...guidance,
    items: [
      {
        id: "child",
        title: "Repair retries",
        project: "Inbox",
        has_logo: false,
        status: "queued",
        parent_id: "task",
        ref_url: "https://example.com/pull/1",
        agent_name: "Builder",
        band: "today",
      },
    ],
  });
  expect(
    (await stub.getCanvas({ parent_id: null })).items.map(({ id }) => id),
  ).toEqual(["goal"]);
  expect(
    (await stub.getCanvas({ query: "retry tests", include_done: true })).items,
  ).toMatchObject([{ id: "archive", band: null }]);
  expect((await stub.getCanvas({ limit: 1 })).items).toHaveLength(1);
  expect((await stub.getCanvas({ project: "Missing" })).items).toEqual([]);
});

it("defaults to 50 canvas items and caps larger requests at 200 with open items first", async () => {
  const stub = newWorkspace();
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(`
      WITH RECURSIVE numbers(n) AS (
        VALUES (1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 201
      )
      INSERT INTO items (id, project_id, title) SELECT n, 'inbox', 'Task ' || n FROM numbers
    `);
    sql.exec(`
      UPDATE items SET status = 'done', updated_at = '2099-01-01' WHERE id = '1';
      UPDATE items SET status = 'cancelled', updated_at = '2099-01-01' WHERE id = '2';
    `);
  });
  expect((await stub.getCanvas()).items).toHaveLength(50);
  const { items } = await stub.getCanvas({ limit: 500, include_done: true });
  expect(items).toHaveLength(200);
  expect(items.slice(0, 199).every(({ status }) => status === "queued")).toBe(
    true,
  );
  expect(items[199].status).toBe("done");
});

it("retires legacy demo rows after eviction and retains real descendants and tokens", async () => {
  const stub = newWorkspace();
  const actor = { kind: "human" } as const;
  const demo = await stub.createProject({ name: "Sample project" });
  const root = await stub.addItem(actor, {
    title: "Real goal",
    project: demo.id,
  });
  const sample = await stub.addItem(actor, {
    title: "Sample item",
    parent_id: root.item_id,
  });
  const child = await stub.addItem(actor, {
    title: "Real child",
    parent_id: sample.item_id,
  });
  const token = await stub.createToken("Real token", "report", demo.id);
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec("ALTER TABLE oauth_grants DROP COLUMN assistant_user");
    sql.exec("ALTER TABLE projects DROP COLUMN logo");
    sql.exec("ALTER TABLE items DROP COLUMN short_title");
    sql.exec("UPDATE settings SET value = '9' WHERE key = 'schema_version'");
    sql.exec("UPDATE projects SET demo = 1 WHERE id = ?", demo.id);
    sql.exec("UPDATE items SET demo = 1 WHERE id = ?", sample.item_id);
  });
  await evictDurableObject(stub);
  expect(await stub.listProjects()).toMatchObject([
    { id: INBOX_PROJECT_ID, demo: 0 },
  ]);
  expect(await stub.getItem({ item_id: root.item_id })).toMatchObject({
    project_id: INBOX_PROJECT_ID,
    depth: 1,
    demo: 0,
  });
  expect(await stub.getItem({ item_id: child.item_id })).toMatchObject({
    project_id: INBOX_PROJECT_ID,
    parent_id: root.item_id,
    depth: 2,
    demo: 0,
  });
  const rows = await runInDurableObject(stub, (_, { storage: { sql } }) =>
    sql
      .exec("SELECT id FROM items WHERE demo <> 0 OR id = ?", sample.item_id)
      .toArray(),
  );
  expect(rows).toEqual([]);
  expect(await stub.listTokens()).toMatchObject([
    { id: token.id, default_project_id: null },
  ]);
});
