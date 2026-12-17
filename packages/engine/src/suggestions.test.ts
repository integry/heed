import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import {
  IGNORED_INSTRUCTION,
  MAX_AGENT_SUBITEMS_PER_DAY,
  MAX_PENDING_SUGGESTIONS,
  QUEUE_FULL_INSTRUCTION,
  SUGGESTED_INSTRUCTION,
  addPolicySentence,
} from "@heedwork/core";
import type { SocketMessage } from "@heedwork/core";
import { runCommand } from "./command-api";
import { getWorkspaceStub, socketUpgrade } from "./workspace";
import type { Workspace } from "./workspace";

const human = { kind: "human" } as const;
const user = { id: "u1", email: "user@example.test", name: "User" };
let id: string;
let workspace: ReturnType<typeof getWorkspaceStub>;

beforeEach(() => {
  id = `suggestions-${crypto.randomUUID()}`;
  workspace = getWorkspaceStub(env, id);
});

type ToolResult = {
  structuredContent: Record<string, unknown>;
  isError?: boolean;
};

async function rpc(secret: string, method: string, params: object) {
  return runInDurableObject(workspace, async (instance: Workspace) => {
    const { response } = await instance.mcp(
      new Request("https://heed.test/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }),
      secret,
      async () => ({ ok: true }),
    );
    return (await response.json<{ result: unknown }>()).result;
  });
}

function secretOf(token: string) {
  return token.slice(`heed_${id}_`.length);
}

async function mcp(token: string, name: string, args: object) {
  return (await rpc(secretOf(token), "tools/call", {
    name,
    arguments: args,
  })) as ToolResult;
}

async function instructions(token: string) {
  const result = (await rpc(secretOf(token), "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  })) as { instructions: string };
  return result.instructions;
}

async function titles() {
  return (await workspace.getCanvas({ include_done: true })).items
    .map(({ title }) => title)
    .sort();
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

it("queues an agent's top-level item as a suggestion in a new workspace", async () => {
  const { token, id: tokenId } = await workspace.createToken("Codex");
  const result = await mcp(token, "add_item", {
    title: "Upgrade the SDK",
    project: "Platform",
    scheduled_on: today(),
    priority: 8,
    note: "Breaking change in v5",
    reason: "The build warns about the deprecated SDK on every run.",
  });
  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toEqual({
    added: false,
    suggested: true,
    suggestion_id: expect.any(String),
    instruction: SUGGESTED_INSTRUCTION,
    guidance_updated_at: null,
  });
  expect(await titles()).toEqual([]);
  expect(await workspace.listSuggestions()).toEqual([
    {
      id: result.structuredContent.suggestion_id,
      token_id: tokenId,
      agent: "Codex",
      title: "Upgrade the SDK",
      short_title: null,
      note: "Breaking change in v5",
      // The project does not exist yet: the suggestion keeps its name.
      project_id: null,
      project: "Platform",
      parent_id: null,
      scheduled_on: today(),
      priority: 8,
      reason: "The build warns about the deprecated SDK on every run.",
      created_at: expect.any(String),
    },
  ]);

  // The same title again returns the pending suggestion, not a second one.
  const again = await mcp(token, "add_item", { title: "upgrade the SDK " });
  expect(again.structuredContent.suggestion_id).toBe(
    result.structuredContent.suggestion_id,
  );
  expect(await workspace.listSuggestions()).toHaveLength(1);

  // People's own adds are never affected.
  await workspace.addItem(human, { title: "Mine" });
  expect(await titles()).toEqual(["Mine"]);
});

it("drops new items under Ignore with a non-error reply and stores nothing", async () => {
  await workspace.setAddPolicy(human, { policy: "ignore" });
  const { token } = await workspace.createToken("Codex");
  const result = await mcp(token, "add_item", { title: "Noise" });
  expect(result.isError).toBeUndefined();
  expect(result.structuredContent).toEqual({
    added: false,
    status: "rejected_by_policy",
    policy: "ignore",
    instruction: IGNORED_INSTRUCTION,
    guidance_updated_at: null,
  });
  expect(await titles()).toEqual([]);
  expect(await workspace.listSuggestions()).toEqual([]);
});

it("lets a token override the workspace policy, and null follow it", async () => {
  const free = await workspace.createToken("Deploy bot");
  const codex = await workspace.createToken("Codex");
  await workspace.setAddPolicy(human, { token_id: free.id, policy: "free" });
  expect(
    (await mcp(free.token, "add_item", { title: "Deploy" })).structuredContent,
  ).toMatchObject({ item_id: expect.any(String) });
  expect(
    (await mcp(codex.token, "add_item", { title: "Refactor" }))
      .structuredContent,
  ).toMatchObject({ suggested: true });

  await workspace.setAddPolicy(human, { policy: "free" });
  await workspace.setAddPolicy(human, {
    token_id: codex.id,
    policy: "ignore",
  });
  expect(
    (await mcp(codex.token, "add_item", { title: "Lint" })).structuredContent,
  ).toMatchObject({ status: "rejected_by_policy" });
  await workspace.setAddPolicy(human, { token_id: codex.id, policy: null });
  expect(
    (await mcp(codex.token, "add_item", { title: "Lint" })).structuredContent,
  ).toMatchObject({ item_id: expect.any(String) });
  expect(await titles()).toEqual(["Deploy", "Lint"]);
  expect(
    Object.fromEntries(
      (await workspace.listTokens()).map(({ label, add_policy }) => [
        label,
        add_policy,
      ]),
    ),
  ).toEqual({ "Deploy bot": "free", Codex: null });
  // Agents cannot change the policy.
  await runInDurableObject(workspace, (instance: Workspace) => {
    expect(() =>
      instance.setAddPolicy(
        { kind: "agent", name: "Codex", scope: "steer", token_id: codex.id },
        { policy: "free" },
      ),
    ).toThrow("Agents cannot change the add policy.");
  });
});

it("always takes updates to existing items, whatever the policy", async () => {
  await workspace.setAddPolicy(human, { policy: "ignore" });
  const { token } = await workspace.createToken("Codex");
  const { item_id } = await workspace.addItem(human, {
    title: "Ship it",
    external_key: "repo#ship",
  });
  const progress = await mcp(token, "report_progress", {
    item_id,
    status: "active",
    note: "Started",
  });
  expect(progress.isError).toBeUndefined();
  const keyed = await mcp(token, "add_item", {
    title: "Ship it now",
    external_key: "repo#ship",
  });
  expect(keyed.structuredContent).toMatchObject({ item_id });
  const done = await mcp(token, "report_progress", {
    item_id,
    status: "done",
  });
  expect(done.isError).toBeUndefined();
  expect(await workspace.getItem({ item_id })).toMatchObject({
    title: "Ship it now",
    status: "done",
  });
});

it("adds sub-items under Today, This week or the agent's own item, up to five a day", async () => {
  const { token } = await workspace.createToken("Codex");
  const todayParent = await workspace.addItem(human, {
    title: "Today goal",
    scheduled_on: today(),
  });
  const backlogParent = await workspace.addItem(human, {
    title: "Someday goal",
  });
  const ownParent = await workspace.addItem(human, {
    title: "Codex goal",
    agent_name: "codex",
  });

  for (let index = 0; index < MAX_AGENT_SUBITEMS_PER_DAY; index++)
    expect(
      (
        await mcp(token, "add_item", {
          title: `Step ${index}`,
          parent_id: todayParent.item_id,
        })
      ).structuredContent,
    ).toMatchObject({ item_id: expect.any(String) });
  // The sixth sub-item in a day follows the policy.
  expect(
    (
      await mcp(token, "add_item", {
        title: "Step 5",
        parent_id: todayParent.item_id,
      })
    ).structuredContent,
  ).toMatchObject({ suggested: true });

  expect(
    (
      await mcp(token, "add_item", {
        title: "Backlog step",
        parent_id: backlogParent.item_id,
        reason: "Needed before the goal can start.",
      })
    ).structuredContent,
  ).toMatchObject({ suggested: true });
  expect(
    (
      await mcp(token, "add_item", {
        title: "Own step",
        parent_id: ownParent.item_id,
      })
    ).structuredContent,
  ).toMatchObject({ item_id: expect.any(String) });

  const suggestions = await workspace.listSuggestions();
  expect(
    suggestions.map(({ title, parent_id, project_id }) => ({
      title,
      parent_id,
      project_id,
    })),
  ).toEqual(
    expect.arrayContaining([
      {
        title: "Backlog step",
        parent_id: backlogParent.item_id,
        project_id: "inbox",
      },
      { title: "Step 5", parent_id: todayParent.item_id, project_id: "inbox" },
    ]),
  );

  // Under Ignore an unscoped sub-item is dropped, a scoped one still goes in.
  await workspace.setAddPolicy(human, { policy: "ignore" });
  expect(
    (
      await mcp(token, "add_item", {
        title: "Dropped step",
        parent_id: backlogParent.item_id,
      })
    ).structuredContent,
  ).toMatchObject({ status: "rejected_by_policy" });
  expect(
    (
      await mcp(token, "add_item", {
        title: "Own step 2",
        parent_id: ownParent.item_id,
      })
    ).structuredContent,
  ).toMatchObject({ item_id: expect.any(String) });
  expect(await titles()).not.toContain("Dropped step");
  expect(await titles()).toContain("Own step 2");
});

it("lets the assistant's user-requested adds bypass the policy, and no one else's", async () => {
  await workspace.setAddPolicy(human, { policy: "ignore" });
  await runInDurableObject(workspace, async (instance: Workspace) => {
    const assistant = await instance.issueAssistantAccessToken(
      "https://heed.test/mcp",
      user,
    );
    const secret = assistant.access_token.slice(`heed_${id}_`.length);
    const call = async (args: object) =>
      (
        (await (
          await instance.mcp(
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
          )
        ).response.json()) as { result: ToolResult }
      ).result.structuredContent;
    expect(await call({ title: "Asked for", user_requested: true })).toEqual(
      expect.objectContaining({ item_id: expect.any(String) }),
    );
    expect(await call({ title: "Not asked for" })).toMatchObject({
      status: "rejected_by_policy",
    });
  });
  const { token } = await workspace.createToken("Codex", "steer");
  expect(
    (
      await mcp(token, "add_item", {
        title: "Vouched",
        user_requested: true,
      })
    ).structuredContent,
  ).toMatchObject({ status: "rejected_by_policy" });
  expect(await titles()).toEqual(["Asked for"]);
});

it("expires suggestions after seven days and prunes them on writes", async () => {
  const { token } = await workspace.createToken("Codex");
  await mcp(token, "add_item", { title: "Old idea" });
  await runInDurableObject(workspace, (_, { storage: { sql } }) => {
    sql.exec(
      "UPDATE suggestions SET created_at = ?",
      new Date(Date.now() - 7 * 24 * 60 * 60 * 1000 - 1000).toISOString(),
    );
  });
  // Expiry is derived from the timestamp: no timer removed the row yet.
  expect(await workspace.listSuggestions()).toEqual([]);
  const rows = () =>
    runInDurableObject(workspace, (_, { storage: { sql } }) =>
      sql.exec("SELECT title FROM suggestions").toArray(),
    );
  expect(await rows()).toEqual([{ title: "Old idea" }]);
  await mcp(token, "add_item", { title: "New idea" });
  expect(await rows()).toEqual([{ title: "New idea" }]);
  // Nothing ticks to expire them.
  await runInDurableObject(workspace, async (_, state) => {
    expect(await state.storage.getAlarm()).toBeNull();
  });
});

it("tells an agent with ten pending suggestions to stop", async () => {
  const { token } = await workspace.createToken("Codex");
  const other = await workspace.createToken("Claude");
  for (let index = 0; index < MAX_PENDING_SUGGESTIONS; index++)
    expect(
      (await mcp(token, "add_item", { title: `Idea ${index}` }))
        .structuredContent,
    ).toMatchObject({ suggested: true });
  const full = await mcp(token, "add_item", { title: "One more" });
  expect(full.isError).toBeUndefined();
  expect(full.structuredContent).toEqual({
    added: false,
    status: "queue_full",
    instruction: QUEUE_FULL_INSTRUCTION,
    guidance_updated_at: null,
  });
  // The cap is per connection.
  expect(
    (await mcp(other.token, "add_item", { title: "Other idea" }))
      .structuredContent,
  ).toMatchObject({ suggested: true });
  expect(await workspace.listSuggestions()).toHaveLength(
    MAX_PENDING_SUGGESTIONS + 1,
  );
});

it("accepts and dismisses suggestions over the WebSocket", async () => {
  const { token } = await workspace.createToken("Codex");
  const project = await workspace.createProject({ name: "Platform" });
  const accepted = await mcp(token, "add_item", {
    title: "Upgrade the SDK",
    project: "Platform",
    priority: 8,
    external_key: "repo#sdk",
  });
  await mcp(token, "add_item", { title: "Second" });
  await mcp(token, "add_item", { title: "Third" });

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
    settings: {
      add_policy: "suggest",
      suggestions: [
        { title: "Third" },
        { title: "Second" },
        { title: "Upgrade the SDK", project_id: project.id },
      ],
    },
  });

  socket.send(
    JSON.stringify({
      type: "ACCEPT_SUGGESTION",
      requestId: "accept",
      input: { suggestion_id: accepted.structuredContent.suggestion_id },
    }),
  );
  const ack = (await next("ACK")) as { requestId: string; item_id: string };
  expect(ack).toMatchObject({
    requestId: "accept",
    item_id: expect.any(String),
  });
  expect(await workspace.getItem({ item_id: ack.item_id })).toMatchObject({
    title: "Upgrade the SDK",
    project_id: project.id,
    priority: 8,
    external_key: "repo#sdk",
    created_by: "agent",
    agent_name: "Codex",
  });
  expect(await next("ITEM_UPSERT")).toMatchObject({
    item: { id: ack.item_id },
  });
  expect(await next("SETTINGS_UPDATE")).toMatchObject({
    settings: { suggestions: [{ title: "Third" }, { title: "Second" }] },
  });

  const ids = (await workspace.listSuggestions()).map(({ id }) => id);
  socket.send(
    JSON.stringify({
      type: "DISMISS_SUGGESTIONS",
      requestId: "dismiss",
      input: { suggestion_ids: ids },
    }),
  );
  expect(await next("ACK")).toMatchObject({ requestId: "dismiss" });
  expect(await next("SETTINGS_UPDATE")).toMatchObject({
    settings: { suggestions: [] },
  });
  expect(await titles()).toEqual(["Upgrade the SDK"]);

  socket.send(
    JSON.stringify({
      type: "ACCEPT_SUGGESTION",
      requestId: "gone",
      input: { suggestion_id: ids[0] },
    }),
  );
  expect(await next("ERROR")).toMatchObject({
    requestId: "gone",
    error: { message: "Suggestion not found" },
  });

  socket.send(
    JSON.stringify({
      type: "SET_ADD_POLICY",
      requestId: "policy",
      input: { policy: "free" },
    }),
  );
  expect(await next("ACK")).toMatchObject({ requestId: "policy" });
  expect(await next("SETTINGS_UPDATE")).toMatchObject({
    settings: { add_policy: "free" },
  });
  socket.close();
});

it("states the caller's effective policy up front in the instructions and get_canvas", async () => {
  const { token, id: tokenId } = await workspace.createToken("Codex");
  await workspace.setGuidance(human, "Billing first.");
  const suggest = await instructions(token);
  expect(suggest.startsWith(`${addPolicySentence("suggest")}\n\n`)).toBe(true);
  expect(suggest).toMatch(/Billing first\.$/);
  expect(addPolicySentence("suggest")).toBe(
    "Adding items: new top-level items you add become suggestions the user approves; sub-items go straight in only under an item in Today or This week or one you are working on. Updates to existing items always work.",
  );

  await workspace.setAddPolicy(human, { token_id: tokenId, policy: "ignore" });
  expect(
    (await instructions(token)).startsWith(
      "Adding items: this workspace doesn't take new items from you; only update existing items.",
    ),
  ).toBe(true);
  const canvas = await mcp(token, "get_canvas", {});
  expect(Object.keys(canvas.structuredContent).slice(0, 2)).toEqual([
    "add_policy",
    "adding_items",
  ]);
  expect(canvas.structuredContent).toMatchObject({
    add_policy: "ignore",
    adding_items: addPolicySentence("ignore"),
  });

  await workspace.setAddPolicy(human, { token_id: tokenId, policy: "free" });
  expect(
    (await instructions(token)).startsWith(
      "Adding items: you may add new items directly.",
    ),
  ).toBe(true);
});

it("sets a connection's policy from the command model, with Undo", async () => {
  const codex = await workspace.createToken("Codex");
  const model = (input: object) => ({
    next: vi
      .fn()
      .mockResolvedValueOnce({
        text: "",
        calls: [{ id: "policy", name: "set_add_policy", input }],
      })
      .mockResolvedValueOnce({
        text: "Codex can now only suggest new items.",
        calls: [],
      }),
  });
  const result = await runCommand(
    workspace,
    model({ agent: "codex", policy: "suggest" }),
    "Codex can only suggest new items",
  );
  expect(result.changes).toEqual([{ type: "add_policy", id: codex.id }]);
  expect(result.undoId).toEqual(expect.any(String));
  expect((await workspace.listTokens())[0].add_policy).toBe("suggest");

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
  socket.send(
    JSON.stringify({
      type: "UNDO_COMMAND",
      requestId: "undo",
      input: { id: result.undoId },
    }),
  );
  await vi.waitFor(() =>
    expect(messages).toContainEqual(
      expect.objectContaining({ type: "ACK", requestId: "undo" }),
    ),
  );
  expect((await workspace.listTokens())[0].add_policy).toBeNull();
  socket.close();

  const unknown = await runCommand(
    workspace,
    model({ agent: "nobody", policy: "ignore" }),
    "ignore new items from nobody",
  );
  expect(unknown.changes).toEqual([]);
});
