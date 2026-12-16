import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { expect, it } from "vitest";
import { issueSession } from "./auth";
import { handleHumanApi } from "./human-api";
import type { AppContext } from "./app";
import { McpUsage } from "./mcp-usage";
import type { McpUsageSnapshot } from "./mcp-usage";
import { fetchOpen } from "./worker-test-helpers";
import { getWorkspaceStub } from "./workspace";

const origin = "https://heed.test";
const secret = "usage-test-session";
const workspace = getWorkspaceStub(env, "default");
const bindings = {
  ...env,
  SESSION_SECRET: secret,
  TOKEN_RATE_LIMITER: { limit: async () => ({ success: true }) },
};
const estimates = (json: string) =>
  Math.ceil(new TextEncoder().encode(json).byteLength / 4);

function mcp(
  token: string,
  method: string,
  params: { name?: string; arguments?: object } = {},
  modern = false,
) {
  const version = "2026-07-28";
  return fetchOpen(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: modern
          ? "application/json"
          : "application/json, text/event-stream",
        ...(modern && {
          "MCP-Protocol-Version": version,
          "Mcp-Method": method,
          ...(params.name && { "Mcp-Name": params.name }),
        }),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          ...(modern && {
            _meta: {
              [PROTOCOL_VERSION_META_KEY]: version,
              [CLIENT_CAPABILITIES_META_KEY]: {},
            },
          }),
        },
      }),
    }),
    bindings,
  );
}

async function usage(headers: HeadersInit = {}) {
  return fetchOpen(
    new Request(`${origin}/api/mcp-usage`, { headers }),
    bindings,
  );
}

it("counts logical payloads and tool errors once across both MCP transports", async () => {
  const { token, id } = await workspace.createToken("Connected agent");
  const { token: otherToken, id: otherId } =
    await workspace.createToken("Other agent");
  const cookie = (await issueSession("human@example.test", secret)).split(
    ";",
  )[0];
  const args = { title: "Synthetic fixture 🧭" };
  const errorArgs = {};
  const unknownName = "synthetic-private-name";

  expect((await usage({ Authorization: `Bearer ${token}` })).status).toBe(401);
  expect((await mcp(token, "tools/list")).status).toBe(200);
  expect((await mcp(otherToken, "server/discover", {}, true)).status).toBe(200);
  const added = await mcp(token, "tools/call", {
    name: "add_item",
    arguments: args,
  });
  const denied = await mcp(
    otherToken,
    "tools/call",
    {
      name: "report_progress",
      arguments: errorArgs,
    },
    true,
  );
  const unknown = await mcp(otherToken, "tools/call", { name: unknownName });
  const malformed = await mcp(token, "tools/call");
  expect(malformed.status).toBe(200);
  expect(await malformed.json()).toHaveProperty("error");
  const result = await Promise.all(
    [added, denied, unknown].map((r) =>
      r.json<{ result: { content: { text: string }[]; isError?: boolean } }>(),
    ),
  );
  expect(result.map(({ result }) => !!result.isError)).toEqual([
    false,
    true,
    true,
  ]);
  const meter = [args, errorArgs, {}].map((input, i) => ({
    calls: 1,
    estimated_input_tokens: estimates(JSON.stringify(input)),
    estimated_output_tokens: estimates(result[i].result.content[0].text),
  }));

  const response = await usage({ Cookie: cookie });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const report = await response.json<McpUsageSnapshot>();
  expect(report.days).toBe(7);
  expect(report.tools).toEqual([
    { tool: "add_item", ...meter[0] },
    { tool: "report_progress", ...meter[1] },
    { tool: "unknown", ...meter[2] },
  ]);
  expect(report.connections).toEqual([
    {
      id: otherId,
      label: "Other agent",
      calls: 2,
      estimated_input_tokens:
        meter[1].estimated_input_tokens + meter[2].estimated_input_tokens,
      estimated_output_tokens:
        meter[1].estimated_output_tokens + meter[2].estimated_output_tokens,
    },
    { id, label: "Connected agent", ...meter[0] },
  ]);
  expect(report.totals).toEqual({
    calls: 3,
    estimated_input_tokens: meter.reduce(
      (n, m) => n + m.estimated_input_tokens,
      0,
    ),
    estimated_output_tokens: meter.reduce(
      (n, m) => n + m.estimated_output_tokens,
      0,
    ),
  });
  const stored = await runInDurableObject(workspace, (_, { storage }) =>
    storage.sql.exec("SELECT * FROM mcp_usage_daily").toArray(),
  );
  for (const privateValue of [token, unknownName, args.title]) {
    expect(JSON.stringify([stored, report])).not.toContain(privateValue);
  }

  await workspace.revokeToken(otherId);
  expect(
    (await (await usage({ Cookie: cookie })).json<McpUsageSnapshot>())
      .connections,
  ).toEqual([{ id, label: "Connected agent", ...meter[0] }]);
  expect((await workspace.getMcpUsage()).totals.calls).toBe(3);
  await workspace.resetWorkspace();
  expect((await workspace.getMcpUsage()).totals.calls).toBe(0);
});

it("meters project-first reads separately from full-canvas reads", async ({
  onTestFinished,
}) => {
  onTestFinished(async () => {
    await workspace.resetWorkspace();
  });
  const { token } = await workspace.createToken("MCP footprint fixture");
  const target = await workspace.createProject({ name: "Target" });
  const unrelated = await workspace.createProject({ name: "Unrelated" });
  await runInDurableObject(workspace, (_, { storage: { sql } }) => {
    for (const [index, project] of [target, unrelated].entries()) {
      for (let item = 0; item < 16; item += 1) {
        sql.exec(
          "INSERT INTO items (id, project_id, title, acceptance) VALUES (?, ?, ?, ?)",
          `footprint-${index}-${item}`,
          project.id,
          "Synthetic work",
          JSON.stringify(["Review the acceptance criteria. ".repeat(6)]),
        );
      }
    }
  });
  const call = async (name: string, args: object = {}) => {
    const response = await mcp(token, "tools/call", { name, arguments: args });
    const envelope = await response.json<{
      result: { content: { text: string }[]; isError?: boolean };
    }>();
    expect(envelope.result.isError).not.toBe(true);
    return estimates(envelope.result.content[0].text);
  };
  const full = await call("get_canvas", { limit: 100 });
  const projects = await call("list_projects");
  const items = await call("list_items", { project_ids: [target.id] });
  const report = await workspace.getMcpUsage();
  expect(report.totals.calls).toBe(3);
  expect(report.tools).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        tool: "get_canvas",
        calls: 1,
        estimated_output_tokens: full,
      }),
      expect.objectContaining({
        tool: "list_projects",
        calls: 1,
        estimated_output_tokens: projects,
      }),
      expect.objectContaining({
        tool: "list_items",
        calls: 1,
        estimated_output_tokens: items,
      }),
    ]),
  );
  expect(projects + items).toBeLessThan(full);
});

it("keeps a bounded connection breakdown and expires old UTC buckets", async () => {
  const stub = getWorkspaceStub(env, "usage-bounds");
  await runInDurableObject(stub, (_, { storage }) => {
    const day = Date.UTC(2026, 11, 16);
    const dayMs = 86_400_000;
    let now = day;
    const usage = new McpUsage(storage.sql, () => now);
    for (let i = 0; i < 80; i++)
      usage.record(
        { tool: "get_canvas", inputBytes: 5, outputBytes: 7 },
        `token-${i}`,
      );
    expect(
      storage.sql
        .exec(
          "SELECT COUNT(*) AS n FROM mcp_usage_daily WHERE dimension = 'connection'",
        )
        .one().n,
    ).toBe(64);
    expect(usage.snapshot().totals).toEqual({
      calls: 80,
      estimated_input_tokens: 160,
      estimated_output_tokens: 160,
    });
    now += 6 * dayMs;
    expect(usage.snapshot().totals.calls).toBe(80);
    now += dayMs;
    expect(usage.snapshot().totals.calls).toBe(0);
    usage.record({ tool: "get_canvas", inputBytes: 5, outputBytes: 7 });
    expect(
      storage.sql.exec("SELECT DISTINCT day FROM mcp_usage_daily").toArray(),
    ).toHaveLength(1);
    expect(usage.snapshot().totals.calls).toBe(1);
  });
});

it("refuses members and reads only the signed-in workspace for owners", async () => {
  const selected: string[] = [];
  const first = getWorkspaceStub(env, "usage-first");
  await runInDurableObject(first, (_, { storage }) => {
    new McpUsage(storage.sql).record({
      tool: "get_canvas",
      inputBytes: 4,
      outputBytes: 8,
    });
  });
  const app = {
    workspace(id: string) {
      selected.push(id);
      return getWorkspaceStub(env, id);
    },
  } as AppContext;
  const url = new URL("/api/mcp-usage", origin);
  const actor = {
    kind: "human",
    workspaceId: "usage-second",
    user: { id: "human", email: "human@example.test", name: "Human" },
    role: "member",
  } as const;
  expect(
    (await handleHumanApi(new Request(url), url, actor, env, app)).status,
  ).toBe(403);
  expect(selected).toEqual([]);
  const response = await handleHumanApi(
    new Request(url),
    url,
    { ...actor, role: "owner" },
    env,
    app,
  );
  expect(await response.json()).toMatchObject({ totals: { calls: 0 } });
  expect(selected).toEqual(["usage-second"]);
});

it("serves normal MCP tool output if writing usage fails", async () => {
  const { token } = await workspace.createToken(
    "Simulated unavailable storage",
  );
  await runInDurableObject(workspace, (_, { storage }) => {
    storage.sql.exec("DROP TABLE mcp_usage_daily");
  });
  const result = await mcp(token, "tools/call", { name: "get_canvas" });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({
    result: { structuredContent: { items: [] } },
  });
});
