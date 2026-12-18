import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it, onTestFinished, vi } from "vitest";
import type { Actor } from "@heedwork/core";
import { INBOX_PROJECT_ID, ItemSchema } from "@heedwork/core";
import type { Event, Item } from "@heedwork/core";
import { getWorkspaceStub } from "./workspace";

const human = { kind: "human" } satisfies Actor;
const reporter = {
  kind: "agent",
  scope: "report",
  name: "Builder",
} satisfies Actor;
const steer = {
  kind: "agent",
  scope: "steer",
  name: "Interactive",
} satisfies Actor;
const day = 24 * 60 * 60 * 1000;

function newWorkspace() {
  return getWorkspaceStub(env, crypto.randomUUID());
}

async function events(stub: ReturnType<typeof newWorkspace>, itemId: string) {
  return runInDurableObject(stub, (_, { storage: { sql } }) =>
    sql
      .exec<Omit<Event, "actor"> & { actor: string }>(
        "SELECT id, item_id, at, actor, kind, detail FROM events WHERE item_id = ? ORDER BY id",
        itemId,
      )
      .toArray(),
  );
}

const pushEndpoint = "https://fcm.googleapis.com/fcm/send/test-subscription";

async function subscribeForTest(stub: ReturnType<typeof newWorkspace>) {
  const keys = {
    p256dh:
      "BFLfBq-L-72mUAuH3nwpAGqQ9De5_ftgxlUkdf45jGf4nFaueFozpviheT9ZOXjpRQSKpem_-p5GIt0XjVw8rJE",
    auth: "dscFXAila4MdiAUf94O-hQ",
  };
  await stub.subscribePush({ endpoint: pushEndpoint, keys });
}

async function authorizedAgent(
  stub: ReturnType<typeof newWorkspace>,
  actor = reporter as Extract<Actor, { kind: "agent" }>,
) {
  const { token } = await stub.createToken(actor.name, actor.scope);
  return (await stub.verifyToken(token.slice(-43)))!;
}

it("creates items in Inbox, the actor default, the explicit project or the parent's project", async () => {
  const stub = newWorkspace();
  const { id: dev } = await stub.createProject({ name: "Dev" });
  const { id: billing } = await stub.createProject({ name: "Billing" });
  const agent = { ...reporter, default_project_id: dev };

  const {
    items: [inbox],
  } = await stub.addItem(human, { title: "Review" });
  expect(ItemSchema.parse(inbox)).toMatchObject({
    project_id: INBOX_PROJECT_ID,
    depth: 1,
    created_by: "human",
    agent_name: null,
    priority: 5,
    status: "queued",
  });
  expect(inbox.id).toMatch(/^[a-f0-9]{16}$/);

  const {
    items: [goal],
  } = await stub.addItem(agent, { title: "Release" });
  expect(goal).toMatchObject({
    project_id: dev,
    created_by: "agent",
    agent_name: reporter.name,
  });
  const {
    items: [other],
  } = await stub.addItem(agent, {
    title: "Invoices",
    project: billing,
    agent_name: null,
  });
  expect(other).toMatchObject({ project_id: billing, agent_name: null });

  const {
    items: [child],
  } = await stub.addItem(agent, {
    title: "Test invoices",
    parent_id: other.id,
    project: dev,
    agent_name: "Reviewer",
  });
  expect(child).toMatchObject({
    depth: 2,
    project_id: billing,
    parent_id: other.id,
    agent_name: "Reviewer",
  });
  const {
    items: [leaf],
  } = await stub.addItem(agent, { title: "Sample", parent_id: child.id });
  expect(leaf).toMatchObject({
    depth: 3,
    project_id: billing,
    parent_id: child.id,
  });
  expect(await events(stub, goal.id)).toEqual([
    expect.objectContaining({ kind: "created", actor: reporter.name }),
  ]);

  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.addItem(agent, { title: "Too deep", parent_id: leaf.id }),
    ).toThrow(/depth 3.*attach to the parent/i);
    expect(() =>
      workspace.addItem(agent, {
        title: "Missing project",
        project: "missing",
      }),
    ).toThrow("Project not found");
    expect(() =>
      workspace.addItem(agent, {
        title: "Missing parent",
        parent_id: "missing",
      }),
    ).toThrow("Item not found");
  });
});

it("upserts by external key atomically, preserving omitted fields and creation identity", async () => {
  const stub = newWorkspace();
  const { id: project } = await stub.createProject({ name: "Dev" });
  const input = {
    title: "Implement queue",
    project,
    external_key: "heed#queue",
    tags: ["release"],
    agent_name: "Reviewer",
  };
  const created = await Promise.all([
    stub.addItem(reporter, input),
    stub.addItem(reporter, input),
  ]);
  const id = created[0].item_id;
  expect(created.map((result) => result.item_id)).toEqual([id, id]);
  expect(created.map((result) => result.items.length).sort()).toEqual([0, 1]);

  const {
    items: [updated],
    guidance_updated_at,
  } = await stub.addItem(reporter, {
    title: "Ship queue",
    external_key: input.external_key,
    status: "done",
    note: "Merged",
  });
  expect(guidance_updated_at).toBeNull();
  expect(updated).toMatchObject({
    id,
    title: "Ship queue",
    project_id: project,
    tags: '["release"]',
    created_by: "agent",
    agent_name: "Reviewer",
    status: "done",
    completed_at: expect.any(String),
    note: "Merged",
  });
  expect((await events(stub, id)).map(({ kind }) => kind)).toEqual([
    "created",
    "status",
    "note",
  ]);
  const retry = { title: updated.title, external_key: input.external_key };
  const reassigned = await stub.addItem(reporter, {
    ...retry,
    agent_name: "CI",
  });
  expect(reassigned.items).toEqual([
    expect.objectContaining({ id, agent_name: "CI" }),
  ]);
  const cleared = await stub.addItem(reporter, { ...retry, agent_name: null });
  expect(cleared.items).toEqual([
    expect.objectContaining({ id, agent_name: null }),
  ]);
  expect((await stub.addItem(reporter, retry)).items).toEqual([]);
  await runInDurableObject(stub, (workspace, { storage: { sql } }) => {
    expect(() =>
      workspace.addItem(reporter, { ...input, project: INBOX_PROJECT_ID }),
    ).toThrow("Report scope cannot change project");
    expect(sql.exec("SELECT id FROM items").toArray()).toEqual([{ id }]);
  });
});

it("validates actors, partial fields, dates, selectors and text limits", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(human, { title: "🙂".repeat(200) });
  const {
    items: [edited],
  } = await stub.updateItem(human, {
    item_id,
    tags: ["testing"],
    links: [{ url: "https://example.test" }],
    time_type: "deadline",
    time_at: "2026-02-28T12:00:00+02:00",
  });
  expect(edited).toMatchObject({
    title: "🙂".repeat(200),
    tags: '["testing"]',
    links: JSON.stringify([
      { url: "https://example.test", label: "example.test", kind: "link" },
    ]),
    time_type: "deadline",
    time_at: "2026-02-28T12:00:00+02:00",
  });
  expect(
    (
      await stub.updateItem(human, {
        item_id,
        time_at: null,
        remove_link: "https://example.test",
      })
    ).items[0],
  ).toMatchObject({ time_at: null, links: "[]", time_type: "deadline" });
  await stub.reportProgress(reporter, { item_id, note: "🙂".repeat(280) });

  await runInDurableObject(stub, async (workspace) => {
    expect(() => workspace.addItem(human, { title: "x".repeat(201) })).toThrow(
      "at most 200 characters",
    );
    expect(() =>
      workspace.updateItem(human, { item_id, title: "x".repeat(201) }),
    ).toThrow("at most 200 characters");
    expect(() =>
      workspace.addItem(human, { title: "Task", note: "x".repeat(281) }),
    ).toThrow("at most 280 characters");
    expect(() =>
      workspace.reportProgress(reporter, { item_id, note: "x".repeat(281) }),
    ).toThrow("at most 280 characters");
    await expect(
      workspace.flagHandoff(reporter, { item_id, note: "x".repeat(281) }),
    ).rejects.toThrow("at most 280 characters");
    expect(() => workspace.reportProgress(reporter, {})).toThrow("exactly one");
    expect(() =>
      workspace.reportProgress(reporter, { item_id, external_key: "key" }),
    ).toThrow("exactly one");
    expect(() =>
      workspace.updateItem(human, { item_id, priority: 11 }),
    ).toThrow();
    expect(() =>
      workspace.updateItem(human, { item_id, scheduled_on: "2026-02-30" }),
    ).toThrow();
    expect(() =>
      workspace.updateItem(human, { item_id, time_at: "2026-02-28" }),
    ).toThrow();
    expect(() =>
      workspace.addItem({ ...reporter, scope: "admin" } as unknown as Actor, {
        title: "Task",
      }),
    ).toThrow();
  });
});

it("rejects report-only restrictions and ignores locked fields while applying the rest", async () => {
  const stub = newWorkspace();
  const guidance = await stub.setGuidance(steer, "Keep billing first");
  const {
    item_id,
    guidance_updated_at,
    items: [created],
  } = await stub.addItem(steer, {
    title: "Invoice",
    priority: 8,
    scheduled_on: "2026-11-20",
  });
  expect(guidance_updated_at).toBe(guidance.guidance_updated_at);
  expect(created).toMatchObject({
    created_by: "agent",
    agent_name: steer.name,
  });
  expect(JSON.parse(created.locked_fields)).toEqual([
    "priority",
    "scheduled_on",
  ]);

  const locked = await stub.updateItem(human, {
    item_id,
    sort_key: 0,
    hidden: true,
    layout_pos: { radar: { angle: 0.3, radius: 0.6 } },
  });
  expect(locked.items[0]).toMatchObject({
    sort_key: 0,
    hidden: 1,
    layout_pos: '{"radar":{"angle":0.3,"radius":0.6}}',
  });
  expect(JSON.parse(locked.items[0].locked_fields)).toEqual([
    "priority",
    "scheduled_on",
    "sort_key",
    "layout_pos",
  ]);

  const result = await stub.updateItem(reporter, {
    item_id,
    title: "Check invoice",
    priority: 2,
    scheduled_on: null,
  });
  expect(result.items[0]).toMatchObject({
    title: "Check invoice",
    priority: 8,
    scheduled_on: "2026-11-20",
  });
  expect(result.ignored_fields).toEqual(["priority", "scheduled_on"]);
  const upsert = await stub.addItem(human, {
    title: "Other invoice",
    priority: 5,
    external_key: "locked",
  });
  expect(
    await stub.addItem(reporter, {
      external_key: "locked",
      title: "Review other invoice",
      priority: 1,
    }),
  ).toMatchObject({
    item_id: upsert.item_id,
    ignored_fields: ["priority"],
    items: [
      expect.objectContaining({
        title: "Review other invoice",
        priority: 5,
        agent_name: null,
      }),
    ],
  });

  await runInDurableObject(stub, (workspace) => {
    for (const [field, value] of Object.entries({
      project: INBOX_PROJECT_ID,
      hidden: false,
      sort_key: null,
      layout_pos: {},
      unlock: "priority",
    })) {
      expect(() =>
        workspace.updateItem(reporter, {
          item_id,
          [field]: value,
          title: "Rejected",
        }),
      ).toThrow(
        field === "unlock"
          ? "Report scope cannot unlock fields"
          : `Report scope cannot change ${field}`,
      );
    }
    expect(() => workspace.setGuidance(reporter, "Override")).toThrow(
      "Report scope cannot change guidance",
    );
  });
  expect(
    await stub.updateItem(reporter, { item_id, priority: 4 }),
  ).toMatchObject({
    items: [],
    ignored_fields: ["priority"],
  });
  await stub.updateItem(steer, { item_id, unlock: "priority" });
  const unlocked = await stub.updateItem(reporter, { item_id, priority: 4 });
  expect(unlocked.items[0]).toMatchObject({
    title: "Check invoice",
    priority: 4,
  });
  expect(unlocked.ignored_fields).toEqual([]);
});

it("applies acceptance locks on creates, edits and external-key retries", async () => {
  const stub = newWorkspace();
  const input = {
    title: "Release",
    external_key: "release",
    acceptance: ["  Verify CI  "],
  };
  const { item_id, items } = await stub.addItem(reporter, input);
  expect(items[0]).toMatchObject({
    acceptance: '["Verify CI"]',
    locked_fields: "[]",
  });
  expect((await stub.getCanvas()).items).toMatchObject([
    { id: item_id, acceptance: ["Verify CI"] },
  ]);
  await stub.updateItem(steer, { item_id, acceptance: ["Verify the release"] });
  expect(
    await stub.updateItem(reporter, { item_id, acceptance: [] }),
  ).toMatchObject({ items: [], ignored_fields: ["acceptance"] });
  expect(await stub.addItem(reporter, input)).toMatchObject({
    item_id,
    items: [],
    ignored_fields: ["acceptance"],
  });
  await stub.updateItem(human, { item_id, unlock: "acceptance" });
  expect(
    await stub.updateItem(reporter, { item_id, acceptance: [] }),
  ).toMatchObject({
    items: [{ acceptance: "[]", locked_fields: "[]" }],
    ignored_fields: [],
  });
  expect((await stub.getCanvas()).items[0]).not.toHaveProperty("acceptance");

  const {
    items: [created],
  } = await stub.addItem(human, {
    title: "Review",
    acceptance: ["Confirm rollout"],
  });
  expect(created.locked_fields).toBe('["acceptance"]');
});

it("moves subtrees atomically and detects depth overflow, cycles and unauthorized project moves", async () => {
  const stub = newWorkspace();
  const { id: dev } = await stub.createProject({ name: "Dev" });
  const { item_id: goal } = await stub.addItem(human, { title: "Goal" });
  const { item_id: task } = await stub.addItem(reporter, {
    title: "Task",
    parent_id: goal,
  });
  const { item_id: leaf } = await stub.addItem(reporter, {
    title: "Leaf",
    parent_id: task,
  });
  const { item_id: target } = await stub.addItem(human, {
    title: "Target",
    project: dev,
  });

  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.updateItem(human, { item_id: goal, parent_id: target }),
    ).toThrow(/depth 3.*attach to the parent/i);
    expect(() =>
      workspace.updateItem(human, { item_id: goal, parent_id: leaf }),
    ).toThrow("cycle");
    expect(() =>
      workspace.updateItem(human, { item_id: goal, parent_id: goal }),
    ).toThrow("cycle");
    expect(() =>
      workspace.updateItem(reporter, { item_id: task, parent_id: target }),
    ).toThrow("Report scope cannot change project");
    expect(
      workspace.updateItem(human, {
        item_id: goal,
        parent_id: null,
        project: INBOX_PROJECT_ID,
      }).items,
    ).toEqual([]);
  });

  expect(
    (
      await stub.updateItem(steer, {
        item_id: task,
        parent_id: target,
        scheduled_on: "2026-11-20",
      })
    ).items,
  ).toMatchObject([
    { id: task, parent_id: target, project_id: dev, depth: 2 },
    { id: leaf, parent_id: task, project_id: dev, depth: 3 },
  ]);
  const taskMoves = (await events(stub, task)).filter(
    ({ kind }) => kind === "moved",
  );
  expect(taskMoves).toHaveLength(1);
  expect(JSON.parse(taskMoves[0].detail!)).toEqual({
    scheduled_on: { old: null, new: "2026-11-20" },
    project_id: { old: INBOX_PROJECT_ID, new: dev },
    parent_id: { old: goal, new: target },
  });
  expect((await events(stub, leaf)).map(({ kind }) => kind)).toEqual([
    "created",
    "moved",
  ]);
  expect(
    (await stub.updateItem(reporter, { item_id: task, parent_id: null })).items,
  ).toMatchObject([
    { id: task, project_id: dev, depth: 1, parent_id: null },
    { id: leaf, project_id: dev, depth: 2, parent_id: task },
  ]);
  expect(
    (await stub.updateItem(steer, { item_id: task, project: INBOX_PROJECT_ID }))
      .items,
  ).toMatchObject([
    { id: task, project_id: INBOX_PROJECT_ID, depth: 1 },
    { id: leaf, project_id: INBOX_PROJECT_ID, depth: 2 },
  ]);
});

it("reports progress, schedules active work in the workspace timezone and leaves parents and done items alone", async () => {
  const stub = newWorkspace();
  const now = new Date();
  const offset = now.getUTCHours() < 10 ? -10 : 14;
  await stub.setTimezone(
    offset < 0 ? "Pacific/Honolulu" : "Pacific/Kiritimati",
  );
  const localToday = new Date(now.getTime() + (offset * day) / 24)
    .toISOString()
    .slice(0, 10);
  const { item_id: goal } = await stub.addItem(human, { title: "Goal" });
  const { item_id } = await stub.addItem(human, {
    title: "Task",
    parent_id: goal,
    external_key: "release",
    agent_name: "Reviewer",
  });
  const {
    items: [active],
    ignored_fields,
  } = await stub.reportProgress(reporter, {
    external_key: "release",
    status: "active",
    note: "Building",
    evidence: "Build started",
  });
  expect(ignored_fields).toEqual(["evidence"]);
  expect(active).toMatchObject({
    status: "active",
    agent_name: "Reviewer",
    scheduled_on: localToday,
    last_heartbeat_at: expect.any(String),
  });
  const done = (
    await stub.reportProgress(reporter, {
      item_id,
      status: "done",
      agent_name: "CI",
      evidence: "Tests: 42 passed\n",
    })
  ).items[0];
  expect(done).toMatchObject({
    status: "done",
    completed_at: expect.any(String),
    agent_name: "CI",
    note: "Building",
  });
  expect(
    (
      await stub.reportProgress(reporter, {
        item_id,
        note: "Released",
        links: [{ url: "https://example.test/pr" }],
        evidence: "No status supplied",
      })
    ).items[0],
  ).toMatchObject({
    status: "done",
    completed_at: done.completed_at,
    agent_name: "CI",
    note: "Released",
    links: JSON.stringify([
      { url: "https://example.test/pr", label: "example.test", kind: "link" },
    ]),
  });
  const cleared = await stub.reportProgress(reporter, {
    item_id,
    status: "done",
    agent_name: null,
  });
  expect(cleared.items).toEqual([
    expect.objectContaining({ id: item_id, agent_name: null }),
  ]);
  expect(
    await stub.reportProgress(reporter, {
      item_id,
      status: "done",
      evidence: "Retry evidence",
    }),
  ).toMatchObject({ items: [], ignored_fields: ["evidence"] });
  const itemEvents = await events(stub, item_id);
  expect(
    itemEvents
      .filter(({ kind }) => kind === "status")
      .map(({ detail }) => JSON.parse(detail!)),
  ).toEqual([
    { old: "queued", new: "active" },
    { old: "active", new: "done", evidence: "Tests: 42 passed\n" },
  ]);
  expect(itemEvents.map(({ kind }) => kind)).toEqual([
    "created",
    "status",
    "note",
    "moved",
    "status",
    "note",
  ]);
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    expect(
      sql.exec<Item>("SELECT * FROM items WHERE id = ?", goal).one(),
    ).toMatchObject({ status: "queued", completed_at: null });
  });
  const fixed = await stub.addItem(human, {
    title: "Future work",
    scheduled_on: "2030-01-01",
  });
  expect(
    (
      await stub.reportProgress(reporter, {
        item_id: fixed.item_id,
        status: "active",
      })
    ).items[0].scheduled_on,
  ).toBe("2030-01-01");
  const backlog = await stub.addItem(human, {
    title: "Backlog",
    scheduled_on: null,
  });
  expect(
    await stub.reportProgress(reporter, {
      item_id: backlog.item_id,
      status: "active",
    }),
  ).toMatchObject({
    ignored_fields: ["scheduled_on"],
    items: [expect.objectContaining({ scheduled_on: null, agent_name: null })],
  });
});

it("throttles equivalent heartbeat reports without any SQLite writes", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(reporter, {
    title: "Deploy",
    status: "active",
    note: "Running",
  });
  const old = new Date(Date.now() - 6 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  await runInDurableObject(stub, (workspace, { storage: { sql } }) => {
    sql.exec(
      "UPDATE items SET last_heartbeat_at = ? WHERE id = ?",
      old,
      item_id,
    );
    const countWrites = () =>
      sql.exec<{ count: number }>("SELECT total_changes() AS count").one()
        .count;
    const before = countWrites();
    const updatedAt = sql
      .exec<Item>("SELECT updated_at FROM items WHERE id = ?", item_id)
      .one().updated_at;
    const input = { item_id, status: "active", note: "Running" } as const;
    const {
      items: [heartbeat],
    } = workspace.reportProgress(reporter, input);
    expect(heartbeat.last_heartbeat_at).not.toBe(old);
    expect(heartbeat.updated_at).toBe(updatedAt);
    expect(countWrites()).toBe(before + 1);
    expect(
      workspace.reportProgress({ ...reporter, name: "Reviewer" }, input).items,
    ).toEqual([]);
    expect(countWrites()).toBe(before + 1);
    expect(
      workspace.reportProgress(reporter, { item_id, note: "Finished build" })
        .items[0].note,
    ).toBe("Finished build");
  });
  expect((await events(stub, item_id)).map(({ kind }) => kind)).toEqual([
    "created",
    "note",
  ]);
});

it("records handoff requests and notification intent and restricts clearing to human and steer", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(human, { title: "Rollout" });
  const set = await stub.flagHandoff(reporter, {
    item_id,
    note: "Approve rollout",
    notify: true,
  });
  expect(set.items[0]).toMatchObject({
    handoff: 1,
    handoff_note: "Approve rollout",
    status: "queued",
  });
  expect(
    (await stub.flagHandoff(reporter, { item_id, note: "Approve rollout" }))
      .items,
  ).toEqual([]);
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.clearHandoff(reporter, { item_id })).toThrow(
      "Report scope cannot clear a handoff",
    );
  });
  expect((await stub.clearHandoff(steer, { item_id })).items[0]).toMatchObject({
    handoff: 0,
    handoff_note: null,
  });
  expect((await stub.clearHandoff(human, { item_id })).items).toEqual([]);
  const handoffs = (await events(stub, item_id)).filter(
    ({ kind }) => kind === "handoff",
  );
  expect(
    handoffs.map(({ actor, detail }) => ({ actor, ...JSON.parse(detail!) })),
  ).toEqual([
    {
      actor: reporter.name,
      handoff: true,
      note: "Approve rollout",
      notify: true,
    },
    { actor: steer.name, handoff: false, note: null, notify: false },
  ]);
});

it("sends Web Push only when an agent requests notification and records provider acceptance", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(human, { title: "Rollout" });
  await subscribeForTest(stub);
  const agent = await authorizedAgent(stub);
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(null, { status: 201 }));
  onTestFinished(() => fetchMock.mockRestore());

  await stub.flagHandoff(agent, { item_id, note: "Review rollout" });
  const note = "Approve rollout";
  await stub.flagHandoff(agent, { item_id, note, notify: false });
  await stub.flagHandoff(human, { item_id, note, notify: true });
  expect(fetchMock).not.toHaveBeenCalled();

  const result = await stub.flagHandoff(agent, {
    item_id,
    note,
    notify: true,
  });
  expect(result).toMatchObject({ items: [], notification: "queued" });
  await vi.waitFor(async () => {
    expect((await events(stub, item_id)).map(({ kind }) => kind)).toContain(
      "notified",
    );
  });
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
    pushEndpoint,
    expect.objectContaining({
      method: "post",
      headers: expect.objectContaining({
        "content-encoding": "aes128gcm",
        authorization: expect.stringMatching(/^vapid t=/),
      }),
      body: expect.any(Uint8Array),
      redirect: "manual",
    }),
  );
  const log = await events(stub, item_id);
  expect(log.filter(({ kind }) => kind === "notified")).toEqual([
    expect.objectContaining({
      actor: reporter.name,
      detail: JSON.stringify({
        title: "Rollout",
        body: note,
        url: `/?item=${item_id}`,
      }),
    }),
  ]);
});

it("returns the flagged handoff before a push provider responds and records no notified event on failure", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(human, { title: "Rollout" });
  await subscribeForTest(stub);
  const agent = await authorizedAgent(stub);
  await runInDurableObject(stub, async (workspace, ctx) => {
    let resolve!: (response: Response) => void;
    const promise = new Promise<Response>((done) => {
      resolve = done;
    });
    let start!: () => void;
    const started = new Promise<void>((done) => {
      start = done;
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      start();
      return promise;
    });
    const waitUntil = vi.spyOn(ctx, "waitUntil");
    try {
      const result = await workspace.flagHandoff(agent, {
        item_id,
        note: "Approve rollout",
        notify: true,
      });
      expect(result).toMatchObject({
        notification: "queued",
        items: [expect.objectContaining({ handoff: 1 })],
      });
      await started;
      resolve(new Response(null, { status: 503 }));
      await waitUntil.mock.lastCall?.[0];
    } finally {
      resolve(new Response(null, { status: 503 }));
      waitUntil.mockRestore();
      fetchMock.mockRestore();
    }
  });
  const log = await events(stub, item_id);
  expect(log.map(({ kind }) => kind)).toEqual(["created", "handoff"]);
  expect(JSON.parse(log[1].detail!)).toMatchObject({
    handoff: true,
    notify: true,
  });
});

it.each(["clear handoff", "remove subscription"] as const)(
  "skips a push if a concurrent mutation can %s during preparation",
  async (change) => {
    const stub = newWorkspace();
    const { item_id } = await stub.addItem(human, { title: "Rollout" });
    await subscribeForTest(stub);
    const agent = await authorizedAgent(stub);
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(null, { status: 201 }));
    onTestFinished(() => fetchMock.mockRestore());
    await runInDurableObject(stub, async (workspace, ctx) => {
      const { sql } = ctx.storage;
      const waitUntil = vi.spyOn(ctx, "waitUntil");
      const sign = crypto.subtle.sign.bind(crypto.subtle);
      const signMock = vi
        .spyOn(crypto.subtle, "sign")
        .mockImplementationOnce(async (...args) => {
          if (change === "clear handoff") {
            workspace.clearHandoff(steer, { item_id });
          } else {
            sql.exec(
              "DELETE FROM push_subscriptions WHERE endpoint = ?",
              pushEndpoint,
            );
          }
          return sign(...args);
        });
      try {
        await workspace.flagHandoff(agent, {
          item_id,
          note: "Approve rollout",
          notify: true,
        });
        await waitUntil.mock.lastCall?.[0];
        expect(signMock).toHaveBeenCalled();
      } finally {
        signMock.mockRestore();
        waitUntil.mockRestore();
      }
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await events(stub, item_id)).map(({ kind }) => kind)).not.toContain(
      "notified",
    );
  },
);

it("handles item deletion after the push request starts", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(human, { title: "Rollout" });
  await subscribeForTest(stub);
  const agent = await authorizedAgent(stub);
  await runInDurableObject(stub, async (workspace, ctx) => {
    const { sql } = ctx.storage;
    const waitUntil = vi.spyOn(ctx, "waitUntil");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => {
        expect(
          sql
            .exec(
              "SELECT kind FROM events WHERE item_id = ? ORDER BY id",
              item_id,
            )
            .toArray(),
        ).toEqual([{ kind: "created" }, { kind: "handoff" }]);
        workspace.deleteItem(human, { item_id });
        return new Response(null, { status: 201 });
      });
    try {
      await workspace.flagHandoff(agent, {
        item_id,
        note: "Approve rollout",
        notify: true,
      });
      await waitUntil.mock.lastCall?.[0];
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      fetchMock.mockRestore();
      waitUntil.mockRestore();
    }
  });
  expect(await events(stub, item_id)).toEqual([]);
});

it.each(["done", "cancelled"] as const)(
  "requires reopening %s items before progress reports or upserts can set an open status",
  async (terminalStatus) => {
    const stub = newWorkspace();
    const input = { title: "Release", external_key: "release" };
    const { item_id } = await stub.addItem(reporter, {
      ...input,
      scheduled_on: "2000-01-01",
    });
    const {
      items: [closed],
    } = await stub.reportProgress(reporter, {
      item_id,
      status: terminalStatus,
    });
    const history = await events(stub, item_id);

    await runInDurableObject(stub, (workspace, { storage: { sql } }) => {
      for (const status of ["active", "blocked"] as const) {
        expect(() =>
          workspace.reportProgress(reporter, {
            item_id,
            status,
            note: "Retry",
          }),
        ).toThrow("Use reopenItem with a reason");
      }
      for (const status of ["queued", "active", "blocked"] as const) {
        expect(() =>
          workspace.addItem(reporter, { ...input, status, title: "Retry" }),
        ).toThrow("Use reopenItem with a reason");
      }
      expect(
        sql.exec<Item>("SELECT * FROM items WHERE id = ?", item_id).one(),
      ).toEqual(closed);
    });

    expect(
      (await stub.reportProgress(reporter, { item_id, status: terminalStatus }))
        .items,
    ).toEqual([]);
    expect(
      (await stub.addItem(reporter, { ...input, status: terminalStatus }))
        .items,
    ).toEqual([]);
    expect(await events(stub, item_id)).toEqual(history);
  },
);

it("reopens old history, records the reason and increments the count across cancellations", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(reporter, {
    title: "Regression",
    external_key: "old",
    status: "done",
  });
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(
      "UPDATE items SET completed_at = '2000-01-01 00:00:00' WHERE id = ?",
      item_id,
    );
  });
  const reopened = (
    await stub.reopenItem(reporter, {
      external_key: "old",
      reason: "Regression found",
    })
  ).items[0];
  expect(reopened).toMatchObject({
    id: item_id,
    status: "queued",
    completed_at: null,
    reopen_count: 1,
    reopen_reason: "Regression found",
    scheduled_on: new Date().toISOString().slice(0, 10),
  });
  const cancelled = (
    await stub.reportProgress(reporter, { item_id, status: "cancelled" })
  ).items[0];
  expect(cancelled).toMatchObject({ status: "cancelled", completed_at: null });
  expect(
    (await stub.reopenItem(human, { item_id, reason: "Resume" })).items[0]
      .reopen_count,
  ).toBe(2);
  const log = await events(stub, item_id);
  expect(log.map(({ kind }) => kind)).toEqual([
    "created",
    "status",
    "reopened",
    "moved",
    "status",
    "status",
    "reopened",
  ]);
  expect(JSON.parse(log[2].detail!)).toEqual({ reason: "Regression found" });
});

it("undoes a person's own recent finish without counting a reopen", async () => {
  const stub = newWorkspace();
  const alice = {
    kind: "human",
    user: { id: "alice", email: "alice@example.test", name: "Alice" },
  } satisfies Actor;
  const { item_id } = await stub.addItem(alice, {
    title: "Ship release",
    scheduled_on: "2030-01-02",
  });
  await stub.reportProgress(alice, { item_id, status: "active" });
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(
      "UPDATE items SET reopen_count = 2, reopen_reason = 'Flaky' WHERE id = ?",
      item_id,
    );
  });
  const done = (await stub.reportProgress(alice, { item_id, status: "done" }))
    .items[0];
  expect(done.completed_at).not.toBeNull();
  expect(done.completed_band).not.toBeNull();

  const undone = (await stub.undoFinish(alice, { item_id })).items[0];
  expect(undone).toMatchObject({
    status: "active",
    completed_at: null,
    completed_band: null,
    reopen_count: 2,
    reopen_reason: "Flaky",
    scheduled_on: "2030-01-02",
  });
  const log = await events(stub, item_id);
  expect(log.map(({ kind }) => kind).slice(-3)).toEqual([
    "status",
    "status",
    "status",
  ]);
  expect(JSON.parse(log.at(-1)!.detail!)).toMatchObject({
    old: "done",
    new: "active",
  });

  // The latest status change is now the undo, not a finish.
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.undoFinish(alice, { item_id: item_id })).toThrow(
      "This can no longer be undone. Reopen it from history instead.",
    );
  });

  await stub.reportProgress(alice, { item_id, status: "cancelled" });
  expect((await stub.undoFinish(alice, { item_id })).items[0]).toMatchObject({
    status: "active",
    completed_at: null,
    reopen_count: 2,
  });
});

it("refuses to undo a finish by someone else, too late or that was not a finish", async () => {
  const stub = newWorkspace();
  const alice = {
    kind: "human",
    user: { id: "alice", email: "alice@example.test", name: "Alice" },
  } satisfies Actor;
  const bob = {
    kind: "human",
    user: { id: "bob", email: "bob@example.test", name: "Bob" },
  } satisfies Actor;
  const refused =
    "This can no longer be undone. Reopen it from history instead.";

  const { item_id: shared } = await stub.addItem(alice, { title: "Shared" });
  await stub.reportProgress(alice, { item_id: shared, status: "done" });
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.undoFinish(bob, { item_id: shared })).toThrow(
      refused,
    );
  });
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.undoFinish(human, { item_id: shared })).toThrow(
      refused,
    );
  });

  const { item_id: agentDone } = await stub.addItem(alice, {
    title: "Agent finish",
  });
  await stub.reportProgress(reporter, { item_id: agentDone, status: "done" });
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.undoFinish(alice, { item_id: agentDone })).toThrow(
      refused,
    );
  });
  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.undoFinish(reporter, { item_id: agentDone }),
    ).toThrow(refused);
  });

  const { item_id: old } = await stub.addItem(alice, { title: "Old finish" });
  await stub.reportProgress(alice, { item_id: old, status: "done" });
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    sql.exec(
      "UPDATE events SET at = ? WHERE item_id = ? AND kind = 'status'",
      new Date(Date.now() - 11 * 60 * 1000).toISOString(),
      old,
    );
  });
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.undoFinish(alice, { item_id: old })).toThrow(
      refused,
    );
  });

  const { item_id: open } = await stub.addItem(alice, { title: "Started" });
  await stub.reportProgress(alice, { item_id: open, status: "active" });
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.undoFinish(alice, { item_id: open })).toThrow(
      refused,
    );
  });

  const { item_id: reopened } = await stub.addItem(alice, {
    title: "Reopened",
  });
  await stub.reportProgress(alice, { item_id: reopened, status: "done" });
  await stub.reopenItem(alice, { item_id: reopened, reason: "Not yet" });
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.undoFinish(alice, { item_id: reopened })).toThrow(
      refused,
    );
  });

  const statuses = await runInDurableObject(stub, (_, { storage: { sql } }) =>
    [shared, agentDone, old].map(
      (id) =>
        sql
          .exec<{ status: string }>("SELECT status FROM items WHERE id = ?", id)
          .one().status,
    ),
  );
  expect(statuses).toEqual(["done", "done", "done"]);
});

it("refuses report scope a hard delete and returns all removed items after cascading", async () => {
  const stub = newWorkspace();
  const { item_id: parent } = await stub.addItem(human, { title: "Goal" });
  const { item_id: child } = await stub.addItem(human, {
    title: "Task",
    parent_id: parent,
  });
  const { item_id: other } = await stub.addItem(human, { title: "Other task" });
  await stub.setDependency(human, {
    item_id: other,
    blocked_by_id: child,
    action: "add",
  });
  await stub.setDependency(human, {
    item_id: parent,
    blocked_by_id: other,
    action: "add",
  });
  expect(await stub.listDependencies()).toHaveLength(2);
  await runInDurableObject(stub, (workspace) => {
    expect(() => workspace.deleteItem(reporter, { item_id: parent })).toThrow(
      "Report scope cannot delete an item",
    );
  });
  expect(
    (await stub.deleteItem(human, { item_id: parent })).items.map(
      ({ id }) => id,
    ),
  ).toEqual([parent, child]);
  await runInDurableObject(stub, (_, { storage: { sql } }) => {
    expect(sql.exec("SELECT id FROM items").toArray()).toEqual([{ id: other }]);
  });
  expect(await stub.listDependencies()).toEqual([]);
  expect(await events(stub, parent)).toEqual([]);
  expect(await events(stub, child)).toEqual([]);
  expect(await events(stub, other)).toHaveLength(1);
});

it("prunes old events on an ordinary write at most once a day across evictions", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(reporter, {
    title: "Deploy",
    status: "active",
  });
  const old = new Date(Date.now() - 91 * day)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
  const recent = new Date(Date.now() - 89 * day).toISOString();
  await runInDurableObject(stub, (workspace, { storage: { sql } }) => {
    sql.exec(
      "INSERT INTO events (item_id, at, actor, kind) VALUES (?, ?, 'human', 'note'), (?, ?, 'human', 'note')",
      item_id,
      old,
      item_id,
      recent,
    );
    workspace.updateItem(human, { item_id, title: "Updated today" });
    expect(
      sql.exec("SELECT at FROM events WHERE at = ?", old).toArray(),
    ).toHaveLength(1);
    sql.exec(
      "UPDATE settings SET value = ? WHERE key = 'events_pruned_at'",
      new Date(Date.now() - (25 * day) / 24).toISOString(),
    );
  });
  await evictDurableObject(stub);
  await stub.reportProgress(reporter, { item_id });
  expect((await events(stub, item_id)).some(({ at }) => at === old)).toBe(true);
  await stub.reportProgress(reporter, { item_id, note: "Done building" });
  const remaining = await events(stub, item_id);
  expect(remaining.some(({ at }) => at === old)).toBe(false);
  expect(remaining.some(({ at }) => at === recent)).toBe(true);
});

it("supports idempotent dependency changes and rejects direct and transitive cycles", async () => {
  const stub = newWorkspace();
  const { item_id: first } = await stub.addItem(reporter, { title: "First" });
  const { item_id: second } = await stub.addItem(reporter, { title: "Second" });
  const { item_id: third } = await stub.addItem(reporter, { title: "Third" });
  const edge = {
    item_id: first,
    blocked_by_id: second,
    action: "add",
  } as const;
  expect(await stub.setDependency(reporter, edge)).toMatchObject({
    items: [],
    dependency: edge,
  });
  expect((await stub.setDependency(steer, edge)).dependency).toBeNull();
  const secondEdge = {
    item_id: second,
    blocked_by_id: third,
  };
  await stub.setDependency(steer, { ...secondEdge, action: "add" });
  const storedEdges = [{ item_id: first, blocked_by_id: second }, secondEdge];
  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.setDependency(reporter, { ...edge, blocked_by_id: first }),
    ).toThrow("cannot depend on itself");
    expect(() =>
      workspace.setDependency(reporter, {
        ...edge,
        item_id: second,
        blocked_by_id: first,
      }),
    ).toThrow(
      `Dependency would create a cycle: ${second} -> ${first} -> ${second}`,
    );
    expect(() =>
      workspace.setDependency(reporter, {
        ...edge,
        item_id: third,
        blocked_by_id: first,
      }),
    ).toThrow(
      `Dependency would create a cycle: ${third} -> ${first} -> ${second} -> ${third}`,
    );
    const dependencies = workspace.listDependencies();
    expect(dependencies).toHaveLength(storedEdges.length);
    expect(dependencies).toEqual(expect.arrayContaining(storedEdges));
  });
  const remove = { ...edge, action: "remove" } as const;
  expect((await stub.setDependency(reporter, remove)).dependency).toEqual(
    remove,
  );
  expect((await stub.setDependency(reporter, remove)).dependency).toBeNull();
  expect(await stub.listDependencies()).toEqual([secondEdge]);
  expect(
    (
      await stub.setDependency(reporter, {
        ...edge,
        item_id: third,
        blocked_by_id: first,
      })
    ).dependency,
  ).not.toBeNull();
  expect((await events(stub, first)).map(({ kind }) => kind)).toEqual([
    "created",
  ]);
});

it("requires both dependency endpoints to exist for either action", async () => {
  const stub = newWorkspace();
  const { item_id: task } = await stub.addItem(reporter, { title: "Task" });
  const { item_id: blocker } = await stub.addItem(reporter, {
    title: "Blocker",
    status: "done",
  });
  const edge = { item_id: task, blocked_by_id: blocker };
  await stub.setDependency(reporter, { ...edge, action: "add" });

  await runInDurableObject(stub, (workspace) => {
    for (const action of ["add", "remove"] as const) {
      expect(() =>
        workspace.setDependency(reporter, {
          ...edge,
          item_id: "missing",
          action,
        }),
      ).toThrow("Item not found");
      expect(() =>
        workspace.setDependency(reporter, {
          item_id: blocker,
          blocked_by_id: "missing",
          action,
        }),
      ).toThrow("Item not found");
    }
    expect(workspace.listDependencies()).toEqual([edge]);
  });
});

it.each(["item_id", "blocked_by_id"] as const)(
  "allows removing a dependency after cancelling %s",
  async (cancelledEndpoint) => {
    const stub = newWorkspace();
    const { item_id: task } = await stub.addItem(reporter, { title: "Task" });
    const { item_id: blocker } = await stub.addItem(reporter, {
      title: "Blocker",
    });
    const edge = { item_id: task, blocked_by_id: blocker };
    await stub.setDependency(reporter, { ...edge, action: "add" });
    const cancelledId = edge[cancelledEndpoint];
    await stub.reportProgress(reporter, {
      item_id: cancelledId,
      status: "cancelled",
    });
    expect(await stub.listDependencies()).toEqual([edge]);

    const remove = { ...edge, action: "remove" } as const;
    expect((await stub.setDependency(reporter, remove)).dependency).toEqual(
      remove,
    );
    expect((await stub.setDependency(reporter, remove)).dependency).toBeNull();

    await runInDurableObject(stub, (workspace) => {
      expect(() =>
        workspace.setDependency(reporter, { ...edge, action: "add" }),
      ).toThrow(`dependency for cancelled item ${cancelledId}`);
      expect(workspace.listDependencies()).toEqual([]);
    });
  },
);

it("keeps the radar completion band for active work and inherited schedules", async () => {
  const stub = newWorkspace();
  const future = new Date(Date.now() + 14 * day).toISOString().slice(0, 10);
  const { item_id: parent } = await stub.addItem(human, {
    title: "A future goal",
    scheduled_on: future,
  });
  const { item_id: child } = await stub.addItem(human, {
    title: "Inherits the future date",
    parent_id: parent,
  });
  const completed = await stub.reportProgress(reporter, {
    item_id: child,
    status: "done",
  });
  expect(completed.items[0].completed_band).toBe("later");
  await stub.reportProgress(reporter, { item_id: parent, status: "active" });
  const activeCompletion = await stub.reportProgress(reporter, {
    item_id: parent,
    status: "done",
  });
  expect(activeCompletion.items[0].completed_band).toBe("today");
  await evictDurableObject(stub);
  const rescheduled = await stub.updateItem(human, {
    item_id: child,
    scheduled_on: null,
    priority: 1,
  });
  expect(rescheduled.items[0].completed_band).toBe("later");
  const reopened = await stub.reopenItem(human, {
    item_id: child,
    reason: "More work",
  });
  expect(reopened.items[0].completed_band).toBeNull();
});

it("removes 404 and 410 subscriptions while keeping the healthy device", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(human, { title: "Release" });
  await subscribeForTest(stub);
  const agent = await authorizedAgent(stub);
  await runInDurableObject(stub, async (workspace, ctx) => {
    const { sql } = ctx.storage;
    const { keys } = sql
      .exec<{ keys: string }>("SELECT keys FROM push_subscriptions")
      .one();
    for (const status of [404, 410]) {
      workspace.subscribePush({
        endpoint: `${pushEndpoint}-${status}`,
        keys: JSON.parse(keys),
      });
    }
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url) => {
        const status =
          url === pushEndpoint ? 201 : Number(String(url).slice(-3));
        return new Response(null, { status });
      });
    const waitUntil = vi.spyOn(ctx, "waitUntil");
    try {
      await workspace.flagHandoff(agent, {
        item_id,
        note: "Approve this",
        notify: true,
      });
      await waitUntil.mock.lastCall?.[0];
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(
        sql.exec("SELECT endpoint FROM push_subscriptions").toArray(),
      ).toEqual([{ endpoint: pushEndpoint }]);
    } finally {
      waitUntil.mockRestore();
      fetchMock.mockRestore();
    }
  });
  expect((await events(stub, item_id)).map(({ kind }) => kind)).toEqual([
    "created",
    "handoff",
    "notified",
  ]);
});

it("enforces the rolling quota per token across eviction and item deletion", async () => {
  const stub = newWorkspace();
  await subscribeForTest(stub);
  const agent = await authorizedAgent(stub);
  const sameLabel = await authorizedAgent(stub);
  const { item_id } = await stub.addItem(human, { title: "Release" });
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(null, { status: 201 }));
  onTestFinished(() => fetchMock.mockRestore());

  await runInDurableObject(stub, async (workspace, ctx) => {
    const waitUntil = vi.spyOn(ctx, "waitUntil");
    try {
      for (let attempt = 0; attempt < 6; attempt++) {
        expect(
          await workspace.flagHandoff(agent, {
            item_id,
            note: `Approvals ${attempt}`,
            notify: true,
          }),
        ).toMatchObject({ notification: "queued" });
        await waitUntil.mock.lastCall?.[0];
      }
      workspace.deleteItem(human, { item_id });
    } finally {
      waitUntil.mockRestore();
    }
  });
  await evictDurableObject(stub);

  const next = await stub.addItem(human, { title: "Follow-up" });
  const flag = { item_id: next.item_id, note: "Next approval", notify: true };
  expect(await stub.flagHandoff(agent, flag)).toMatchObject({
    notification: "rate_limited",
    items: [expect.objectContaining({ handoff: 1, handoff_note: flag.note })],
  });
  expect(fetchMock).toHaveBeenCalledTimes(6);
  await runInDurableObject(stub, async (workspace, ctx) => {
    const waitUntil = vi.spyOn(ctx, "waitUntil");
    try {
      expect(await workspace.flagHandoff(sameLabel, flag)).toMatchObject({
        notification: "queued",
      });
      await waitUntil.mock.lastCall?.[0];
      const { attempts } = ctx.storage.sql
        .exec<{ attempts: string }>(
          "SELECT attempts FROM push_rate_limits WHERE token_id = ?",
          agent.token_id!,
        )
        .one();
      const recent = JSON.parse(attempts) as number[];
      recent[0] = Date.now() - 60 * 60 * 1000;
      ctx.storage.sql.exec(
        "UPDATE push_rate_limits SET attempts = ? WHERE token_id = ?",
        JSON.stringify(recent),
        agent.token_id!,
      );
      expect(await workspace.flagHandoff(agent, flag)).toMatchObject({
        notification: "queued",
      });
      await waitUntil.mock.lastCall?.[0];
      expect(await workspace.flagHandoff(agent, flag)).toMatchObject({
        notification: "rate_limited",
      });
    } finally {
      waitUntil.mockRestore();
    }
  });
  expect(fetchMock).toHaveBeenCalledTimes(8);
});

it("answers a blocked item with one item write and one attributed event", async () => {
  const stub = newWorkspace();
  const user = { id: "user", email: "user@example.test", name: "Owner" };
  const { item_id } = await stub.addItem(reporter, {
    title: "Rollout",
    status: "blocked",
  });
  await stub.flagHandoff(reporter, {
    item_id,
    note: "When?",
    options: ["Today"],
  });

  await runInDurableObject(stub, (workspace, { storage: { sql } }) => {
    const countWrites = () =>
      sql.exec<{ count: number }>("SELECT total_changes() AS count").one()
        .count;
    const before = countWrites();
    const input = { item_id, text: "Today" };
    const result = workspace.answerHandoff({ kind: "human", user }, input);
    expect(result.items).toMatchObject([
      {
        status: "active",
        scheduled_on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        handoff: 0,
        handoff_note: "When?",
        handoff_options: '["Today"]',
        handoff_answer: "Today",
        handoff_answered_at: expect.any(String),
      },
    ]);
    expect(countWrites()).toBe(before + 2);
    expect(workspace.getItemEvents({ item_id })[0]).toMatchObject({
      kind: "answered",
      actor: user,
      detail: JSON.stringify({ text: "Today" }),
      at: result.items[0].handoff_answered_at,
    });
    expect(() => workspace.answerHandoff(human, input)).toThrow(
      "no open handoff",
    );
    workspace.clearHandoff(human, { item_id });
    expect(countWrites()).toBe(before + 2);
    expect(workspace.getItem({ item_id }).handoff_note).toBe("When?");
  });
});

it("updates several items at once with the single-item scope and lock rules", async () => {
  const stub = newWorkspace();
  const { id: dev } = await stub.createProject({ name: "Dev" });
  const locked = await stub.addItem(human, { title: "Locked", priority: 9 });
  const open = await stub.addItem(human, { title: "Open" });
  const child = await stub.addItem(human, {
    title: "Child",
    parent_id: open.item_id,
  });
  const ids = [locked.item_id, open.item_id];

  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.updateItems(reporter, {
        item_ids: ids,
        changes: { project: "Dev" },
      }),
    ).toThrow("Report scope cannot change project");
    expect(() =>
      workspace.updateItems(reporter, {
        item_ids: ids,
        changes: { hidden: true },
      }),
    ).toThrow("Report scope cannot change hidden");
  });

  const reported = await stub.updateItems(reporter, {
    item_ids: [...ids, "missing"],
    changes: { priority: 2, status: "active" },
  });
  expect(reported).toMatchObject({
    results: [
      { item_id: locked.item_id, ignored_fields: ["priority"] },
      { item_id: open.item_id },
    ],
    updated_count: 2,
    not_found: ["missing"],
  });
  expect(reported.results[1]).not.toHaveProperty("ignored_fields");
  expect(await stub.getItem({ item_id: locked.item_id })).toMatchObject({
    priority: 9,
    status: "active",
  });
  expect(await stub.getItem({ item_id: open.item_id })).toMatchObject({
    priority: 2,
    status: "active",
  });
  expect((await events(stub, open.item_id)).map(({ kind }) => kind)).toContain(
    "status",
  );

  const moved = await stub.updateItems(steer, {
    item_ids: ids,
    changes: { project: "Dev" },
  });
  expect(moved).toMatchObject({ updated_count: 2, not_found: [] });
  for (const item_id of [...ids, child.item_id])
    expect(await stub.getItem({ item_id })).toMatchObject({ project_id: dev });

  // A failing item is rolled back on its own and reported.
  const done = await stub.updateItems(steer, {
    item_ids: [locked.item_id],
    changes: { status: "done" },
  });
  expect(done.updated_count).toBe(1);
  const mixed = await stub.updateItems(steer, {
    item_ids: ids,
    changes: { priority: 4, status: "blocked" },
  });
  expect(mixed).toMatchObject({
    results: [
      { item_id: locked.item_id, error: expect.stringContaining("reopen") },
      { item_id: open.item_id },
    ],
    updated_count: 1,
  });
  expect(await stub.getItem({ item_id: locked.item_id })).toMatchObject({
    priority: 9,
    status: "done",
  });
  expect(await stub.getItem({ item_id: open.item_id })).toMatchObject({
    priority: 4,
    status: "blocked",
  });
});

it("validates update_items input: unique IDs, at most 50, and some change", async () => {
  const stub = newWorkspace();
  const ids = Array.from({ length: 51 }, (_, i) => `item-${i}`);
  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.updateItems(steer, { item_ids: ids, changes: { priority: 2 } }),
    ).toThrow("at most 50");
    expect(() =>
      workspace.updateItems(steer, {
        item_ids: ["a", "a"],
        changes: { priority: 2 },
      }),
    ).toThrow("unique");
    expect(() =>
      workspace.updateItems(steer, { item_ids: ["a"], changes: {} }),
    ).toThrow("at least one change");
  });
  expect(
    await stub.updateItems(steer, {
      item_ids: ids.slice(0, 50),
      changes: { priority: 2 },
    }),
  ).toMatchObject({
    results: [],
    updated_count: 0,
    not_found: ids.slice(0, 50),
  });
});

it.each(["done", "cancelled"] as const)(
  "omits a handoff answer that a bulk field edit plus %s clears",
  async (status) => {
    const stub = newWorkspace();
    const answered = async () => {
      const { item_id } = await stub.addItem(reporter, {
        title: "Rollout",
        status: "blocked",
      });
      await stub.flagHandoff(reporter, { item_id, note: "When?" });
      await stub.answerHandoff(human, { item_id, text: "Today" });
      return item_id;
    };
    const kept = await answered();
    const cleared = await answered();

    const open = await stub.updateItems(steer, {
      item_ids: [kept],
      changes: { priority: 3, status: "blocked" },
    });
    expect(open.results).toEqual([
      { item_id: kept, handoff_answer: "Today", handoff_note: "When?" },
    ]);

    const closed = await stub.updateItems(steer, {
      item_ids: [cleared],
      changes: { priority: 4, status },
    });
    expect(closed.results).toEqual([{ item_id: cleared }]);
    expect(await stub.getItem({ item_id: cleared })).toMatchObject({
      priority: 4,
      status,
      handoff_answer: null,
    });
  },
);

it("records Keep today without touching the schedule, steer-only for agents, and clears it on a new schedule or a finish", async () => {
  const stub = newWorkspace();
  const { item_id } = await stub.addItem(human, {
    title: "Old work",
    scheduled_on: "2024-03-27",
  });
  const before = await stub.getItem({ item_id });
  expect(before.kept_on).toBeNull();

  await stub.updateItem(human, { item_id, kept_on: "2024-04-03" });
  const kept = await stub.getItem({ item_id });
  expect(kept).toMatchObject({
    kept_on: "2024-04-03",
    scheduled_on: "2024-03-27",
    locked_fields: before.locked_fields,
  });

  // A report token can't set it; a steer token can.
  await runInDurableObject(stub, (workspace) => {
    expect(() =>
      workspace.updateItem(reporter, { item_id, kept_on: null }),
    ).toThrow("Report scope cannot change kept_on");
  });
  await stub.updateItem(steer, { item_id, kept_on: "2024-04-02" });
  expect((await stub.getItem({ item_id })).kept_on).toBe("2024-04-02");

  // Export carries it.
  const exported = await new Response(await stub.exportWorkspace()).json<{
    items: Item[];
  }>();
  expect(exported.items).toEqual([
    expect.objectContaining({ id: item_id, kept_on: "2024-04-02" }),
  ]);

  // An edit that leaves the schedule keeps it; This week (a new schedule) clears it.
  await stub.updateItem(human, { item_id, priority: 3 });
  expect((await stub.getItem({ item_id })).kept_on).toBe("2024-04-02");
  await stub.updateItem(human, { item_id, scheduled_on: "2024-04-05" });
  expect((await stub.getItem({ item_id })).kept_on).toBeNull();

  // Drop (Won't do) clears it too.
  await stub.updateItem(human, { item_id, kept_on: "2024-04-03" });
  await stub.reportProgress(human, { item_id, status: "cancelled" });
  expect(await stub.getItem({ item_id })).toMatchObject({
    status: "cancelled",
    kept_on: null,
  });
});
