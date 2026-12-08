import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import type { Actor, Item } from "@heedwork/core";
import { getWorkspaceStub } from "./workspace";

const human = {
  kind: "human",
  user: { id: "u1", email: "ada@example.com", name: "Ada" },
} satisfies Actor;
const agent = {
  kind: "agent",
  scope: "report",
  name: "OpenAI Dot",
} satisfies Actor;
const steer = {
  kind: "agent",
  scope: "steer",
  name: "Interactive",
} satisfies Actor;

function newWorkspace() {
  return getWorkspaceStub(env, crypto.randomUUID());
}

type Stub = ReturnType<typeof newWorkspace>;

async function item(stub: Stub, id: string) {
  return (await stub.getItem({ item_id: id })) as Item;
}

async function notes(stub: Stub, id: string) {
  return runInDurableObject(stub, (_, { storage: { sql } }) =>
    sql
      .exec<{ kind: string; actor: string; detail: string }>(
        "SELECT kind, actor, detail FROM events WHERE item_id = ? ORDER BY id",
        id,
      )
      .toArray()
      .map(({ kind, actor, detail }) => ({
        kind,
        actor,
        detail: JSON.parse(detail) as Record<string, unknown>,
      })),
  );
}

/** Ages the item's heartbeat so an unblock sends it back to queued. */
async function staleHeartbeat(stub: Stub, id: string) {
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(
      "UPDATE items SET last_heartbeat_at = ? WHERE id = ?",
      new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      id,
    );
  });
}

/** An agent's chart analyser blocked on another Heed item. */
async function blockedOnPrerequisite(stub: Stub) {
  const { item_id: prerequisite } = await stub.addItem(human, {
    title: "Fahrzeugrecherche dokumentieren",
  });
  const { item_id: chart } = await stub.addItem(agent, {
    title: "Implement the Goforex chart analyser",
    status: "active",
  });
  const report = await stub.reportProgress(agent, {
    item_id: chart,
    status: "blocked",
    blocked_by_id: prerequisite,
    note: "Needs the vehicle research first",
  });
  expect(report.status).toBe("blocked");
  return { prerequisite, chart };
}

it("records the dependency and the block's reason for blocked_by_id", async () => {
  const stub = newWorkspace();
  const { prerequisite, chart } = await blockedOnPrerequisite(stub);
  expect(await item(stub, chart)).toMatchObject({
    status: "blocked",
    blocked_by_reason_id: prerequisite,
  });
  expect(await stub.listDependencies()).toEqual([
    { item_id: chart, blocked_by_id: prerequisite },
  ]);

  // Only a block can name its cause, and only an open item can be one.
  const { item_id: finished } = await stub.addItem(human, {
    title: "Finished",
    status: "done",
  });
  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.reportProgress(agent, {
        item_id: chart,
        status: "active",
        blocked_by_id: prerequisite,
      }),
    ).toThrow('blocked_by_id is only valid with status: "blocked"');
    expect(() =>
      workspace.reportProgress(agent, {
        item_id: chart,
        blocked_by_id: prerequisite,
      }),
    ).toThrow("blocked_by_id is only valid");
    expect(() =>
      workspace.reportProgress(agent, {
        item_id: chart,
        status: "blocked",
        blocked_by_id: "missing",
      }),
    ).toThrow("Item not found");
    expect(() =>
      workspace.reportProgress(agent, {
        item_id: chart,
        status: "blocked",
        blocked_by_id: finished,
      }),
    ).toThrow("already done");
  });
});

it.each([
  ["done", "was finished"],
  ["cancelled", "was cancelled"],
] as const)(
  "clears a block when its prerequisite is %s, in the same write",
  async (status, outcome) => {
    const stub = newWorkspace();
    const { prerequisite, chart } = await blockedOnPrerequisite(stub);

    const result = await stub.reportProgress(human, {
      item_id: prerequisite,
      status,
    });
    // One operation changed both rows.
    expect(result.items.map(({ id }) => id).sort()).toEqual(
      [prerequisite, chart].sort(),
    );
    const note = `Unblocked: 'Fahrzeugrecherche dokumentieren' ${outcome}.`;
    // The agent reported a minute ago, so the work goes back to active.
    expect(await item(stub, chart)).toMatchObject({
      status: "active",
      blocked_by_reason_id: null,
      note,
    });
    expect((await notes(stub, chart)).slice(-2)).toEqual([
      {
        kind: "status",
        actor: "Ada",
        detail: { old: "blocked", new: "active" },
      },
      {
        kind: "note",
        actor: "Ada",
        detail: { old: "Needs the vehicle research first", new: note },
      },
    ]);
    // The agent's next report shows the new status.
    expect((await stub.reportProgress(agent, { item_id: chart })).status).toBe(
      "active",
    );
  },
);

it("clears a block when its prerequisite is deleted, back to queued without a fresh heartbeat", async () => {
  const stub = newWorkspace();
  const { prerequisite, chart } = await blockedOnPrerequisite(stub);
  await staleHeartbeat(stub, chart);

  const result = await stub.deleteItem(steer, { item_id: prerequisite });
  expect(result.items.map(({ id }) => id).sort()).toEqual(
    [prerequisite, chart].sort(),
  );
  // Only the deleted item counts, not the dependent it unblocked.
  expect(result.deleted_count).toBe(1);
  expect(await item(stub, chart)).toMatchObject({
    status: "queued",
    blocked_by_reason_id: null,
    note: "Unblocked: 'Fahrzeugrecherche dokumentieren' was deleted.",
  });
  expect(await stub.listDependencies()).toEqual([]);
  const canvas = await stub.getCanvas({});
  expect(canvas.items.find(({ id }) => id === chart)?.status).toBe("queued");
});

it("clears a block when a prerequisite's parent is deleted with it", async () => {
  const stub = newWorkspace();
  const { item_id: goal } = await stub.addItem(human, { title: "Research" });
  const { item_id: prerequisite } = await stub.addItem(human, {
    title: "Vehicle notes",
    parent_id: goal,
  });
  const { item_id: chart } = await stub.addItem(agent, { title: "Chart" });
  await stub.reportProgress(agent, {
    item_id: chart,
    status: "blocked",
    blocked_by_id: prerequisite,
  });
  await stub.deleteItem(human, { item_id: goal });
  expect(await item(stub, chart)).toMatchObject({
    status: "active",
    note: "Unblocked: 'Vehicle notes' was deleted.",
  });
});

it("clears a block when its edge is removed", async () => {
  const stub = newWorkspace();
  const { prerequisite, chart } = await blockedOnPrerequisite(stub);
  await stub.setDependency(human, {
    item_id: chart,
    blocked_by_id: prerequisite,
    action: "remove",
  });
  expect(await item(stub, chart)).toMatchObject({
    status: "active",
    blocked_by_reason_id: null,
    note: "Unblocked: 'Fahrzeugrecherche dokumentieren' is no longer a prerequisite.",
  });
});

it("keeps other dependents blocked when one edge to a shared prerequisite is removed", async () => {
  const stub = newWorkspace();
  const { prerequisite, chart } = await blockedOnPrerequisite(stub);
  const { item_id: report } = await stub.addItem(agent, {
    title: "Write the report",
  });
  await stub.reportProgress(agent, {
    item_id: report,
    status: "blocked",
    blocked_by_id: prerequisite,
  });
  await stub.setDependency(human, {
    item_id: chart,
    blocked_by_id: prerequisite,
    action: "remove",
  });
  expect(await item(stub, chart)).toMatchObject({
    status: "active",
    blocked_by_reason_id: null,
  });
  expect(await item(stub, report)).toMatchObject({
    status: "blocked",
    blocked_by_reason_id: prerequisite,
  });
  // The remaining dependent still clears when its prerequisite finishes.
  await stub.reportProgress(human, { item_id: prerequisite, status: "done" });
  expect(await item(stub, report)).toMatchObject({
    status: "active",
    blocked_by_reason_id: null,
    note: "Unblocked: 'Fahrzeugrecherche dokumentieren' was finished.",
  });
});

it("leaves a bare block alone when other items finish or are deleted", async () => {
  const stub = newWorkspace();
  const { item_id: other } = await stub.addItem(human, { title: "Other" });
  const { item_id: bare } = await stub.addItem(agent, { title: "Deploy" });
  await stub.reportProgress(agent, {
    item_id: bare,
    status: "blocked",
    note: "The staging cluster is down",
  });
  await stub.setDependency(human, {
    item_id: bare,
    blocked_by_id: other,
    action: "add",
  });
  await stub.reportProgress(human, { item_id: other, status: "done" });
  expect(await item(stub, bare)).toMatchObject({
    status: "blocked",
    blocked_by_reason_id: null,
    note: "The staging cluster is down",
  });
});

it("forgets the reason once the agent moves on, so a later finish leaves the item alone", async () => {
  const stub = newWorkspace();
  const { prerequisite, chart } = await blockedOnPrerequisite(stub);
  await stub.reportProgress(agent, { item_id: chart, status: "active" });
  expect((await item(stub, chart)).blocked_by_reason_id).toBeNull();
  await stub.reportProgress(agent, {
    item_id: chart,
    status: "blocked",
    note: "CI is down",
  });
  await stub.reportProgress(human, { item_id: prerequisite, status: "done" });
  expect(await item(stub, chart)).toMatchObject({
    status: "blocked",
    note: "CI is down",
  });
});

it("lets the person unblock an item, by the card, the text line or the steer tool", async () => {
  const stub = newWorkspace();
  const { prerequisite, chart } = await blockedOnPrerequisite(stub);

  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.unblockItem(agent, { item_id: chart })).toThrow(
      "Report scope cannot unblock an item",
    );
  });
  await stub.unblockItem(human, { item_id: chart });
  expect(await item(stub, chart)).toMatchObject({
    status: "active",
    blocked_by_reason_id: null,
    note: "Unblocked by Ada",
  });
  // The edge stays: the item now reads as Waiting, not Blocked.
  expect(await stub.listDependencies()).toEqual([
    { item_id: chart, blocked_by_id: prerequisite },
  ]);
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.unblockItem(human, { item_id: chart })).toThrow(
      "Item is not blocked",
    );
  });

  // An old block with no known reason, and no recent heartbeat.
  const { item_id: old } = await stub.addItem(agent, { title: "Old" });
  await stub.reportProgress(agent, { item_id: old, status: "blocked" });
  await staleHeartbeat(stub, old);
  const tool = await stub.runWorkspaceTool(steer, "unblock_item", {
    item_id: old,
  });
  expect(tool).toMatchObject({ item_id: old, status: "queued" });
  expect(await item(stub, old)).toMatchObject({
    status: "queued",
    note: "Unblocked by Interactive",
  });
  await runInDurableObject(stub, async (workspace) => {
    await expect(
      workspace.runWorkspaceTool(agent, "unblock_item", { item_id: old }),
    ).rejects.toThrow("Report scope cannot unblock an item");
  });
});
