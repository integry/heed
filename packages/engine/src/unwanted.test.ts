import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import { MAX_UNWANTED_RULES } from "@heedwork/core";
import type {
  SocketMessage,
  UnwantedCheckRequest,
  UnwantedRule,
  UnwantedVerdict,
} from "@heedwork/core";
import { runCommand } from "./command-api";
import type { UnwantedCheckCallback } from "./unwanted-check";
import { getWorkspaceStub, socketUpgrade } from "./workspace";
import type { Workspace } from "./workspace";

const human = { kind: "human" } as const;
const user = { id: "u1", email: "user@example.test", name: "User" };
let id: string;
let workspace: ReturnType<typeof getWorkspaceStub>;

beforeEach(async () => {
  id = `unwanted-${crypto.randomUUID()}`;
  workspace = getWorkspaceStub(env, id);
  // The not-wanted check is about adds that go in; suggestions.test.ts covers
  // the other add policies.
  await workspace.setAddPolicy(human, { policy: "free" });
});

type ToolResult = {
  structuredContent: Record<string, unknown> & { item_id?: string };
  isError?: boolean;
};

/** Calls an MCP tool inside the Durable Object with a stand-in decision model. */
async function mcp(
  token: string,
  name: string,
  args: object,
  check?: UnwantedCheckCallback,
  method = "tools/call",
): Promise<ToolResult & Record<string, unknown>> {
  const secret = token.slice(`heed_${id}_`.length);
  return runInDurableObject(workspace, async (instance: Workspace) => {
    const request = new Request("https://heed.test/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params:
          method === "tools/call" ? { name, arguments: args } : { ...args },
      }),
    });
    const { response } = await instance.mcp(
      request,
      secret,
      async () => ({ ok: true }),
      check,
    );
    const body = await response.json<{ result: ToolResult }>();
    return body.result as ToolResult & Record<string, unknown>;
  });
}

function verdicts(probability: number) {
  return vi.fn<UnwantedCheckCallback>(async (request: UnwantedCheckRequest) =>
    request.rules.map(({ id }): UnwantedVerdict => ({
      rule_id: id,
      probability,
    })),
  );
}

async function rules(): Promise<UnwantedRule[]> {
  return workspace.listUnwantedRules();
}

async function itemTitles() {
  return (await workspace.getCanvas({ include_done: true })).items.map(
    ({ title }) => title,
  );
}

it("refuses an exact match without a model call and counts it", async () => {
  await workspace.addUnwantedRule(human, {
    text: "Vehicle research write-ups (Fahrzeugrecherche)",
    example_title: "Fahrzeugrecherche dokumentieren",
    external_key: "codex#vehicles",
  });
  const { token } = await workspace.createToken("Codex", "steer");
  const check = verdicts(0);

  const refused = await mcp(
    token,
    "add_item",
    { title: "  fahrzeugrecherche DOKUMENTIEREN! " },
    check,
  );
  expect(refused.isError).toBe(true);
  expect(refused.structuredContent.error).toBe(
    "Not added: the user doesn't want items like this — \"Vehicle research write-ups (Fahrzeugrecherche)\". Don't add it again or rephrase it.",
  );
  const byKey = await mcp(
    token,
    "add_item",
    { title: "Something else", external_key: "codex#vehicles" },
    check,
  );
  expect(byKey.isError).toBe(true);
  expect(check).not.toHaveBeenCalled();
  expect(await itemTitles()).toEqual([]);
  // The second block inside the same minute is held for the next write.
  expect(await rules()).toMatchObject([
    {
      blocked_count: 1,
      last_blocked_agent: "Codex",
      last_blocked_at: expect.any(String),
    },
  ]);
});

it("refuses at 0.8 or more, marks from 0.5 and adds below that", async () => {
  const { rule } = await workspace.addUnwantedRule(human, {
    text: "Vehicle research",
  });
  const { token } = await workspace.createToken("Claude", "report");
  const project = await workspace.createProject({ name: "Garage" });
  const parent = await workspace.addItem(human, {
    title: "Car purchase",
    project: project.id,
  });

  const refuse = verdicts(0.9);
  const refused = await mcp(
    token,
    "add_item",
    {
      title: "Fahrzeugrecherche dokumentieren",
      note: "Vergleich der Modelle",
      parent_id: parent.item_id,
      agent_name: "Codex",
    },
    refuse,
  );
  expect(refused.isError).toBe(true);
  expect(refused.structuredContent.error).toContain('"Vehicle research"');
  expect(refuse).toHaveBeenCalledWith({
    item: {
      title: "Fahrzeugrecherche dokumentieren",
      note: "Vergleich der Modelle",
      project: "Garage",
      parent_title: "Car purchase",
    },
    rules: [{ id: rule.id, text: "Vehicle research" }],
  });
  expect(await rules()).toMatchObject([
    { blocked_count: 1, last_blocked_agent: "Codex" },
  ]);

  const today = new Date().toISOString().slice(0, 10);
  const marked = await mcp(
    token,
    "add_item",
    {
      title: "Compare tyre prices",
      priority: 9,
      scheduled_on: today,
      status: "active",
    },
    verdicts(0.6),
  );
  expect(marked.isError).toBeUndefined();
  const markedItem = await workspace.getItem({
    item_id: marked.structuredContent.item_id!,
  });
  expect(markedItem).toMatchObject({
    priority: 5,
    scheduled_on: null,
    status: "queued",
    unwanted_mark: JSON.stringify({
      rule_id: rule.id,
      text: "Vehicle research",
    }),
  });

  // A marked add opens in the backlog even when the agent sent it finished.
  for (const status of ["done", "cancelled", "blocked"] as const) {
    const finished = await mcp(
      token,
      "add_item",
      { title: `Tyre research ${status}`, status },
      verdicts(0.6),
    );
    expect(finished.isError).toBeUndefined();
    expect(
      await workspace.getItem({ item_id: finished.structuredContent.item_id! }),
    ).toMatchObject({
      status: "queued",
      priority: 5,
      unwanted_mark: expect.stringContaining(rule.id),
    });
  }

  const added = await mcp(
    token,
    "add_item",
    { title: "Fix the login bug", priority: 9 },
    verdicts(0.2),
  );
  expect(
    await workspace.getItem({ item_id: added.structuredContent.item_id! }),
  ).toMatchObject({ priority: 9, unwanted_mark: null });
});

it("adds normally when the model times out, fails or is missing", async () => {
  await workspace.addUnwantedRule(human, { text: "Vehicle research" });
  const { token } = await workspace.createToken("Claude");
  const timeout = vi.fn<UnwantedCheckCallback>(() =>
    Promise.reject(new DOMException("Timed out", "TimeoutError")),
  );
  const error = vi.fn<UnwantedCheckCallback>(() =>
    Promise.reject(new Error("Provider down")),
  );
  const missing = vi.fn<UnwantedCheckCallback>(async () => null);
  for (const [title, check] of [
    ["Timed out", timeout],
    ["Failed", error],
    ["No model", missing],
    ["No callback", undefined],
  ] as const) {
    const result = await mcp(token, "add_item", { title }, check);
    expect(result.isError).toBeUndefined();
  }
  expect((await itemTitles()).sort()).toEqual([
    "Failed",
    "No callback",
    "No model",
    "Timed out",
  ]);
  expect(timeout).toHaveBeenCalledOnce();
  expect(await rules()).toMatchObject([{ blocked_count: 0 }]);
});

it("checks sub-items and new external keys, but not updates of existing ones", async () => {
  await workspace.addUnwantedRule(human, { text: "Vehicle research" });
  const { token } = await workspace.createToken("Claude");
  const parent = await mcp(token, "add_item", { title: "Parent" });
  const check = verdicts(0.95);
  const child = await mcp(
    token,
    "add_item",
    { title: "Child", parent_id: parent.structuredContent.item_id },
    check,
  );
  expect(child.isError).toBe(true);
  const keyed = await mcp(token, "add_item", {
    title: "Keyed",
    external_key: "repo#1",
  });
  expect(keyed.isError).toBeUndefined();
  const update = verdicts(0.95);
  const updated = await mcp(
    token,
    "add_item",
    { title: "Keyed again", external_key: "repo#1" },
    update,
  );
  expect(updated.isError).toBeUndefined();
  expect(update).not.toHaveBeenCalled();
  const fresh = await mcp(
    token,
    "add_item",
    { title: "New key", external_key: "repo#2" },
    check,
  );
  expect(fresh.isError).toBe(true);
});

it("never checks human, text-line or command-model adds, or the assistant on the user's request", async () => {
  await workspace.addUnwantedRule(human, {
    text: "Vehicle research",
    example_title: "Vehicle research",
  });
  expect(
    (await workspace.addItem(human, { title: "Vehicle research" })).item_id,
  ).toEqual(expect.any(String));
  const result = await runCommand(
    workspace,
    {
      next: vi
        .fn()
        .mockResolvedValueOnce({
          text: "",
          calls: [
            {
              id: "add",
              name: "add_item",
              input: { title: "Vehicle research" },
            },
          ],
        })
        .mockResolvedValueOnce({ text: "Added it.", calls: [] }),
    },
    "add vehicle research",
  );
  expect(result.summary).toBe("Added it.");

  await runInDurableObject(workspace, async (instance: Workspace) => {
    const assistant = await instance.issueAssistantAccessToken(
      "https://heed.test/mcp",
      user,
    );
    const secret = assistant.access_token.slice(`heed_${id}_`.length);
    const call = async (args: object) => {
      const { response } = await instance.mcp(
        new Request("https://heed.test/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "add_item", arguments: args },
          }),
        }),
        secret,
        async () => ({ ok: true }),
      );
      return (await response.json<{ result: ToolResult }>()).result;
    };
    expect(
      (await call({ title: "Vehicle research", user_requested: true })).isError,
    ).toBeUndefined();
    // Without the user's explicit request the assistant is checked too.
    expect((await call({ title: "Vehicle research" })).isError).toBe(true);
  });

  // Other tokens cannot vouch for the user.
  const { token } = await workspace.createToken("Codex", "steer");
  const vouched = await mcp(token, "add_item", {
    title: "Vehicle research",
    user_requested: true,
  });
  expect(vouched.isError).toBe(true);
  expect((await itemTitles()).length).toBe(3);
});

it("lists rules in get_canvas and the server instructions", async () => {
  const { token } = await workspace.createToken("Reader");
  const empty = await mcp(token, "get_canvas", {});
  expect(empty.structuredContent).not.toHaveProperty("not_wanted");

  const { rule } = await workspace.addUnwantedRule(human, {
    text: "Vehicle research",
  });
  const canvas = await mcp(token, "get_canvas", {});
  expect(canvas.structuredContent.not_wanted).toEqual({
    note: "The user does not want items like these; never add them.",
    rules: [{ id: rule.id, text: "Vehicle research" }],
  });
  const initialized = await mcp(
    token,
    "",
    {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    },
    undefined,
    "initialize",
  );
  expect(initialized.instructions).toMatch(
    /The user does not want items like these; never add them:\n- Vehicle research$/,
  );
});

it("keeps the rule tools steer-only and caps the rules", async () => {
  const report = (await workspace.createToken("Reporter")).token;
  const steer = (await workspace.createToken("Steerer", "steer")).token;
  const { tools } = (await mcp(
    report,
    "",
    {},
    undefined,
    "tools/list",
  )) as unknown as {
    tools: { name: string }[];
  };
  expect(tools.map(({ name }) => name)).not.toContain("add_unwanted_rule");
  const refused = await mcp(report, "add_unwanted_rule", { text: "Spam" });
  expect(refused.isError).toBe(true);
  expect(refused.structuredContent.error).toContain(
    "Report scope cannot change not-wanted rules",
  );

  const added = await mcp(steer, "add_unwanted_rule", { text: "Spam" });
  expect(added.structuredContent).toMatchObject({
    rule: { text: "Spam" },
    created: true,
  });
  expect(
    (await mcp(steer, "add_unwanted_rule", { text: "spam" })).structuredContent,
  ).toMatchObject({ created: false });
  for (let index = 1; index < MAX_UNWANTED_RULES; index++)
    await workspace.addUnwantedRule(human, { text: `Rule ${index}` });
  const full = await mcp(steer, "add_unwanted_rule", { text: "One more" });
  expect(full.isError).toBe(true);
  expect(full.structuredContent.error).toContain("at most 50");

  const removed = await mcp(steer, "remove_unwanted_rule", {
    rule_id: (added.structuredContent.rule as { id: string }).id,
  });
  expect(removed.structuredContent).toMatchObject({
    removed_rule: { text: "Spam" },
  });
  expect(await rules()).toHaveLength(MAX_UNWANTED_RULES - 1);
});

it("writes block counts at most once per rule per minute", async () => {
  const { rule } = await workspace.addUnwantedRule(human, {
    text: "Spam",
  });
  const writes = await runInDurableObject(
    workspace,
    (instance: Workspace, state) => {
      const count = () =>
        Number(
          state.storage.sql
            .exec<{ n: number }>("SELECT total_changes() AS n")
            .one().n,
        );
      const before = count();
      instance.recordUnwantedBlock(rule.id, "A");
      instance.recordUnwantedBlock(rule.id, "B");
      instance.recordUnwantedBlock(rule.id, "C");
      const after = count();
      // A minute later the held blocks are added to the next write.
      state.storage.sql.exec(
        "UPDATE unwanted_rules SET last_blocked_at = ? WHERE id = ?",
        new Date(Date.now() - 61_000).toISOString(),
        rule.id,
      );
      instance.recordUnwantedBlock(rule.id, "D");
      return after - before;
    },
  );
  expect(writes).toBe(1);
  expect(await rules()).toMatchObject([
    { blocked_count: 4, last_blocked_agent: "D" },
  ]);
});

it("writes a held block on the next read once the minute has passed", async () => {
  const { rule } = await workspace.addUnwantedRule(human, { text: "Spam" });
  const writes = await runInDurableObject(
    workspace,
    async (instance: Workspace, state) => {
      const count = () =>
        Number(
          state.storage.sql
            .exec<{ n: number }>("SELECT total_changes() AS n")
            .one().n,
        );
      const age = () =>
        state.storage.sql.exec(
          "UPDATE unwanted_rules SET last_blocked_at = ? WHERE id = ?",
          new Date(Date.now() - 61_000).toISOString(),
          rule.id,
        );
      instance.recordUnwantedBlock(rule.id, "A");
      // The last refusal of a burst: held, with no later block to carry it.
      instance.recordUnwantedBlock(rule.id, "B");
      const before = count();
      // Reads inside the minute leave the held block alone.
      expect(instance.listUnwantedRules()).toMatchObject([
        { blocked_count: 1, last_blocked_agent: "A" },
      ]);
      expect(count()).toBe(before);
      age();
      const aged = count();
      // get_canvas and the settings read the rules and write the held block.
      expect(instance.listUnwantedRules()).toMatchObject([
        { blocked_count: 2, last_blocked_agent: "B" },
      ]);
      instance.listUnwantedRules();
      const flushed = count() - aged;

      // Export writes a held block before it streams the rules.
      instance.recordUnwantedBlock(rule.id, "C");
      age();
      const exported = JSON.parse(
        await new Response(instance.exportWorkspace()).text(),
      ) as { unwanted_rules: UnwantedRule[] };
      expect(exported.unwanted_rules).toMatchObject([
        { blocked_count: 3, last_blocked_agent: "C" },
      ]);
      return flushed;
    },
  );
  expect(writes).toBe(1);
  expect(await rules()).toMatchObject([
    { blocked_count: 3, last_blocked_agent: "C" },
  ]);
});

it("keeps a marked item, or deletes it as not wanted", async () => {
  const { rule } = await workspace.addUnwantedRule(human, {
    text: "Vehicle research",
  });
  const mark = { rule_id: rule.id, text: rule.text };
  const kept = await workspace.addItem(
    { kind: "agent", scope: "report", name: "Codex" },
    { title: "Kept" },
    mark,
  );
  const dropped = await workspace.addItem(
    { kind: "agent", scope: "report", name: "Codex" },
    { title: "Dropped" },
    mark,
  );
  await runInDurableObject(workspace, (instance: Workspace) => {
    expect(() =>
      instance.keepItem(
        { kind: "agent", scope: "report", name: "Codex" },
        { item_id: kept.item_id },
      ),
    ).toThrow("Report scope");
  });
  await workspace.keepItem(human, { item_id: kept.item_id });
  expect(await workspace.getItem({ item_id: kept.item_id })).toMatchObject({
    unwanted_mark: null,
  });
  await workspace.deleteUnwantedItem(human, { item_id: dropped.item_id });
  expect(await itemTitles()).toEqual(["Kept"]);
  expect(await rules()).toMatchObject([
    { blocked_count: 1, last_blocked_agent: "Codex" },
  ]);
});

it("sends rules to browsers and undoes command-model rule changes", async () => {
  const response = await workspace.fetch(
    socketUpgrade(
      new Request("https://heed.test/ws", {
        headers: { Upgrade: "websocket" },
      }),
      user,
      "owner",
    ),
  );
  const socket = response.webSocket!;
  const messages: SocketMessage[] = [];
  socket.addEventListener("message", (event) =>
    messages.push(JSON.parse(event.data as string)),
  );
  socket.accept();
  const next = async (type: string) => {
    await vi.waitFor(() =>
      expect(messages.some((message) => message.type === type)).toBe(true),
    );
    return messages.splice(
      messages.findIndex((message) => message.type === type),
      1,
    )[0];
  };
  expect(await next("SNAPSHOT")).toMatchObject({
    settings: { unwanted_rules: [] },
  });

  const result = await runCommand(
    workspace,
    {
      next: vi
        .fn()
        .mockResolvedValueOnce({
          text: "",
          calls: [
            {
              id: "rule",
              name: "add_unwanted_rule",
              input: { text: "Vehicle research" },
            },
          ],
        })
        .mockResolvedValueOnce({ text: "Agents won't add those.", calls: [] }),
    },
    "don't add vehicle research stuff",
  );
  expect(result.changes).toEqual([
    { type: "unwanted_rule", id: expect.any(String) },
  ]);
  expect(await next("SETTINGS_UPDATE")).toMatchObject({
    settings: { unwanted_rules: [{ text: "Vehicle research" }] },
  });
  socket.send(
    JSON.stringify({
      type: "UNDO_COMMAND",
      requestId: "undo",
      input: { id: result.undoId },
    }),
  );
  expect(await next("ACK")).toMatchObject({ requestId: "undo" });
  expect(await rules()).toEqual([]);

  socket.send(
    JSON.stringify({
      type: "ADD_UNWANTED_RULE",
      requestId: "add",
      input: { text: "Spam", example_title: "Buy pills" },
    }),
  );
  const ack = await next("ACK");
  expect(ack).toMatchObject({ requestId: "add", rule_id: expect.any(String) });
  socket.send(
    JSON.stringify({
      type: "UPDATE_UNWANTED_RULE",
      requestId: "edit",
      input: {
        rule_id: (ack as { rule_id: string }).rule_id,
        text: "Spam offers",
      },
    }),
  );
  await vi.waitFor(async () =>
    expect(await rules()).toMatchObject([
      { text: "Spam offers", example_title: "Buy pills" },
    ]),
  );
  socket.close();
});

it("refuses to undo a rule removal into a full workspace", async () => {
  for (let index = 0; index < MAX_UNWANTED_RULES; index++)
    await workspace.addUnwantedRule(human, { text: `Rule ${index}` });
  const removed = (await rules())[0];
  const result = await runCommand(
    workspace,
    {
      next: vi
        .fn()
        .mockResolvedValueOnce({
          text: "",
          calls: [
            {
              id: "remove",
              name: "remove_unwanted_rule",
              input: { rule_id: removed.id },
            },
          ],
        })
        .mockResolvedValueOnce({ text: "Removed.", calls: [] }),
    },
    "remove the not-wanted rule about rule 0",
  );
  expect(result.undoId).toEqual(expect.any(String));
  await workspace.addUnwantedRule(human, { text: "Replacement" });
  expect(await rules()).toHaveLength(MAX_UNWANTED_RULES);

  const response = await workspace.fetch(
    socketUpgrade(
      new Request("https://heed.test/ws", {
        headers: { Upgrade: "websocket" },
      }),
      user,
      "owner",
    ),
  );
  const socket = response.webSocket!;
  const messages: SocketMessage[] = [];
  socket.addEventListener("message", (event) =>
    messages.push(JSON.parse(event.data as string)),
  );
  socket.accept();
  const reply = async (requestId: string) => {
    await vi.waitFor(() =>
      expect(
        messages.some(
          (message) =>
            "requestId" in message && message.requestId === requestId,
        ),
      ).toBe(true),
    );
    return messages.find(
      (message) => "requestId" in message && message.requestId === requestId,
    );
  };
  const undo = (requestId: string) =>
    socket.send(
      JSON.stringify({
        type: "UNDO_COMMAND",
        requestId,
        input: { id: result.undoId },
      }),
    );

  undo("full");
  expect(await reply("full")).toMatchObject({
    type: "ERROR",
    error: { message: expect.stringContaining("at most") },
  });
  const after = await rules();
  expect(after).toHaveLength(MAX_UNWANTED_RULES);
  expect(after.some(({ id }) => id === removed.id)).toBe(false);

  // With room again, the same undo still restores the rule.
  await workspace.removeUnwantedRule(human, { rule_id: after[0].id });
  undo("room");
  expect(await reply("room")).toMatchObject({ type: "ACK" });
  const restored = await rules();
  expect(restored).toHaveLength(MAX_UNWANTED_RULES);
  expect(restored.some(({ id }) => id === removed.id)).toBe(true);
  socket.close();
});

it("exports the rules", async () => {
  await workspace.addUnwantedRule(human, {
    text: "Vehicle research",
    example_title: "Fahrzeugrecherche dokumentieren",
  });
  const body = await new Response(await workspace.exportWorkspace()).json<{
    unwanted_rules: UnwantedRule[];
  }>();
  expect(body.unwanted_rules).toEqual([
    {
      id: expect.any(String),
      text: "Vehicle research",
      example_title: "Fahrzeugrecherche dokumentieren",
      external_key: null,
      created_at: expect.any(String),
      blocked_count: 0,
      last_blocked_at: null,
      last_blocked_agent: null,
    },
  ]);
});
