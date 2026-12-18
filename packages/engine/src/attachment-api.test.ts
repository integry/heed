import {
  createExecutionContext,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { createApp } from "./app";
import type { AppEnv } from "./app";
import { ATTACHMENT_DEFAULT_ALLOWANCE } from "./attachment-limits";
import { attachmentKey, r2Attachments } from "./attachment-storage";
import { tokenParts } from "./token-secrets";
import type { UsageEvent } from "./seams";
import type { AttachmentTestWorkspace } from "./test-host";

const local = env as Env & {
  ATTACHMENT_WORKSPACE: DurableObjectNamespace<AttachmentTestWorkspace>;
  TEST_ATTACHMENTS: R2Bucket;
};
const origin = "https://heed.test";
const fixturePng = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jZ1sAAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);
const human = { kind: "human" } as const;

async function fixture(enabled = true) {
  const workspaceId = crypto.randomUUID();
  const workspace = local.ATTACHMENT_WORKSPACE.getByName(workspaceId);
  const { item_id } = await workspace.addItem(human, { title: "Test" });
  const { token } = await workspace.createToken("Test agent");
  const usage: UsageEvent[] = [];
  const app = createApp({
    auth: {
      async session(request) {
        const name = request.headers.get("X-Test-Role");
        return name
          ? {
              workspaceId,
              user: {
                id: "fixture-user",
                email: "fixture@example.test",
                name: "Fixture",
              },
              role: name,
            }
          : null;
      },
      async workspaceForToken(token) {
        return tokenParts(token)?.workspaceId ?? null;
      },
      async handleAuthRoute() {
        return new Response(null, { status: 404 });
      },
    },
    limits: {
      async check() {
        return { ok: true };
      },
    },
    keys: {
      async commandProvider() {
        return { configuration: null, managed: false };
      },
    },
    usage: {
      async record(_id, event) {
        usage.push(event);
      },
    },
    ...(enabled && {
      attachments: r2Attachments(local.TEST_ATTACHMENTS),
      attachmentAllowance: () => ({
        ...ATTACHMENT_DEFAULT_ALLOWANCE,
        perItem: 2,
        fileBytes: 128,
      }),
    }),
  });
  const bindings = {
    ...local,
    WORKSPACE: local.ATTACHMENT_WORKSPACE,
  } satisfies AppEnv;
  const context = createExecutionContext();
  const request = (path: string, init?: RequestInit) =>
    app.fetch(new Request(new URL(path, origin), init), bindings, context);
  const upload = (body: Uint8Array<ArrayBuffer>, headers: HeadersInit = {}) =>
    request(`/api/items/${item_id}/attachments`, {
      method: "POST",
      headers: {
        Origin: origin,
        "X-Test-Role": "owner",
        "X-Heed-Filename": "example.png",
        "X-Heed-Bytes": String(body.length),
        "Content-Type": "image/png",
        ...headers,
      },
      body,
    });
  const mcp = async (method: string, params = {}) => {
    const response = await request("/mcp", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    return (
      await response.json<{
        result: {
          structuredContent?: Record<string, unknown>;
          isError?: boolean;
          tools?: { name: string }[];
        };
      }>()
    ).result;
  };
  return {
    workspaceId,
    workspace,
    item_id,
    token,
    request,
    upload,
    mcp,
    context,
    usage,
  };
}

it("streams a browser upload, protects scope, and deletes the private R2 object", async () => {
  const f = await fixture();
  const refused = await f.upload(fixturePng, { "X-Test-Role": "viewer" });
  expect(refused.status).toBe(403);
  const spoofed = await f.upload(fixturePng, {
    Origin: "https://elsewhere.test",
  });
  expect(spoofed.status).toBe(403);
  const wrong = await f.upload(new Uint8Array([1, 2, 3]));
  expect(wrong.status).toBe(400);
  const saved = await f.upload(fixturePng, { "X-Test-Role": "editor" });
  expect(saved.status).toBe(201);
  const info = await saved.json<{ id: string; url: string }>();
  expect((await f.request(info.url)).status).toBe(401);
  const download = await f.request(info.url, {
    headers: { "X-Test-Role": "viewer" },
  });
  expect(download.headers.get("Content-Type")).toBe("image/png");
  expect(download.headers.get("Content-Disposition")).toMatch(/^inline/);
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(fixturePng);
  const outsider = await fixture();
  expect(
    (
      await outsider.request(info.url, {
        headers: { Authorization: `Bearer ${outsider.token}` },
      })
    ).status,
  ).toBe(404);

  await f.workspace.deleteItem(human, { item_id: f.item_id });
  await waitOnExecutionContext(f.context);
  await runInDurableObject(f.workspace, (_, ctx) => {
    expect(
      ctx.storage.sql
        .exec("SELECT id FROM attachments WHERE id = ?", info.id)
        .toArray(),
    ).toHaveLength(0);
  });
  expect(
    await local.TEST_ATTACHMENTS.get(attachmentKey(f.workspaceId, info.id)),
  ).toBeNull();
  expect(f.usage).toContainEqual({
    type: "attachment.create",
    bytes: fixturePng.length,
  });
});

it("accepts single-use token-bound uploads and inline MCP without persisting payload bytes; counts only in canvas", async () => {
  const f = await fixture();
  expect((await f.mcp("tools/list")).tools?.map(({ name }) => name)).toContain(
    "attach_file",
  );
  const details = {
    item_id: f.item_id,
    name: "report.png",
    mime: "image/png",
    bytes: fixturePng.length,
  };
  const upload = await f.mcp("tools/call", {
    name: "attach_file",
    arguments: details,
  });
  expect(upload.isError).toBeUndefined();
  const { upload_url, headers, id } = upload.structuredContent as {
    upload_url: string;
    headers: Record<string, string>;
    id: string;
  };
  expect(new URL(upload_url).origin).toBe(origin);
  const outsider = await fixture();
  const put = (token: string, extra = {}) =>
    f.request(upload_url, {
      method: "PUT",
      headers: { ...headers, Authorization: `Bearer ${token}`, ...extra },
      body: fixturePng,
    });
  expect((await put(outsider.token)).status).toBe(404);
  expect(
    (await put(f.token, { "X-Heed-Upload-Token": "A".repeat(43) })).status,
  ).toBe(404);
  expect((await put(f.token, { "X-Heed-Filename": "wrong.png" })).status).toBe(
    404,
  );
  expect((await put(f.token)).status).toBe(201);
  expect((await put(f.token)).status).toBe(404);
  const inline = await f.mcp("tools/call", {
    name: "attach_file",
    arguments: {
      ...details,
      content_base64: btoa(String.fromCharCode(...fixturePng)),
    },
  });
  expect(inline.isError).toBeUndefined();
  expect(inline.structuredContent?.attachment).toMatchObject({
    name: "report.png",
    width: 1,
    height: 1,
  });
  const item = await f.mcp("tools/call", {
    name: "get_item",
    arguments: { item_id: f.item_id },
  });
  expect(item.structuredContent?.item).toMatchObject({
    attachments: expect.arrayContaining([
      expect.objectContaining({ id, url: `${origin}/api/attachments/${id}` }),
    ]),
  });
  const canvas = await f.mcp("tools/call", {
    name: "get_canvas",
    arguments: {},
  });
  expect(canvas.structuredContent?.items).toMatchObject([
    { attachment_count: 2 },
  ]);
  expect(canvas.structuredContent?.items).not.toMatchObject([
    { attachments: expect.anything() },
  ]);
  const excess = await f.mcp("tools/call", {
    name: "attach_file",
    arguments: details,
  });
  expect(excess.isError).toBe(true);
  expect(excess.structuredContent?.error).toMatch(/maximum of 2/);
  await f.workspace.resetWorkspace();
  expect(
    await local.TEST_ATTACHMENTS.get(attachmentKey(f.workspaceId, id)),
  ).toBeNull();
});

it("does not advertise or activate attachments when the storage seam is absent", async () => {
  const f = await fixture(false);
  const caps = await f.request("/api/me", {
    headers: { "X-Test-Role": "owner" },
  });
  expect(await caps.json()).toMatchObject({
    capabilities: { attachments: false },
  });
  expect(
    (await f.mcp("tools/list")).tools?.map(({ name }) => name),
  ).not.toContain("attach_file");
  expect((await f.upload(fixturePng)).status).toBe(503);
});

it("persists a reconciliation wake and cleans an interrupted upload while the workspace is idle", async () => {
  const f = await fixture();
  const issue = await f.mcp("tools/call", {
    name: "attach_file",
    arguments: {
      item_id: f.item_id,
      name: "pending.txt",
      mime: "text/plain",
      bytes: 1,
    },
  });
  const { id } = issue.structuredContent as { id: string };
  const key = attachmentKey(f.workspaceId, id);
  await runInDurableObject(f.workspace, async (_, { storage }) => {
    expect(await storage.getAlarm()).not.toBeNull();
    storage.sql.exec(
      "UPDATE attachments SET state = 'uploading', digest = NULL, until = ? WHERE id = ?",
      Date.now() - 120_000,
      id,
    );
  });
  await local.TEST_ATTACHMENTS.put(key, "x");
  expect(await local.TEST_ATTACHMENTS.get(key)).not.toBeNull();
  expect(await runDurableObjectAlarm(f.workspace)).toBe(true);
  expect(await local.TEST_ATTACHMENTS.get(key)).toBeNull();
});

it("clears legacy KV and activity on reset and durably retries cleanup of a real attachment", async () => {
  const f = await fixture();
  const saved = await f.upload(fixturePng);
  expect(saved.status).toBe(201);
  const { id } = await saved.json<{ id: string }>();
  const key = attachmentKey(f.workspaceId, id);
  const oldAlarm = Date.now() + 900_000;
  await runInDurableObject(f.workspace, async (_, { storage }) => {
    await storage.put("grant", "old grant");
    storage.kv.put("other-state", { old: true });
    await storage.setAlarm(oldAlarm);
  });
  await f.workspace.failNextAttachmentDelete();
  await f.workspace.resetWorkspace();
  expect(await f.workspace.getAttachment(id)).toBeUndefined();
  expect(await local.TEST_ATTACHMENTS.get(key)).not.toBeNull();
  const tokenCheck = await f.request("/mcp", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${f.token}`,
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  expect(tokenCheck.status).toBe(401);
  await runInDurableObject(f.workspace, async (_, { storage }) => {
    expect(await storage.get("grant")).toBeUndefined();
    expect(storage.kv.get("other-state")).toBeUndefined();
    const alarm = await storage.getAlarm();
    expect(alarm).not.toBeNull();
    expect(alarm).toBeLessThan(oldAlarm);
    storage.sql.exec(
      "UPDATE attachments SET retry_at = ? WHERE id = ?",
      Date.now(),
      id,
    );
  });
  expect(await runDurableObjectAlarm(f.workspace)).toBe(true);
  expect(await local.TEST_ATTACHMENTS.get(key)).toBeNull();
});
