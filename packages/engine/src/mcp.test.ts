import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { beforeEach, expect, it } from "vitest";
import { fetchOpen } from "./worker-test-helpers";
import { getWorkspaceStub } from "./workspace";

const workspace = getWorkspaceStub(env, "default");
const human = { kind: "human" } as const;
// These tests cover agents adding directly; suggestions.test.ts covers the
// other add policies.
beforeEach(async () => {
  await workspace.setAddPolicy(human, { policy: "free" });
});

const bindings = {
  ...env,
  TOKEN_RATE_LIMITER: { limit: async () => ({ success: true }) },
};

function postMcp(
  token: string,
  method: string,
  params: object = {},
  headers: Record<string, string> = {},
) {
  return fetchOpen(
    new Request("https://heed.test/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    bindings,
  );
}

async function rpc<T>(...request: Parameters<typeof postMcp>) {
  const response = await postMcp(...request);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain("application/json");
  expect(response.headers.has("Mcp-Session-Id")).toBe(false);
  const body = await response.json<{ result: T; error?: object }>();
  expect(body.error).toBeUndefined();
  return body.result;
}

function call(token: string, name: string, args: object = {}) {
  return rpc<{
    structuredContent: { item_id?: string; guidance_updated_at: string | null };
    content: { type: string; text: string }[];
    isError?: boolean;
  }>(token, "tools/call", { name, arguments: args });
}

it("initializes with current guidance and lists the report-scope tools", async () => {
  const { token } = await workspace.createToken("Reader");
  const initialize = () =>
    rpc<{ instructions: string; protocolVersion: string }>(
      token,
      "initialize",
      {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      },
    );

  await workspace.setGuidance(human, "Schedule billing for today.");
  const initial = await initialize();
  expect(initial.protocolVersion).toBe("2025-11-25");
  expect(initial.instructions).toContain("mark it active when you start");
  expect(initial.instructions).toMatch(/Schedule billing for today\.$/);
  await workspace.setGuidance(human, "Park billing in the backlog.");
  expect((await initialize()).instructions).toMatch(
    /Park billing in the backlog\.$/,
  );

  const { tools } = await rpc<{
    tools: { name: string; description: string; inputSchema: object }[];
  }>(token, "tools/list");
  expect(tools.map(({ name }) => name).sort()).toEqual([
    "add_item",
    "create_project",
    "flag_handoff",
    "get_canvas",
    "get_item",
    "list_items",
    "list_projects",
    "reopen_item",
    "report_progress",
    "set_dependency",
    "set_guidance",
    "update_item",
    "update_items",
  ]);
  for (const tool of tools) {
    expect(tool.description.length).toBeGreaterThan(50);
    expect(tool.inputSchema).toMatchObject({
      type: "object",
      additionalProperties: false,
    });
  }
  expect(tools.find(({ name }) => name === "add_item")).toMatchObject({
    description:
      'Add work to the user\'s view. Use it when you start something that has no item yet, when you split a task into parts (pass parent_id), or when you discover follow-up work that should not be forgotten (leave it in the backlog). Look up matching work with list_items first to avoid duplicates, and pass external_key (PR URL or repo#branch) so retries update the same item. project takes a project name or ID; call create_project first if it does not exist. Supply a short_title of up to 24 characters for the radar when the title is longer than 24 characters. When the work has a clear finish line, pass acceptance: up to eight short, checkable "done when" statements. Never add the kinds of items listed in not_wanted; an add the user does not want is refused, and must not be retried or rephrased. Pass reason: one short line on why the user needs the item. Depending on the user\'s add policy (adding_items in get_canvas), a new item may be queued as a suggestion for the user\'s approval (added: false, suggested: true) or not taken (status: "rejected_by_policy"). These are not errors: follow the instruction in the reply, and never retry, rephrase or re-attach the item. Updates to existing items always work.',
    inputSchema: {
      properties: {
        acceptance: {
          type: "array",
          maxItems: 8,
          items: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    },
  });
  expect(tools.find(({ name }) => name === "flag_handoff")).toMatchObject({
    description:
      "Use when the user must decide or provide something before the work can continue or be trusted: a decision, a review, a credential, a manual step. Say exactly what you need in the note, phrased so it can be answered in one line. When there are obvious answers, pass up to four as options. The user's reply comes back as handoff_answer on your next report_progress for the item; while you wait, report on it no more than once a minute. Set notify to true only if the user's guidance says this kind of thing is worth interrupting them for; a notification reaches their phone immediately. When in doubt, flag without notifying.",
    inputSchema: {
      properties: {
        options: {
          type: "array",
          maxItems: 4,
          items: { type: "string", minLength: 1, maxLength: 60 },
        },
      },
    },
  });
  expect(tools.find(({ name }) => name === "report_progress")).toMatchObject({
    description:
      'Tell the user what you are working on. Call this (1) when you start work, with status "active"; (2) after each meaningful step, or at least every 10 minutes during long work, with a one-line note, and attach the PR or preview in links as soon as it opens; (3) when you finish, with status "done", the PR or issue in links, and as evidence the actual output that shows the item\'s acceptance criteria are met (test summary, CI result), copied rather than paraphrased; (4) when you cannot continue, with status "blocked" and a note that says what is blocking. If the work is waiting on another Heed item, never report a bare blocked: pass that item as blocked_by_id (or use set_dependency, and the item shows as Waiting), so the block clears itself when that item is done, cancelled or deleted. A bare blocked is only for external problems. If no item exists for the work yet, call add_item first. Always pass a stable agent_name. Use link_url only when matching an existing item by its exact attached URL.',
    inputSchema: {
      properties: {
        evidence: { type: "string", maxLength: 4_000 },
        blocked_by_id: { type: "string" },
      },
    },
  });
  // Work that waits on another item must not be a bare, unexplained block.
  expect(initial.instructions).toContain(
    "If work is waiting on another Heed item, use set_dependency or report blocked with blocked_by_id, never a bare blocked",
  );
  expect(
    tools.find(({ name }) => name === "set_dependency")?.description,
  ).toContain("never a bare blocked status");
  expect(
    tools.find(({ name }) => name === "report_progress")?.description,
  ).toContain("A bare blocked is only for external problems.");
});

it("serves discovery and tool calls over the 2026 per-request protocol in JSON", async () => {
  const { token } = await workspace.createToken("MCP client");
  await workspace.setGuidance(human, "Escalate production outages.");
  const version = "2026-07-28";
  function send<T>(method: string, params: object = {}, toolName?: string) {
    return rpc<T>(
      token,
      method,
      {
        ...params,
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: version,
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
      },
      {
        Accept: "application/json",
        "MCP-Protocol-Version": version,
        "Mcp-Method": method,
        ...(toolName && { "Mcp-Name": toolName }),
      },
    );
  }

  expect(await send("server/discover")).toMatchObject({
    instructions: expect.stringContaining("Escalate production outages."),
    supportedVersions: [version],
  });
  expect(
    await send("tools/call", { name: "get_canvas" }, "get_canvas"),
  ).toMatchObject({
    structuredContent: { guidance: "Escalate production outages.", items: [] },
  });
  expect(
    await send(
      "tools/call",
      { name: "list_items", arguments: { statuses: ["active"] } },
      "list_items",
    ),
  ).toMatchObject({ structuredContent: { items: [], next_cursor: null } });
});

it("executes each tool through the authenticated workspace RPC", async () => {
  const { token } = await workspace.createToken("Builder", "steer");
  const saved = (
    await call(token, "set_guidance", { text: "Prioritize billing." })
  ).structuredContent;
  expect(saved).toMatchObject({
    guidance: "Prioritize billing.",
    guidance_updated_at: expect.any(String),
  });

  async function run(name: string, args: object = {}) {
    const result = await call(token, name, args);
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent.guidance_updated_at).toBe(
      saved.guidance_updated_at,
    );
    expect(JSON.parse(result.content[0].text)).toEqual(
      result.structuredContent,
    );
    return result.structuredContent;
  }

  const { item_id } = await run("add_item", {
    title: "Initial",
    external_key: "billing",
    acceptance: ["Invoice can be paid"],
  });
  const acceptance = ["Invoice can be paid", "Payment receipt is sent"];
  await run("update_item", {
    item_id,
    title: "Billing integration",
    acceptance,
  });
  expect(
    await run("report_progress", {
      external_key: "billing",
      status: "active",
      agent_name: "Build agent",
      evidence: "Build started",
    }),
  ).toMatchObject({ ignored_fields: ["evidence"] });
  expect(
    await run("get_canvas", {
      project: "Inbox",
      query: "billing",
      parent_id: null,
    }),
  ).toMatchObject({
    guidance: "Prioritize billing.",
    items: [
      {
        id: item_id,
        title: "Billing integration",
        status: "active",
        agent_name: "Build agent",
        band: "today",
        acceptance,
      },
    ],
  });

  const blocker = await run("add_item", { title: "Approval" });
  expect(
    await run("set_dependency", {
      item_id,
      blocked_by_id: blocker.item_id,
      action: "add",
    }),
  ).toMatchObject({
    dependency: { item_id, blocked_by_id: blocker.item_id, action: "add" },
  });
  await run("flag_handoff", {
    item_id,
    note: "Please approve the billing changes",
  });
  const evidence = "Payment tests: 8 passed";
  await run("report_progress", { item_id, status: "done", evidence });
  expect(await workspace.getItemEvents({ item_id: item_id! })).toContainEqual(
    expect.objectContaining({
      kind: "status",
      detail: JSON.stringify({ old: "active", new: "done", evidence }),
    }),
  );
  expect(await run("get_canvas", { query: "billing" })).toMatchObject({
    items: [],
  });
  expect(
    await run("get_canvas", { query: "billing", include_done: true }),
  ).toMatchObject({
    items: [{ id: item_id, status: "done" }],
  });
  await run("reopen_item", {
    external_key: "billing",
    reason: "Follow-up requested",
  });
  expect(await run("get_canvas", { query: "billing" })).toMatchObject({
    items: [{ id: item_id, status: "queued" }],
  });
});

it("keeps canvas responses bounded when criteria make a page too large", async () => {
  const { token } = await workspace.createToken("Reader");
  const acceptance = Array<string>(8).fill("🙂".repeat(200));
  for (let index = 0; index < 21; index++) {
    await workspace.addItem(human, { title: `Release ${index}`, acceptance });
  }
  expect(await call(token, "get_canvas")).toMatchObject({
    isError: true,
    structuredContent: {
      error:
        "Canvas result is too large. Narrow the filters or lower the limit.",
    },
  });
  expect(await call(token, "get_canvas", { limit: 1 })).toMatchObject({
    structuredContent: { items: [{ acceptance }] },
  });
});

it("reports validation and scope errors with guidance and acknowledges ignored fields", async () => {
  const { token } = await workspace.createToken("Reporter", "report");
  const guidance = await workspace.setGuidance(human, "Review changes first.");
  const { item_id } = await workspace.addItem(human, {
    title: "Locked item",
    priority: 9,
  });
  for (const [name, args, error] of [
    [
      "set_guidance",
      { text: "Override" },
      "Report scope cannot change guidance",
    ],
    [
      "update_item",
      { item_id, hidden: true },
      "Report scope cannot change hidden",
    ],
    [
      "report_progress",
      {},
      "Provide exactly one of item_id, external_key, or link_url",
    ],
    ["report_progress", { item_id: "missing" }, "Call list_items"],
  ] as const) {
    const result = await call(token, name, args);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      guidance_updated_at: guidance.guidance_updated_at,
      error: expect.stringContaining(error),
    });
  }
  expect(await workspace.getGuidance()).toEqual(guidance);
  const result = await call(token, "update_item", {
    item_id,
    title: "Renamed",
    priority: 1,
  });
  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toMatchObject({
    item_id,
    ignored_fields: ["priority"],
  });
});

it("updates several items with update_items and keeps steer-only changes to steer tokens", async () => {
  const report = (await workspace.createToken("Bulk reporter", "report")).token;
  const steer = (await workspace.createToken("Bulk steer", "steer")).token;
  const project = await workspace.createProject({ name: "Bulk target" });
  const locked = await workspace.addItem(human, {
    title: "Bulk locked",
    priority: 9,
  });
  const open = await workspace.addItem(human, { title: "Bulk open" });
  const item_ids = [locked.item_id, open.item_id];

  const refused = await call(report, "update_items", {
    item_ids,
    changes: { project: project.id },
  });
  expect(refused.isError).toBe(true);
  expect(refused.structuredContent).toMatchObject({
    error: expect.stringContaining("Report scope cannot change project"),
  });

  const reported = await call(report, "update_items", {
    item_ids: [...item_ids, "missing"],
    changes: { priority: 3 },
  });
  expect(reported.isError).toBeUndefined();
  expect(reported.structuredContent).toMatchObject({
    results: [
      { item_id: locked.item_id, ignored_fields: ["priority"] },
      { item_id: open.item_id },
    ],
    updated_count: 2,
    not_found: ["missing"],
    guidance_updated_at: expect.anything(),
  });

  const moved = await call(steer, "update_items", {
    item_ids,
    changes: { project: "Bulk target" },
  });
  expect(moved.structuredContent).toMatchObject({ updated_count: 2 });
  for (const item_id of item_ids)
    expect(await workspace.getItem({ item_id })).toMatchObject({
      project_id: project.id,
    });

  const tooMany = await call(steer, "update_items", {
    item_ids: Array.from({ length: 51 }, (_, i) => `id-${i}`),
    changes: { priority: 1 },
  });
  expect(tooMany.isError).toBe(true);
  expect(tooMany.structuredContent).toMatchObject({
    error: expect.stringContaining("at most 50"),
  });
});

it("rejects authenticated GET and DELETE for the stateless endpoint", async () => {
  const { token } = await workspace.createToken("Reader");
  for (const method of ["GET", "DELETE"]) {
    const response = await fetchOpen(
      new Request("https://heed.test/mcp", {
        method,
        headers: { Authorization: `Bearer ${token}` },
      }),
      bindings,
    );
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
  }
});

it("rejects a mismatched Origin and accepts the endpoint's own Origin", async () => {
  const { token } = await workspace.createToken("Reader");
  const denied = await postMcp(
    token,
    "tools/list",
    {},
    {
      Origin: "https://other.test",
    },
  );
  expect(denied.status).toBe(403);
  const allowed = await postMcp(
    token,
    "tools/list",
    {},
    {
      Origin: "https://heed.test",
    },
  );
  expect(allowed.status).toBe(200);
});

it("reports a flagged handoff without delivery when the token has exhausted its push quota", async () => {
  const { token, id } = await workspace.createToken("Builder");
  const endpoint = "https://fcm.googleapis.com/fcm/send/mcp-quota-test";
  try {
    await workspace.subscribePush({
      endpoint,
      keys: {
        p256dh:
          "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        auth: "BTBZMqHH6r4Tts7J_aSIgg",
      },
    });
    await runInDurableObject(workspace, (_, { storage: { sql } }) => {
      sql.exec(
        "INSERT INTO push_rate_limits (token_id, attempts) VALUES (?, ?)",
        id,
        JSON.stringify(Array.from({ length: 6 }, () => Date.now())),
      );
    });
    const { item_id } = await workspace.addItem(human, {
      title: "Quota check",
    });
    const response = await call(token, "flag_handoff", {
      item_id,
      note: "Review this",
      notify: true,
    });
    expect(response.isError).toBeUndefined();
    expect(response.structuredContent).toMatchObject({
      item_id,
      notification: "rate_limited",
      message: expect.stringContaining("No push sent"),
    });
    expect(await workspace.getItem({ item_id })).toMatchObject({
      handoff: 1,
      handoff_note: "Review this",
    });
  } finally {
    await workspace.unsubscribePush({ endpoint });
  }
});

it("exposes answering to steer and returns the reply through every agent read path", async () => {
  const { token: reportToken } = await workspace.createToken("Builder");
  const { token: steerToken } = await workspace.createToken(
    "Operator",
    "steer",
  );
  const { tools } = await rpc<{ tools: { name: string }[] }>(
    steerToken,
    "tools/list",
  );
  expect(tools).toContainEqual(
    expect.objectContaining({ name: "answer_handoff" }),
  );

  const title = "Handoff answer delivery";
  const { item_id } = await workspace.addItem(human, {
    title,
    status: "blocked",
  });
  const flag = {
    item_id,
    note: "Which rollout?",
    options: ["Staging", "Production"],
  };
  const answer = { item_id, text: "Staging" };
  const reply = { handoff_answer: answer.text, handoff_note: flag.note };
  const canvas = async (include_done = false) =>
    (await call(reportToken, "get_canvas", { query: title, include_done }))
      .structuredContent;
  expect(
    (await call(reportToken, "flag_handoff", flag)).isError,
  ).toBeUndefined();
  expect(await canvas()).toMatchObject({
    items: [expect.not.objectContaining({ handoff_note: flag.note })],
  });
  expect(await call(reportToken, "answer_handoff", answer)).toMatchObject({
    isError: true,
    structuredContent: {
      error: expect.stringContaining("Report scope cannot answer"),
    },
  });
  expect(
    await call(steerToken, "answer_handoff", { item_id, text: "" }),
  ).toMatchObject({
    isError: true,
  });
  expect((await workspace.getItem({ item_id })).handoff).toBe(1);
  expect(
    (await call(steerToken, "answer_handoff", answer)).isError,
  ).toBeUndefined();

  for (const operation of ["report_progress", "update_item"]) {
    expect(
      (await call(reportToken, operation, { item_id })).structuredContent,
    ).toMatchObject(reply);
  }
  const response = await fetchOpen(
    new Request("https://heed.test/api/report", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${reportToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ item_id }),
    }),
    bindings,
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject(reply);
  expect(await canvas()).toMatchObject({
    items: [{ id: item_id, status: "active", ...reply }],
  });

  const replacement = { item_id, note: "Which rollout now?" };
  await call(reportToken, "flag_handoff", replacement);
  expect(await workspace.getItem({ item_id })).toMatchObject({
    handoff: 1,
    handoff_options: "[]",
    handoff_answer: null,
    handoff_answered_at: null,
  });
  expect(
    (await call(reportToken, "report_progress", { item_id })).structuredContent,
  ).not.toHaveProperty("handoff_answer");
  await call(steerToken, "answer_handoff", answer);
  for (const status of ["done", "cancelled"] as const) {
    if (status === "cancelled") {
      await call(reportToken, "reopen_item", { item_id, reason: "Try again" });
      await call(reportToken, "flag_handoff", replacement);
      await call(steerToken, "answer_handoff", answer);
    }
    expect(
      (await call(reportToken, "report_progress", { item_id, status }))
        .structuredContent,
    ).not.toHaveProperty("handoff_answer");
    expect(await workspace.getItem({ item_id })).toMatchObject({
      status,
      handoff_answer: null,
      handoff_answered_at: null,
    });
    expect(await canvas(true)).toMatchObject({
      items: [expect.not.objectContaining({ handoff_answer: answer.text })],
    });
  }
});

it("manages projects and deletes items with a steer token, and refuses report scope", async () => {
  const { token } = await workspace.createToken("Operator", "steer");
  const { token: reporter } = await workspace.createToken("Reporter");
  const data = async (caller: string, name: string, args: object = {}) => {
    const result = await call(caller, name, args);
    return {
      ...result.structuredContent,
      isError: result.isError ?? false,
    } as Record<string, unknown>;
  };

  const listed = await rpc<{ tools: { name: string }[] }>(token, "tools/list");
  expect(listed.tools.map(({ name }) => name)).toEqual(
    expect.arrayContaining([
      "update_project",
      "move_project",
      "delete_project",
      "delete_item",
      "clear_handoff",
      "set_timezone",
    ]),
  );

  // Report scope may add a project, and creating it again returns the same one.
  const created = await data(reporter, "create_project", { name: "Launch" });
  expect(created).toMatchObject({ created: true, isError: false });
  const project = created.project as { id: string };
  expect(await data(token, "create_project", { name: "launch" })).toMatchObject(
    { created: false, project: { id: project.id } },
  );

  // Items accept the project by name.
  const { item_id } = await data(token, "add_item", {
    title: "Write the announcement",
    project: "Launch",
  });
  expect(
    (await workspace.getItem({ item_id: String(item_id) })).project_id,
  ).toBe(project.id);
  expect(
    await data(token, "add_item", { title: "Lost", project: "Nowhere" }),
  ).toMatchObject({
    isError: true,
    error: expect.stringContaining("create_project"),
  });

  expect(
    await data(token, "update_project", { project: "Launch", hidden: true }),
  ).toMatchObject({ project: { id: project.id, hidden: 1 } });
  expect(await data(reporter, "list_projects")).toMatchObject({
    projects: expect.arrayContaining([
      expect.objectContaining({ id: project.id, hidden: true }),
    ]),
  });
  expect(await data(token, "get_item", { item_id })).toMatchObject({
    item: { title: "Write the announcement" },
    events: expect.any(Array),
  });
  await data(token, "set_timezone", { timezone: "Europe/Riga" });
  expect((await workspace.getSettings()).timezone).toBe("Europe/Riga");

  for (const [name, args] of [
    ["delete_item", { item_id }],
    ["delete_project", { project: "Launch" }],
    ["update_project", { project: "Launch", name: "Other" }],
  ] as const) {
    expect(await data(reporter, name, args)).toMatchObject({
      isError: true,
      error: expect.stringContaining("Report scope cannot"),
    });
  }
  expect(
    await data(token, "delete_project", { project: "Launch" }),
  ).toMatchObject({ isError: true, error: "Project still has items" });
  expect(await data(token, "delete_item", { item_id })).toMatchObject({
    deleted_item_id: item_id,
    deleted_count: 1,
  });
  expect(
    await data(token, "delete_project", { project: "Launch" }),
  ).toMatchObject({ deleted_project_id: project.id });
});

it("counts only the deleted items in delete_item, not the dependents it unblocks", async () => {
  const { token } = await workspace.createToken("Cleaner", "steer");
  const { item_id: prerequisite } = await workspace.addItem(human, {
    title: "Childless prerequisite",
  });
  const { item_id: waiting } = await workspace.addItem(human, {
    title: "Waits on it",
  });
  await call(token, "report_progress", {
    item_id: waiting,
    status: "blocked",
    blocked_by_id: prerequisite,
    agent_name: "Cleaner",
  });
  expect((await workspace.getItem({ item_id: waiting })).status).toBe(
    "blocked",
  );
  const result = await call(token, "delete_item", { item_id: prerequisite });
  expect(result.structuredContent).toMatchObject({
    deleted_item_id: prerequisite,
    deleted_count: 1,
  });
  expect((await workspace.getItem({ item_id: waiting })).status).not.toBe(
    "blocked",
  );
});

it("places projects by name through move_project and refuses report scope", async () => {
  const { token } = await workspace.createToken("Operator", "steer");
  const { token: reporter } = await workspace.createToken("Reporter");
  const mine = ["Heed", "Propr", "Clients"];
  const data = async (caller: string, name: string, args: object = {}) => {
    const result = await call(caller, name, args);
    const content = result.structuredContent as Record<string, unknown>;
    return {
      ...content,
      ...(Array.isArray(content?.order) && {
        order: content.order.filter((name: string) => mine.includes(name)),
      }),
      isError: result.isError ?? false,
    } as Record<string, unknown>;
  };
  for (const [name, sort] of [
    ["Heed", 1],
    ["Propr", 2],
    ["Clients", 3],
  ] as const)
    await workspace.createProject({ name, sort });

  expect(
    await data(token, "move_project", { project: "heed", after: "Propr" }),
  ).toMatchObject({
    moved: true,
    order: ["Propr", "Heed", "Clients"],
  });
  expect(
    await data(token, "move_project", { project: "Clients", index: 0 }),
  ).toMatchObject({ order: ["Clients", "Propr", "Heed"] });
  expect(
    await data(token, "move_project", { project: "Clients", index: 0 }),
  ).toMatchObject({ moved: false });
  expect(
    await data(token, "move_project", { project: "Heed", direction: "up" }),
  ).toMatchObject({ order: ["Clients", "Heed", "Propr"] });
  expect(
    await data(token, "move_project", {
      project: "Heed",
      index: 0,
      after: "Propr",
    }),
  ).toMatchObject({ isError: true });
  expect(
    await data(token, "move_project", { project: "Inbox", index: 2 }),
  ).toMatchObject({ isError: true, error: "Inbox cannot be reordered" });
  expect(
    await data(reporter, "move_project", { project: "Heed", index: 0 }),
  ).toMatchObject({
    isError: true,
    error: expect.stringContaining("Report scope cannot reorder projects"),
  });
  expect(
    (await workspace.listProjects())
      .map(({ name }) => name)
      .filter((name) => mine.includes(name)),
  ).toEqual(["Clients", "Heed", "Propr"]);
});

it("counts API tokens and connected apps, but not the text line's assistant", async () => {
  const connected = () => workspace.countConnectedAgents();
  const before = await connected();
  const { id, token } = await workspace.createToken("Counted agent");
  expect(await connected()).toBe(before);
  await call(token, "list_projects");
  expect(await connected()).toBe(before + 1);
  await call(token, "list_projects");
  expect(await connected()).toBe(before + 1);
  await workspace.issueAssistantAccessToken("https://heed.test/mcp", {
    id: "user",
    email: "user@example.test",
  } as Parameters<typeof workspace.issueAssistantAccessToken>[1]);
  expect(await connected()).toBe(before + 1);
  await workspace.revokeToken(id);
  expect(await connected()).toBe(before);
});

it("assigns distinct project colours and sets badges and tag shapes", async () => {
  const { token } = await workspace.createToken("Designer", "steer");
  const data = async (name: string, args: object = {}) => {
    const result = await call(token, name, args);
    return {
      ...result.structuredContent,
      isError: result.isError ?? false,
    } as Record<string, unknown>;
  };
  const colours = new Set<unknown>();
  for (const name of ["Alpha one", "Beta", "Gamma"]) {
    const { project } = await data("create_project", { name });
    colours.add((project as { color: unknown }).color);
  }
  expect(colours.size).toBe(3);

  expect(
    await data("update_project", {
      project: "Beta",
      color: "rose",
      code: "bx",
    }),
  ).toMatchObject({ project: { color: "rose", code: "BX" } });
  expect(
    await data("update_project", { project: "Beta", color: "amber" }),
  ).toMatchObject({ isError: true });
  const { projects } = (await data("list_projects")) as {
    projects: { name: string; code: string }[];
  };
  expect(projects.find(({ name }) => name === "Alpha one")?.code).toBe("AO");
  expect(projects.find(({ name }) => name === "Beta")?.code).toBe("BX");

  expect(
    await data("set_tag_shape", { tag: "Call", shape: "square" }),
  ).toMatchObject({ tag_shapes: { call: "square" } });
  expect((await workspace.getSettings()).tag_shapes).toEqual({
    call: "square",
  });
  await data("set_tag_shape", { tag: "call", shape: "circle" });
  expect((await workspace.getSettings()).tag_shapes).toEqual({});
});

it("tells agents what waits, what is ready and what a finish unblocked", async () => {
  const { token } = await workspace.createToken("Dependency agent");
  const initialize = await rpc<{ instructions: string }>(token, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  expect(initialize.instructions).toContain(
    "Don't start an item that is waiting on open prerequisites (waiting_on); when you finish one, check unblocked",
  );

  async function run(name: string, args: object = {}) {
    const result = await call(token, name, args);
    expect(result.isError).toBeUndefined();
    return result.structuredContent as Record<string, unknown>;
  }
  const dns = await workspace.createProject({ name: "Deps DNS" });
  const games = await workspace.createProject({ name: "Deps Games" });
  const setup = await run("add_item", {
    title: "Deps Cloudflare setup",
    project: dns.id,
  });
  const game = await run("add_item", {
    title: "Deps trading game",
    project: games.id,
  });
  const ios = await run("add_item", { title: "Deps iOS test" });
  // The game waits on the setup, and the iOS test on both.
  for (const [item_id, blocked_by_id] of [
    [game.item_id, setup.item_id],
    [ios.item_id, game.item_id],
    [ios.item_id, setup.item_id],
  ])
    await run("set_dependency", { item_id, blocked_by_id, action: "add" });

  const canvas = await run("get_canvas", { query: "Deps " });
  const byTitle = (title: string) =>
    (canvas.items as { title: string }[]).find((item) => item.title === title);
  expect(byTitle("Deps Cloudflare setup")).not.toHaveProperty("waiting_on");
  expect(byTitle("Deps trading game")).toMatchObject({
    waiting_on: [{ id: setup.item_id, title: "Deps Cloudflare setup" }],
  });
  expect(byTitle("Deps iOS test")).toMatchObject({
    waiting_on: [
      { id: setup.item_id, title: "Deps Cloudflare setup" },
      { id: game.item_id, title: "Deps trading game" },
    ],
  });

  // Finishing the setup readies only the game: the iOS test still waits.
  expect(
    await run("report_progress", { item_id: setup.item_id, status: "done" }),
  ).toMatchObject({
    unblocked: [{ id: game.item_id, title: "Deps trading game" }],
  });
  const after = await run("get_canvas", { query: "Deps " });
  expect(after.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: game.item_id, ready: true }),
      expect.objectContaining({
        id: ios.item_id,
        waiting_on: [{ id: game.item_id, title: "Deps trading game" }],
      }),
    ]),
  );
  expect(await run("get_item", { item_id: game.item_id })).toMatchObject({
    item: { id: game.item_id, ready: true },
  });
  expect(await run("get_item", { item_id: ios.item_id })).toMatchObject({
    item: { waiting_on: [{ id: game.item_id }] },
  });

  // Cancelling the game drops the last prerequisite of the iOS test.
  expect(
    await run("report_progress", {
      item_id: game.item_id,
      status: "cancelled",
    }),
  ).toMatchObject({ unblocked: [{ id: ios.item_id }] });
  // A heartbeat on an unrelated item reports nothing unblocked.
  expect(
    await run("report_progress", { item_id: ios.item_id, note: "Starting" }),
  ).not.toHaveProperty("unblocked");
});

it("caps waiting_on at five with a count", async () => {
  const { token } = await workspace.createToken("Bounded agent");
  const { item_id } = await workspace.addItem(human, { title: "Cap waiter" });
  for (let index = 0; index < 7; index++) {
    const blocker = await workspace.addItem(human, {
      title: `Cap prerequisite ${index}`,
    });
    await workspace.setDependency(human, {
      item_id,
      blocked_by_id: blocker.item_id,
      action: "add",
    });
  }
  const result = await call(token, "get_canvas", { query: "Cap waiter" });
  const [item] = (
    result.structuredContent as unknown as {
      items: { waiting_on: unknown[]; waiting_on_count: number }[];
    }
  ).items;
  expect(item.waiting_on).toHaveLength(5);
  expect(item.waiting_on_count).toBe(7);
});

it("reports project logo presence in the canvas and removes it with update_project", async () => {
  const { token } = await workspace.createToken("Builder", "steer");
  const project = await workspace.createProject({ name: "Launch" });
  const logo =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0PYAAAAASUVORK5CYII=";
  await workspace.updateProject(project.id, { logo });
  await workspace.addItem(human, { title: "Test launch", project: project.id });

  const canvas = () => call(token, "get_canvas", { project: project.id });
  const result = await canvas();
  expect(result.structuredContent).toMatchObject({
    items: [{ project: "Launch", has_logo: true }],
  });
  expect(JSON.stringify(result)).not.toContain(logo);
  expect(
    await call(token, "update_project", { project: project.id, logo: null }),
  ).toMatchObject({ structuredContent: { project: { has_logo: false } } });
  expect((await canvas()).structuredContent).toMatchObject({
    items: [{ has_logo: false }],
  });
});

it("limits reading and updating saved shortcuts to steer tokens", async () => {
  const { token } = await workspace.createToken("Editor", "steer");
  const { token: report } = await workspace.createToken("Reporter", "report");
  for (const name of ["get_shortcuts", "update_shortcut"]) {
    expect(
      await call(
        report,
        name,
        name === "get_shortcuts" ? {} : { command: "save shortcut: history" },
      ),
    ).toMatchObject({ isError: true });
  }
  expect(
    await call(token, "update_shortcut", { command: "save shortcut: history" }),
  ).toMatchObject({
    structuredContent: {
      shortcuts: expect.arrayContaining([
        { label: "history", text: "history" },
      ]),
    },
  });
  expect(await call(token, "get_shortcuts")).toMatchObject({
    structuredContent: {
      shortcuts: expect.arrayContaining([
        { label: "history", text: "history" },
      ]),
    },
  });
});

it("shares project Area operations with the canvas and refuses report edits", async () => {
  const { token } = await workspace.createToken("Operator", "steer");
  const { token: reporter } = await workspace.createToken("Reporter");
  for (const name of ["Goforex", "ProPR"])
    await workspace.createProject({ name });
  const set = (actor: string, project: string, area: string | null) =>
    call(actor, "set_project_area", { project, area });
  expect((await set(reporter, "ProPR", "Work")).isError).toBe(true);
  expect((await set(token, "Inbox", "Work")).isError).toBe(true);
  expect((await set(token, "ProPR", "a".repeat(25))).isError).toBe(true);
  expect((await set(token, "ProPR", "a".repeat(24))).isError).not.toBe(true);
  await set(token, "ProPR", "Work");
  await set(token, "Goforex", "work");
  for (const tool of ["list_projects", "get_canvas"])
    expect(
      (await call(reporter, tool, tool === "get_canvas" ? { limit: 1 } : {}))
        .structuredContent,
    ).toMatchObject({
      projects: expect.arrayContaining(
        ["ProPR", "Goforex"].map((name) =>
          expect.objectContaining({ name, area: "Work" }),
        ),
      ),
    });
  expect(
    (await call(reporter, "rename_area", { area: "Work", name: "Job" }))
      .isError,
  ).toBe(true);
  for (const [area, name] of [
    ["work", "Job"],
    ["Job", null],
  ])
    expect(
      (await call(token, "rename_area", { area, name })).structuredContent,
    ).toMatchObject({ updated: 2 });
  expect((await workspace.listProjects()).every((p) => p.area === null)).toBe(
    true,
  );
});

it("lists only compact matching items and binds pagination to filters and connection", async () => {
  const { token } = await workspace.createToken("Query fixtures");
  const { token: otherToken } =
    await workspace.createToken("Another connection");
  const project = await workspace.createProject({ name: "Query alpha" });
  const neighbor = await workspace.createProject({ name: "Query beta" });
  await runInDurableObject(workspace, (_, { storage: { sql } }) => {
    for (const [id, project_id, status, updated_at, hidden] of [
      ["query-a", project.id, "active", "2026-10-25T01:00:00.000Z", 0],
      ["query-b", project.id, "queued", "2026-10-25 01:00:00", 0],
      ["query-boundary", project.id, "active", "2026-10-25T02:00:00.000Z", 0],
      ["query-hidden", project.id, "active", "2026-10-25T01:30:00.000Z", 1],
      ["query-done", project.id, "done", "2026-10-25T01:45:00.000Z", 0],
      ["query-neighbor", neighbor.id, "queued", "2026-10-25T01:04:00.000Z", 0],
    ] as const) {
      sql.exec(
        `INSERT INTO items (id, project_id, status, updated_at, hidden, title, note, handoff_note, acceptance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        project_id,
        status,
        updated_at,
        hidden,
        id,
        "fixture note",
        "fixture handoff",
        '["fixture acceptance"]',
      );
    }
    sql.exec(
      `INSERT INTO items (id, project_id, parent_id, title, updated_at)
      VALUES ('query-child', ?, 'query-a', 'Child', '2026-10-25T01:10:00.000Z')`,
      project.id,
    );
  });
  const filters = {
    project_ids: [project.id],
    parent_id: null,
    updated_from: "2026-10-25T03:00:00+02:00",
    updated_before: "2026-10-25T04:00:00+02:00",
    limit: 1,
  };
  const page = async (args = {}, connection = token) =>
    (
      await call(connection, "list_items", {
        ...filters,
        ...args,
      })
    ).structuredContent as unknown as {
      items: { id: string }[];
      next_cursor: string | null;
    };
  const first = await page();
  expect(first).toMatchObject({
    items: [
      {
        id: "query-a",
        project_id: project.id,
        status: "active",
        title: "query-a",
        updated_at: "2026-10-25T01:00:00.000Z",
      },
    ],
    next_cursor: expect.any(String),
  });
  expect(JSON.stringify(first)).not.toMatch(
    /fixture note|fixture handoff|fixture acceptance/,
  );
  const second = await page({ cursor: first.next_cursor });
  expect(second).toMatchObject({
    items: [{ id: "query-b", updated_at: "2026-10-25T01:00:00.000Z" }],
    next_cursor: null,
  });
  for (const [overrides, connection] of [
    [{ project_ids: [neighbor.id] }, token],
    [{ query: "changed" }, token],
    [{}, otherToken],
  ] as const) {
    const refused = await call(connection, "list_items", {
      ...filters,
      ...overrides,
      cursor: first.next_cursor,
    });
    expect(refused.isError).toBe(true);
    expect(refused.structuredContent).toMatchObject({
      error: expect.stringContaining("Invalid cursor"),
    });
  }
  expect(
    (
      await page({
        limit: 20,
        statuses: ["done"],
        project_ids: [neighbor.id, project.id],
      })
    ).items.map(({ id }) => id),
  ).toEqual(["query-done"]);
  expect(
    (
      await page({
        limit: 20,
        include_hidden: true,
        project_ids: [neighbor.id, project.id],
      })
    ).items.map(({ id }) => id),
  ).toEqual(["query-hidden", "query-neighbor", "query-a", "query-b"]);
  expect(
    (await page({ parent_id: "query-a" })).items.map(({ id }) => id),
  ).toEqual(["query-child"]);
  expect(
    (
      await call(token, "list_items", {
        query: "query-boundary",
        updated_from: "2026-10-25T02:00:00Z",
      })
    ).structuredContent,
  ).toMatchObject({ items: [{ id: "query-boundary" }] });
  for (const invalid of [
    {},
    { project_ids: [] },
    { limit: 51, query: "query" },
    { updated_from: "2026-10-25T00:00:00" },
    { ...filters, updated_before: filters.updated_from },
  ]) {
    expect((await call(token, "list_items", invalid)).isError).toBe(true);
  }
  expect(
    (await call(token, "get_item", { item_id: "query-a" })).structuredContent,
  ).toMatchObject({ item: { note: "fixture note" } });
});

it("uses less serialized context than a full canvas on a synthetic workspace", async () => {
  const { token } = await workspace.createToken("Payload fixture");
  const projects = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      workspace.createProject({ name: `Payload project ${index}` }),
    ),
  );
  await runInDurableObject(workspace, (_, { storage: { sql } }) => {
    for (const [i, project] of projects.entries()) {
      for (let j = 0; j < 12; j++) {
        const id = `payload-${i}-${j}`;
        sql.exec(
          `INSERT INTO items (id, project_id, title, acceptance, links)
           VALUES (?, ?, ?, ?, ?)`,
          id,
          project.id,
          `Review ${id}`,
          JSON.stringify(["Review the acceptance criteria. ".repeat(4)]),
          JSON.stringify([
            {
              url: `https://example.test/work/${id}`,
              label: "example.test",
              kind: "link",
            },
          ]),
        );
      }
    }
  });
  const full = await call(token, "get_canvas", {
    query: "payload-",
    limit: 100,
  });
  const directory = await call(token, "list_projects");
  const targeted = await call(token, "list_items", {
    project_ids: [projects[0].id],
  });
  const scopedLegacy = await call(token, "get_canvas", {
    project: projects[0].id,
  });
  const bytes = (result: typeof full) =>
    new TextEncoder().encode(result.content[0].text).length;
  expect(
    (full.structuredContent as unknown as { items: unknown[] }).items,
  ).toHaveLength(96);
  expect(targeted.structuredContent).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ project_id: projects[0].id }),
    ]),
    next_cursor: null,
  });
  expect(bytes(directory) + bytes(targeted)).toBeLessThan(bytes(full) / 3);
  expect(bytes(targeted)).toBeLessThan(bytes(scopedLegacy));
});

it("labels Pages and Vercel subdomains as previews on a real link report", async () => {
  const { token } = await workspace.createToken("Preview reporter");
  const pages = "https://heed-demo.pages.dev/result";
  const vercel = "https://heed-docs.vercel.app";
  const unrelated = "https://heed-docs.vercel.app.example.test/";
  const malformedSubdomain = "https://heed..pages.dev/";
  const { item_id } = (
    await call(token, "add_item", { title: "Preview reports" })
  ).structuredContent;
  expect(
    (
      await call(token, "report_progress", {
        item_id,
        links: [
          { url: pages },
          { url: vercel, label: "Docs preview" },
          { url: unrelated },
          { url: malformedSubdomain },
        ],
      })
    ).isError,
  ).toBeUndefined();
  expect(
    (await call(token, "get_item", { item_id })).structuredContent,
  ).toMatchObject({
    item: {
      links: [
        { url: pages, label: "Preview", kind: "preview" },
        { url: vercel, label: "Docs preview", kind: "preview" },
        {
          url: unrelated,
          label: "heed-docs.vercel.app.example.test",
          kind: "link",
        },
        {
          url: malformedSubdomain,
          label: "heed..pages.dev",
          kind: "link",
        },
      ],
    },
  });
});

it("attaches, finds and re-labels exact links without expanding the canvas or bypassing report scope", async () => {
  const { token } = await workspace.createToken("Link reporter");
  const pr = "https://github.com/acme/heed/pull/317";
  const preview = "https://deploy-preview-317--heed.netlify.app/";
  const details = () => call(token, "get_item", { link_url: pr });
  const { item_id } = (
    await call(token, "add_item", {
      title: "Multi-link report #317",
      links: [{ url: pr }],
    })
  ).structuredContent;
  expect(item_id).toBeTruthy();
  expect(
    (
      await call(token, "report_progress", {
        link_url: pr,
        links: [{ url: preview }, { url: pr, label: "Ready for review" }],
      })
    ).isError,
  ).toBeUndefined();
  expect(
    (await call(token, "update_item", { link_url: pr, links: [{ url: pr }] }))
      .isError,
  ).toBeUndefined();
  expect((await details()).structuredContent).toMatchObject({
    item: {
      id: item_id,
      links: [
        { url: pr, label: "Ready for review", kind: "pr" },
        { url: preview, label: "Deploy preview", kind: "preview" },
      ],
    },
  });
  const canvas = (
    await call(token, "get_canvas", { query: "Multi-link report #317" })
  ).structuredContent;
  expect(canvas).toMatchObject({ items: [{ id: item_id, link_count: 2 }] });
  expect(JSON.stringify(canvas)).not.toContain(pr);
  expect(
    (await call(token, "update_item", { link_url: pr, hidden: true })).isError,
  ).toBe(true);
  expect(
    (
      await call(token, "update_item", {
        item_id,
        link_url: pr,
        title: "Don't write",
      })
    ).isError,
  ).toBe(true);
  expect(
    await call(token, "report_progress", {
      link_url: pr,
      status: "done",
      links: [
        { url: "https://example.test/1" },
        { url: "https://example.test/2" },
        { url: "https://example.test/3" },
        { url: "https://example.test/4" },
      ],
    }),
  ).toMatchObject({
    isError: true,
    structuredContent: { error: expect.stringContaining("at most 5 links") },
  });
  expect((await details()).structuredContent).toMatchObject({
    item: { status: "queued", links: [{ url: pr }, { url: preview }] },
  });
  const another = await workspace.addItem(human, {
    title: "Same link #317",
    links: [{ url: pr }],
  });
  expect(await details()).toMatchObject({
    isError: true,
    structuredContent: { error: expect.stringContaining("More than one item") },
  });
  expect(
    (
      await call(token, "report_progress", {
        link_url: pr,
        note: "Must not write",
      })
    ).isError,
  ).toBe(true);
  expect(await workspace.getItem({ item_id: another.item_id })).toMatchObject({
    note: null,
  });
  expect(await workspace.getItem({ item_id: item_id! })).toMatchObject({
    note: null,
  });
  expect((await call(token, "get_item", { item_id })).isError).toBeUndefined();
});
