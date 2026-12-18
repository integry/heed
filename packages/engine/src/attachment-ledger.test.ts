import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { AttachmentLedger } from "./attachment-ledger";
import { ATTACHMENT_DEFAULT_ALLOWANCE } from "./attachment-limits";
import { getWorkspaceStub } from "./workspace";

const viewer = { kind: "human", id: "fixture-user" } as const;
const other = { kind: "agent", id: "fixture-user" } as const;
const start = 1_000_000;
const allowance = {
  ...ATTACHMENT_DEFAULT_ALLOWANCE,
  perItem: 2,
  workspaceBytes: 100,
};

async function setup() {
  const stub = getWorkspaceStub(env, crypto.randomUUID());
  const actor = { kind: "human" } as const;
  const { item_id: itemId } = await stub.addItem(actor, { title: "Work" });
  return { stub, itemId };
}

function request(itemId: string, bytes = 42) {
  return {
    id: crypto.randomUUID(),
    itemId,
    subject: viewer,
    digest: "a".repeat(42) + "A",
    bytes,
    mime: "text/plain" as const,
    name: "notes.txt",
  };
}

it("reserves atomically and persists a single-use, item- and actor-bound upload", async () => {
  const { stub, itemId } = await setup();
  const intent = request(itemId);
  const second = request(itemId);
  await runInDurableObject(stub, (_, { storage }) => {
    const ledger = new AttachmentLedger(storage);
    expect(ledger.reserve(intent, allowance, start)).toEqual({
      ok: true,
      expiresAt: start + 300_000,
    });
    expect(ledger.reserve(second, allowance, start)).toMatchObject({
      ok: true,
    });
    expect(ledger.reserve(request(itemId), allowance, start)).toMatchObject({
      ok: false,
      reason: expect.stringContaining("maximum of 2"),
    });
    expect(ledger.get(intent.id)).toBeUndefined();
    for (const mismatch of [
      { subject: other },
      { itemId: "other" },
      { bytes: 41 },
      { mime: "image/png" as const },
      { digest: "b".repeat(42) + "A" },
    ]) {
      expect(ledger.begin({ ...intent, ...mismatch }, start)).toBeUndefined();
    }
    expect(ledger.begin(intent, start)).toEqual({
      id: intent.id,
      until: start + 60_000,
    });
    expect(ledger.begin(intent, start)).toBeUndefined();
  });
  await evictDurableObject(stub);
  await runInDurableObject(stub, (_, { storage }) => {
    const ledger = new AttachmentLedger(storage);
    expect(ledger.finish(intent.id, itemId, other, start)).toBeUndefined();
    expect(ledger.finish(intent.id, itemId, viewer, start)).toMatchObject({
      name: "notes.txt",
      item_id: itemId,
      bytes: 42,
    });
    expect(ledger.get(intent.id)).toMatchObject({
      created_by: viewer.id,
      mime: "text/plain",
    });
    expect(ledger.finish(intent.id, itemId, viewer, start)).toBeUndefined();
    expect(ledger.remove(intent.id, itemId)).toBe(true);
    expect(ledger.get(intent.id)).toBeUndefined();
    expect(ledger.dueForCleanup(start)).toEqual([intent.id]);
    ledger.confirmRemoved(intent.id);
    expect(ledger.dueForCleanup(start)).toEqual([]);
  });
});

it("retains a bounded cleanup record when an ancestor is deleted during upload", async () => {
  const { stub, itemId } = await setup();
  const { item_id: child } = await stub.addItem(
    { kind: "human" },
    { title: "Child", parent_id: itemId },
  );
  const uploading = request(child);
  const ready = request(child);
  await runInDurableObject(stub, (_, { storage }) => {
    const ledger = new AttachmentLedger(storage);
    expect(ledger.reserve(uploading, allowance, start).ok).toBe(true);
    expect(ledger.reserve(ready, allowance, start).ok).toBe(true);
    ledger.begin(uploading, start);
    ledger.begin(ready, start);
    ledger.finish(ready.id, child, viewer, start);
    storage.sql.exec("DELETE FROM items WHERE id = ?", itemId);
    expect(ledger.get(ready.id)).toBeUndefined();
    expect(ledger.finish(uploading.id, child, viewer, start)).toBeUndefined();
    expect(ledger.dueForCleanup(start)).toContain(ready.id);
    expect(ledger.dueForCleanup(start)).not.toContain(uploading.id);
    ledger.confirmRemoved(ready.id);
    expect(ledger.dueForCleanup(start + 60_000)).toEqual([]);
    expect(ledger.dueForCleanup(start + 120_000)).toEqual([uploading.id]);
  });
});

it("refuses expired intents and ignores their unused bytes without mutating reads", async () => {
  const { stub, itemId } = await setup();
  await runInDurableObject(stub, (_, { storage }) => {
    const ledger = new AttachmentLedger(storage);
    const unused = request(itemId, 80);
    expect(ledger.reserve(unused, allowance, start).ok).toBe(true);
    expect(ledger.reserve(request(itemId), allowance, start)).toEqual({
      ok: false,
      reason: "This workspace has reached its attachment storage limit.",
    });
    const after = start + 300_000;
    expect(ledger.begin(unused, after)).toBeUndefined();
    expect(ledger.reserve(request(itemId), allowance, after).ok).toBe(true);
    expect(ledger.dueForCleanup(after)).toEqual([]);
    expect(
      storage.sql
        .exec("SELECT id FROM attachments WHERE id = ?", unused.id)
        .toArray(),
    ).toHaveLength(0);
  });
});

it("adds v23 attachment metadata to an existing v22 workspace without changing links", async () => {
  const { stub, itemId } = await setup();
  await runInDurableObject(stub, (_, { storage }) => {
    storage.sql.exec(
      "DROP TABLE attachments; UPDATE settings SET value='22' WHERE key='schema_version';",
    );
    storage.sql.exec(
      "UPDATE items SET links=? WHERE id=?",
      JSON.stringify([{ url: "https://example.test/", kind: "link" }]),
      itemId,
    );
  });
  await evictDurableObject(stub);
  expect((await stub.getSettings()).schema_version).toBe(23);
  await runInDurableObject(stub, (_, { storage }) => {
    expect(
      storage.sql
        .exec<{ links: string }>("SELECT links FROM items WHERE id=?", itemId)
        .one().links,
    ).toBe('[{"url":"https://example.test/","kind":"link"}]');
    expect(
      new AttachmentLedger(storage).reserve(request(itemId), allowance, start)
        .ok,
    ).toBe(true);
  });
});

it("caps each cleanup batch and lets later objects proceed during per-object backoff", async () => {
  const { stub, itemId } = await setup();
  await runInDurableObject(stub, (_, { storage }) => {
    const ledger = new AttachmentLedger(storage);
    const ids = Array.from({ length: 60 }, (_, i) => {
      const row = request(itemId);
      storage.sql.exec(
        `INSERT INTO attachments (id, name, mime, bytes, created_by, created_kind, created_at, state)
         VALUES (?, 'fixture.txt', 'text/plain', 1, 'fixture', 'human', ?, 'removed')`,
        row.id,
        start + i,
      );
      return row.id;
    });
    const batch = ledger.dueForCleanup(start);
    expect(batch).toEqual(ids.slice(0, 50));
    ledger.retryRemoval(batch[0], start);
    for (const id of batch.slice(1)) ledger.confirmRemoved(id);
    expect(ledger.dueForCleanup(start)).toEqual(ids.slice(50));
    for (const id of ids.slice(50)) ledger.confirmRemoved(id);
    expect(ledger.nextCleanupAt(start)).toBe(start + 60_000);
    expect(ledger.dueForCleanup(start)).toEqual([]);
    expect(ledger.dueForCleanup(start + 60_000)).toEqual([batch[0]]);
  });
});
