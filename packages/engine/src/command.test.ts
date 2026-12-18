import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import {
  VOICE_BYTES_LIMIT,
  VOICE_SAMPLE_RATE,
  workspaceCalendar,
} from "@heedwork/core";
import type { CommandResult } from "@heedwork/core";
import type { SocketMessage } from "@heedwork/core";
import {
  MAX_COMMAND_TOOL_CALLS,
  MAX_COMMAND_TURNS,
  runCommand,
} from "./command-api";
import type { CommandTurn } from "./command-provider";
import { fetchOpen } from "./worker-test-helpers";
import { issueSession } from "./auth";
import { getWorkspaceStub } from "./workspace";

const origin = "https://heed.test";
const secret = "command-test-session-secret";
const human = { kind: "human" } as const;
let workspace: ReturnType<typeof getWorkspaceStub>;
let cookie: string;
const getByName = vi.fn(() => workspace);
const limit = vi.fn<Env["TOKEN_RATE_LIMITER"]["limit"]>();
const run = vi.fn();
const bindings = {
  ...env,
  AI: { run } as unknown as Ai,
  SESSION_SECRET: secret,
  WORKSPACE: { getByName } as unknown as Env["WORKSPACE"],
  TOKEN_RATE_LIMITER: { limit },
  WORKERS_AI_COMMAND_MODEL: "fake-tool-model",
};

beforeEach(async () => {
  workspace = getWorkspaceStub(env, crypto.randomUUID());
  cookie = (await issueSession("member@example.test", secret)).split(";")[0];
  getByName.mockClear();
  limit.mockReset().mockResolvedValue({ success: true });
  run.mockReset();
});

function post(
  path: string,
  body: BodyInit,
  options = bindings,
  contentType = "application/json",
) {
  return fetchOpen(
    new Request(origin + path, {
      method: "POST",
      headers: { Cookie: cookie, Origin: origin, "Content-Type": contentType },
      body,
    }),
    options,
  );
}

function command(text: string, options = bindings) {
  return post("/api/command", JSON.stringify({ text }), options);
}

function turn(text: string, ...calls: CommandTurn["calls"]): CommandTurn {
  return { text, calls };
}

function call(name: string, input: object, id = name) {
  return { id, name, input };
}

it("updates guidance through a single command and returns its actual write", async () => {
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn("", call("set_guidance", { text: "Only notify me about billing." })),
    )
    .mockResolvedValueOnce(turn("Updated your standing guidance."));

  const result = await runCommand(
    workspace,
    { next },
    "From now on, only notify me about billing",
  );
  expect(result).toEqual({
    summary: "Updated your standing guidance.",
    needsClarification: false,
    changes: [{ type: "guidance" }],
    undoId: expect.any(String),
  });
  expect((await workspace.getGuidance()).guidance).toBe(
    "Only notify me about billing.",
  );
  expect(next.mock.calls[1][0].history[0].replies[0]).toMatchObject({
    call: { name: "set_guidance" },
    isError: false,
  });
});

it("looks up items, applies multiple steer operations, and undoes them over the WebSocket", async () => {
  const project = await workspace.createProject({ name: "Clients" });
  const { item_id } = await workspace.addItem(human, {
    title: "API rate limiter",
  });
  await workspace.setTimezone("Pacific/Auckland");
  await workspace.setGuidance(human, "Prioritize production incidents.");
  const date = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Pacific/Auckland",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

  const response = await fetchOpen(
    new Request(origin + "/ws", {
      headers: { Cookie: cookie, Origin: origin, Upgrade: "websocket" },
    }),
    bindings,
  );
  expect(response.status).toBe(101);
  const socket = response.webSocket!;
  const reader = new ReadableStream<SocketMessage>({
    start(controller) {
      socket.addEventListener("message", (event) =>
        controller.enqueue(JSON.parse(event.data as string)),
      );
    },
  }).getReader();
  socket.accept();
  try {
    expect((await reader.read()).value?.type).toBe("SNAPSHOT");
    run
      .mockResolvedValueOnce({
        tool_calls: [
          { name: "get_canvas", arguments: { query: "rate limiter" } },
        ],
      })
      .mockResolvedValueOnce({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  id: "move",
                  function: {
                    name: "update_item",
                    arguments: JSON.stringify({ item_id, scheduled_on: date }),
                  },
                },
                {
                  id: "hide",
                  function: {
                    name: "update_project",
                    arguments: JSON.stringify({
                      project: project.id,
                      hidden: true,
                    }),
                  },
                },
              ],
            },
          },
        ],
      })
      .mockResolvedValueOnce({
        response: "Moved API rate limiter to Today and hid Clients.",
      });

    const result = await command(
      "Move the rate limiter into today and hide Clients.",
    );
    expect(result.status).toBe(200);
    const { summary, changes, undoId } = await result.json<CommandResult>();
    expect(summary).toContain("hid Clients");
    expect(changes).toEqual([
      { type: "item", id: item_id },
      { type: "project", id: project.id },
    ]);
    expect(undoId).toEqual(expect.any(String));
    const initial = run.mock.calls[0][1];
    expect(initial.messages[0].content).toContain(date);
    expect(initial.messages[0].content).toContain("Pacific/Auckland");
    expect(initial.messages[0].content).toContain(
      "Prioritize production incidents.",
    );
    expect(initial.messages[0].content).toContain("Clients");
    // The text line offers every workspace operation, deletion included.
    expect(
      initial.tools.map(
        ({ function: tool }: { function: { name: string } }) => tool.name,
      ),
    ).toEqual(
      expect.arrayContaining(["create_project", "delete_item", "get_item"]),
    );
    expect(run.mock.calls[1][1].messages.at(-1)).toMatchObject({
      role: "tool",
      name: "get_canvas",
      content: expect.stringContaining(item_id),
    });

    expect((await reader.read()).value).toMatchObject({
      type: "ITEM_UPSERT",
      item: {
        id: item_id,
        scheduled_on: date,
        locked_fields: '["scheduled_on"]',
      },
    });
    expect((await reader.read()).value).toMatchObject({
      type: "PROJECT_UPSERT",
      project: { id: project.id, hidden: 1 },
    });
    socket.send(
      JSON.stringify({
        type: "UNDO_COMMAND",
        input: { id: undoId },
        requestId: "undo",
      }),
    );
    expect((await reader.read()).value).toMatchObject({
      type: "PROJECT_UPSERT",
      project: { id: project.id, hidden: 0 },
    });
    expect((await reader.read()).value).toMatchObject({
      type: "ITEM_UPSERT",
      item: { id: item_id, scheduled_on: null, locked_fields: "[]" },
    });
    expect((await reader.read()).value).toMatchObject({
      type: "ACK",
      requestId: "undo",
    });
    socket.send(
      JSON.stringify({
        type: "UNDO_COMMAND",
        input: { id: undoId },
        requestId: "repeat",
      }),
    );
    expect((await reader.read()).value).toMatchObject({
      type: "ERROR",
      requestId: "repeat",
    });
    const conflict = await runCommand(
      workspace,
      {
        next: vi
          .fn()
          .mockResolvedValueOnce(
            turn(
              "",
              call("update_item", { item_id, priority: 8 }),
              call("update_project", { project: project.id, hidden: true }),
            ),
          )
          .mockResolvedValueOnce(
            turn("Updated the rate limiter and hid Clients."),
          ),
      },
      "Raise the priority of the API rate limiter and hide Clients.",
    );
    await reader.read(); // Item change
    await reader.read(); // Project hidden
    await workspace.updateItem(human, { item_id, priority: 9 });
    await reader.read();
    socket.send(
      JSON.stringify({
        type: "UNDO_COMMAND",
        input: { id: conflict.undoId },
        requestId: "conflict",
      }),
    );
    expect((await reader.read()).value).toMatchObject({
      type: "ERROR",
      requestId: "conflict",
      error: { code: "conflict" },
    });
    expect(
      (await workspace.listProjects()).find(({ id }) => id === project.id)
        ?.hidden,
    ).toBe(1);
  } finally {
    socket.close(1000);
  }
});

it("copies a complete URL via item detail while canvas search returns only counts", async () => {
  const url = `https://docs.example.test/document?share=${"a".repeat(680)}&view=review#notes`;
  const source = await workspace.addItem(human, {
    title: "Source document",
    links: [{ url }],
  });
  const { item_id } = await workspace.addItem(human, {
    title: "Destination document",
  });
  run
    .mockResolvedValueOnce({
      tool_calls: [{ name: "get_canvas", arguments: { query: "document" } }],
    })
    .mockImplementationOnce(async (_model, { messages }) => {
      const { items } = JSON.parse(messages.at(-1).content);
      expect(items).toContainEqual(
        expect.objectContaining({ id: source.item_id, link_count: 1 }),
      );
      expect(messages.at(-1).content).not.toContain(url);
      return {
        tool_calls: [
          { name: "get_item", arguments: { item_id: source.item_id } },
        ],
      };
    })
    .mockImplementationOnce(async (_model, { messages }) => {
      const { item } = JSON.parse(messages.at(-1).content);
      expect(item.links[0].url).toBe(url);
      return {
        tool_calls: [
          {
            name: "update_item",
            arguments: { item_id, links: [{ url: item.links[0].url }] },
          },
        ],
      };
    })
    .mockResolvedValueOnce({ response: "Copied the source reference link." });

  const response = await command(
    "Copy the source document's reference link to the destination document.",
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    changes: [{ type: "item", id: item_id }],
  });
  expect(
    JSON.parse((await workspace.getItem({ item_id })).links),
  ).toMatchObject([{ url }]);
});

it("carries short titles through command tools and clears a stale one on rename", async () => {
  const title = "Update the documentation for payment reconciliation";
  const created = await workspace.executeCommandTool("add_item", {
    title,
    short_title: "Reconciliation docs",
  });
  expect(created.isError).toBe(false);
  const { item_id } = JSON.parse(created.content);
  const lookup = async () =>
    JSON.parse((await workspace.executeCommandTool("get_canvas", {})).content);
  expect(await lookup()).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        id: item_id,
        title,
        short_title: "Reconciliation docs",
      }),
    ]),
  });
  const renamed = await workspace.executeCommandTool("update_item", {
    item_id,
    title: "Publish the payment reconciliation docs",
    short_title: "Publish payment docs",
  });
  expect(renamed.isError).toBe(false);
  expect(await lookup()).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({
        id: item_id,
        short_title: "Publish payment docs",
      }),
    ]),
  });
  const shortened = await workspace.executeCommandTool("update_item", {
    item_id,
    title: "Publish docs",
  });
  expect(shortened.isError).toBe(false);
  expect(await workspace.getItem({ item_id })).toMatchObject({
    title: "Publish docs",
    short_title: null,
  });
});

it("sets acceptance criteria and reports completion evidence through command tools", async () => {
  const created = await workspace.executeCommandTool("add_item", {
    title: "Deploy",
    acceptance: ["Verify rollout"],
  });
  expect(created.isError).toBe(false);
  const { item_id } = JSON.parse(created.content);
  const acceptance = ["Verify the smoke tests"];
  const updated = await workspace.executeCommandTool("update_item", {
    item_id,
    acceptance,
  });
  expect(updated.isError).toBe(false);
  expect(await workspace.getItem({ item_id })).toMatchObject({
    acceptance: JSON.stringify(acceptance),
    locked_fields: '["acceptance"]',
  });
  const lookup = await workspace.executeCommandTool("get_canvas", {
    query: "Deploy",
  });
  expect(JSON.parse(lookup.content)).toMatchObject({
    items: [{ id: item_id, acceptance }],
  });
  const ignored = await workspace.executeCommandTool("report_progress", {
    item_id,
    evidence: "Tests running",
  });
  expect(JSON.parse(ignored.content)).toMatchObject({
    ignored_fields: ["evidence"],
  });
  const evidence = "Smoke tests: 6 passed";
  const completed = await workspace.executeCommandTool("report_progress", {
    item_id,
    status: "done",
    evidence,
  });
  expect(completed.isError).toBe(false);
  expect(await workspace.getItemEvents({ item_id })).toContainEqual(
    expect.objectContaining({
      kind: "status",
      detail: JSON.stringify({ old: "queued", new: "done", evidence }),
    }),
  );
});

it("keeps the existing command reply size guard for large canvas results", async () => {
  for (let index = 0; index < 15; index++) {
    await workspace.addItem(human, {
      title: `Document ${index}`,
      acceptance: Array.from(
        { length: 8 },
        (_, rule) => `Check ${rule}: ${"a".repeat(180)}`,
      ),
      links: [{ url: "https://docs.example.test/document" }],
    });
  }
  const broad = await workspace.executeCommandTool("get_canvas", {
    query: "document",
  });
  expect(broad).toMatchObject({ isError: true, effects: [] });
  expect(JSON.parse(broad.content)).toEqual({
    error: "Result too large. Narrow your search.",
  });
  const narrow = await workspace.executeCommandTool("get_canvas", {
    query: "Document 14",
  });
  expect(narrow).toMatchObject({ isError: false, effects: [] });
  expect(JSON.parse(narrow.content).items).toMatchObject([{ link_count: 1 }]);
});

const reviewQuestion =
  "Which review do you mean: Billing or Invoices? Reply with the project name.";

it.each([
  ["native", reviewQuestion],
  [
    "chat",
    "Which review should I move, given the project names ".padEnd(500, "x") +
      "?",
  ],
] as const)(
  "returns explicit clarification from Workers AI's %s response",
  async (format, question) => {
    const billing = await workspace.createProject({ name: "Billing" });
    const invoices = await workspace.createProject({ name: "Invoices" });
    const a = await workspace.addItem(human, {
      title: "Review",
      project: billing.id,
    });
    const b = await workspace.addItem(human, {
      title: "Review",
      project: invoices.id,
    });
    run
      .mockResolvedValueOnce({
        tool_calls: [{ name: "get_canvas", arguments: { query: "Review" } }],
      })
      .mockImplementationOnce(async (_model, { messages }) => {
        expect(JSON.parse(messages.at(-1).content).items).toHaveLength(2);
        if (format === "native") {
          return {
            tool_calls: [
              {
                name: "request_clarification",
                arguments: { question, options: ["Billing", "Invoices"] },
              },
            ],
          };
        }
        return {
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      name: "request_clarification",
                      arguments: JSON.stringify({ question }),
                    },
                  },
                ],
              },
            },
          ],
        };
      });

    const response = await command("Move the review into Today");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      mentions: expect.arrayContaining([a.item_id, b.item_id]),
      summary: question.slice(0, 500),
      needsClarification: true,
      changes: [],
      ...(format === "native" && { options: ["Billing", "Invoices"] }),
    });
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[0][1].messages[0].content).toContain(
      "call request_clarification",
    );
    expect(run.mock.calls[0][1].tools).toContainEqual({
      type: "function",
      function: expect.objectContaining({
        name: "request_clarification",
        parameters: expect.objectContaining({ required: ["question"] }),
      }),
    });
  },
);

it.each([false, true])(
  "skips writes batched with clarification and checks earlier writes (prior write: %s)",
  async (priorWrite) => {
    const next = vi.fn();
    if (priorWrite) {
      next.mockResolvedValueOnce(
        turn("", call("set_guidance", { text: "Already written." })),
      );
    }
    next.mockResolvedValueOnce(
      turn(
        "",
        call("set_guidance", { text: "Never written." }),
        call("request_clarification", { question: reviewQuestion }),
      ),
    );

    const result = await runCommand(workspace, { next }, "Move the review");
    if (priorWrite) {
      expect(result).toMatchObject({
        needsClarification: false,
        changes: [{ type: "guidance" }],
        undoId: expect.any(String),
      });
    } else {
      expect(result).toEqual({
        summary: reviewQuestion,
        needsClarification: true,
        changes: [],
      });
    }
    expect((await workspace.getGuidance()).guidance).toBe(
      priorWrite ? "Already written." : "",
    );
  },
);

it("returns explicit clarification from an Anthropic tool call", async () => {
  const fetchMessage = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({
      content: [
        {
          type: "tool_use",
          id: "toolu_1",
          name: "request_clarification",
          input: { question: reviewQuestion },
        },
      ],
    }),
  );
  try {
    const response = await command("Move the review into Today", {
      ...bindings,
      ANTHROPIC_API_KEY: "fixture-key",
      ANTHROPIC_COMMAND_MODEL: "fixture-model",
    } as typeof bindings);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      summary: reviewQuestion,
      needsClarification: true,
      changes: [],
    });
    expect(fetchMessage).toHaveBeenCalledTimes(1);
    const initial = JSON.parse(String(fetchMessage.mock.calls[0][1]?.body));
    expect(initial.tools).toContainEqual(
      expect.objectContaining({
        name: "request_clarification",
        input_schema: expect.objectContaining({ required: ["question"] }),
      }),
    );
  } finally {
    fetchMessage.mockRestore();
  }
});

it("limits model turns and tool calls, and rejects unknown tools", async () => {
  const next = vi
    .fn()
    .mockResolvedValue(turn("", call("delete_item", { item_id: "anything" })));
  const result = await runCommand(workspace, { next }, "Delete everything");
  expect(next).toHaveBeenCalledTimes(MAX_COMMAND_TURNS);
  expect(next.mock.calls[1][0].history[0].replies[0]).toMatchObject({
    isError: true,
  });
  expect(result).toMatchObject({
    summary:
      "Reached the step limit before making any changes. Ask again with a narrower request.",
    changes: [],
  });
  // A turn asking for more calls than remain runs the ones that fit, in order.
  const batch = vi
    .fn()
    .mockResolvedValue(
      turn(
        "",
        ...Array.from({ length: MAX_COMMAND_TOOL_CALLS + 5 }, (_, i) =>
          call("set_guidance", { text: `Guidance ${i}` }, String(i)),
        ),
      ),
    );
  const partial = await runCommand(
    workspace,
    { next: batch },
    "Change guidance",
  );
  expect(batch).toHaveBeenCalledTimes(1);
  expect(partial).toMatchObject({
    summary: `Made ${MAX_COMMAND_TOOL_CALLS} changes before reaching the step limit. Ask again to finish.`,
    changes: [{ type: "guidance" }],
  });
  expect((await workspace.getGuidance()).guidance).toBe(
    `Guidance ${MAX_COMMAND_TOOL_CALLS - 1}`,
  );
}, 20_000);

async function propr(count: number) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    ids.push(
      (await workspace.addItem(human, { title: `ProPR task ${i}` })).item_id,
    );
  }
  return ids;
}

it("moves matching items to a new project with one update_items call", async () => {
  const ids = await propr(12);
  const child = await workspace.addItem(human, {
    title: "Step",
    parent_id: ids[0],
  });
  await workspace.addItem(human, { title: "Unrelated" });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        call("get_canvas", { query: "propr" }),
        call("create_project", { name: "ProPR" }),
      ),
    )
    .mockResolvedValueOnce(
      turn(
        "",
        call("update_items", { item_ids: ids, changes: { project: "ProPR" } }),
      ),
    )
    .mockResolvedValueOnce(turn("Created project ProPR and moved 12 items."));
  const result = await runCommand(
    workspace,
    { next },
    "move all propr related items to propr project",
  );
  expect(next.mock.calls[0][0].system).toContain("call update_items once");
  expect(
    JSON.parse(next.mock.calls[2][0].history[1].replies[0].content),
  ).toMatchObject({ updated_count: 12, not_found: [] });
  const project = (await workspace.listProjects()).find(
    ({ name }) => name === "ProPR",
  )!;
  const canvas = await workspace.getCanvas({ project: "ProPR", limit: 50 });
  expect(canvas.items.map(({ id }) => id).sort()).toEqual(
    [...ids, child.item_id].sort(),
  );
  expect(result.summary).toBe("Created project ProPR and moved 12 items.");
  expect(result.changes).toEqual(
    expect.arrayContaining([
      { type: "project", id: project.id, created: true },
      ...[...ids, child.item_id].map((id) => ({ type: "item", id })),
    ]),
  );
});

it("broadcasts a bulk move and undoes all of it", async () => {
  const ids = await propr(3);
  const child = await workspace.addItem(human, {
    title: "Step",
    parent_id: ids[0],
  });
  const project = await workspace.createProject({ name: "ProPR" });
  const response = await fetchOpen(
    new Request(origin + "/ws", {
      headers: { Cookie: cookie, Origin: origin, Upgrade: "websocket" },
    }),
    bindings,
  );
  const socket = response.webSocket!;
  const reader = new ReadableStream<SocketMessage>({
    start(controller) {
      socket.addEventListener("message", (event) =>
        controller.enqueue(JSON.parse(event.data as string)),
      );
    },
  }).getReader();
  socket.accept();
  try {
    expect((await reader.read()).value?.type).toBe("SNAPSHOT");
    const next = vi
      .fn()
      .mockResolvedValueOnce(
        turn(
          "",
          call("update_items", {
            item_ids: [...ids, "missing"],
            changes: { project: "ProPR" },
          }),
        ),
      )
      .mockResolvedValueOnce(turn("Moved 3 items to ProPR."));
    const result = await runCommand(workspace, { next }, "move propr items");
    expect(
      JSON.parse(next.mock.calls[1][0].history[0].replies[0].content),
    ).toMatchObject({ updated_count: 3, not_found: ["missing"] });
    const moved = new Set<string>();
    for (let i = 0; i < 4; i++) {
      const { value } = await reader.read();
      expect(value).toMatchObject({
        type: "ITEM_UPSERT",
        item: { project_id: project.id },
      });
      if (value?.type === "ITEM_UPSERT") moved.add(value.item.id);
    }
    expect([...moved].sort()).toEqual([...ids, child.item_id].sort());
    socket.send(
      JSON.stringify({
        type: "UNDO_COMMAND",
        input: { id: result.undoId },
        requestId: "undo",
      }),
    );
    for (let i = 0; i < 4; i++) {
      expect((await reader.read()).value).toMatchObject({
        type: "ITEM_UPSERT",
        item: { project_id: "inbox" },
      });
    }
    expect(
      await workspace.getCanvas({ project: "ProPR", limit: 50 }),
    ).toMatchObject({ items: [] });
  } finally {
    socket.close();
  }
});

it("places a project from the text line and undoes the move", async () => {
  const atlas = await workspace.createProject({ name: "Atlas", sort: 1 });
  const basil = await workspace.createProject({ name: "Basil", sort: 2 });
  const cobalt = await workspace.createProject({ name: "Cobalt", sort: 3 });
  const order = async () =>
    (await workspace.listProjects())
      .filter(({ id }) => [atlas.id, basil.id, cobalt.id].includes(id))
      .map(({ name }) => name);
  const response = await fetchOpen(
    new Request(origin + "/ws", {
      headers: { Cookie: cookie, Origin: origin, Upgrade: "websocket" },
    }),
    bindings,
  );
  const socket = response.webSocket!;
  const reader = new ReadableStream<SocketMessage>({
    start(controller) {
      socket.addEventListener("message", (event) =>
        controller.enqueue(JSON.parse(event.data as string)),
      );
    },
  }).getReader();
  socket.accept();
  try {
    expect((await reader.read()).value?.type).toBe("SNAPSHOT");
    const next = vi
      .fn()
      .mockResolvedValueOnce(
        turn("", call("move_project", { project: "cobalt", before: "Atlas" })),
      )
      .mockResolvedValueOnce(turn("Moved Cobalt before Atlas."));
    const result = await runCommand(workspace, { next }, "cobalt first");
    expect(await order()).toEqual(["Cobalt", "Atlas", "Basil"]);
    expect(result.changes).toEqual(
      expect.arrayContaining([{ type: "project", id: cobalt.id }]),
    );
    expect(result.undoId).toEqual(expect.any(String));
    for (let i = 0; i < 3; i++)
      expect((await reader.read()).value?.type).toBe("PROJECT_UPSERT");
    socket.send(
      JSON.stringify({
        type: "UNDO_COMMAND",
        input: { id: result.undoId },
        requestId: "undo",
      }),
    );
    for (let i = 0; i < 3; i++)
      expect((await reader.read()).value?.type).toBe("PROJECT_UPSERT");
    expect((await reader.read()).value).toMatchObject({
      type: "ACK",
      requestId: "undo",
    });
    expect(await order()).toEqual(["Atlas", "Basil", "Cobalt"]);
  } finally {
    socket.close();
  }
});

it("runs twelve separate update_item calls in one turn within the budget", async () => {
  const ids = await propr(12);
  await workspace.createProject({ name: "ProPR" });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        ...ids.map((item_id) =>
          call("update_item", { item_id, project: "ProPR" }, item_id),
        ),
      ),
    )
    .mockResolvedValueOnce(turn("Moved 12 items to ProPR."));
  const result = await runCommand(workspace, { next }, "move propr items");
  expect(result.summary).toBe("Moved 12 items to ProPR.");
  expect(
    (await workspace.getCanvas({ project: "ProPR", limit: 50 })).items,
  ).toHaveLength(12);
});

it("over budget, runs the calls that fit and says what was done", async () => {
  const ids = await propr(MAX_COMMAND_TOOL_CALLS + 3);
  const next = vi
    .fn()
    .mockResolvedValueOnce(turn("", call("create_project", { name: "ProPR" })))
    .mockResolvedValueOnce(
      turn(
        "",
        ...ids.map((item_id) =>
          call("update_item", { item_id, project: "ProPR" }, item_id),
        ),
      ),
    );
  const result = await runCommand(workspace, { next }, "move propr items");
  const moved = MAX_COMMAND_TOOL_CALLS - 1;
  expect(result.summary).toBe(
    `Created project ProPR and moved ${moved} of ${ids.length} items before reaching the step limit. Ask again to finish.`,
  );
  const canvas = await workspace.getCanvas({ project: "ProPR", limit: 100 });
  expect(canvas.items.map(({ id }) => id).sort()).toEqual(
    ids.slice(0, moved).sort(),
  );
  expect(result.changes).toHaveLength(moved + 1);
}, 20_000);

it("over budget, describes applied updates as updates when only a move was skipped", async () => {
  const ids = await propr(MAX_COMMAND_TOOL_CALLS + 1);
  await workspace.createProject({ name: "ProPR" });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        ...ids
          .slice(0, MAX_COMMAND_TOOL_CALLS)
          .map((item_id) =>
            call("update_item", { item_id, priority: 2 }, item_id),
          ),
        call("update_item", { item_id: ids.at(-1), project: "ProPR" }, "move"),
      ),
    );
  const result = await runCommand(workspace, { next }, "reprioritize and move");
  expect(result.summary).toBe(
    `Updated ${MAX_COMMAND_TOOL_CALLS} items before reaching the step limit. Ask again to finish.`,
  );
  expect(
    (await workspace.getCanvas({ project: "ProPR", limit: 50 })).items,
  ).toEqual([]);
}, 20_000);

it("over budget, does not count a failed move as moving the updated items", async () => {
  const ids = await propr(MAX_COMMAND_TOOL_CALLS);
  const update = (item_id: string) =>
    call("update_item", { item_id, priority: 2 }, item_id);
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        ...ids.slice(0, -1).map(update),
        call(
          "update_item",
          { item_id: ids.at(-1), parent_id: "missing" },
          "move",
        ),
        update(ids.at(-1)!),
      ),
    );
  const result = await runCommand(workspace, { next }, "reprioritize and nest");
  expect(result.summary).toBe(
    `Updated ${MAX_COMMAND_TOOL_CALLS - 1} of ${MAX_COMMAND_TOOL_CALLS} items before reaching the step limit. Ask again to finish.`,
  );
}, 20_000);

it("over budget, counts an add_item on an existing external_key as an update", async () => {
  const ids = await propr(MAX_COMMAND_TOOL_CALLS);
  const existing = await workspace.addItem(human, {
    title: "Review PR",
    external_key: "repo#1",
  });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        call("add_item", { title: "Review PR 1", external_key: "repo#1" }, "u"),
        call("add_item", { title: "Review PR 2", external_key: "repo#2" }, "a"),
        ...ids.map((item_id) =>
          call("update_item", { item_id, priority: 2 }, item_id),
        ),
      ),
    );
  const result = await runCommand(workspace, { next }, "track reviews");
  expect(next.mock.calls).toHaveLength(1);
  expect(result.changes).toContainEqual({ type: "item", id: existing.item_id });
  expect(result.summary).toBe(
    `Added 1 item and updated ${MAX_COMMAND_TOOL_CALLS - 1} of ${MAX_COMMAND_TOOL_CALLS + 1} items before reaching the step limit. Ask again to finish.`,
  );
  expect(await workspace.getItem({ item_id: existing.item_id })).toMatchObject({
    title: "Review PR 1",
  });
  expect(
    (await workspace.getCanvas({ query: "Review PR", limit: 50 })).items,
  ).toHaveLength(2);
}, 20_000);

it("reports the unconfigured state before rate limiting or looking up the workspace", async () => {
  const unset = { ...bindings, WORKERS_AI_COMMAND_MODEL: "" };
  const response = await command("Move an item", unset);
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({
    error: { code: "not_configured" },
  });
  const me = await fetchOpen(
    new Request(origin + "/api/me", { headers: { Cookie: cookie } }),
    unset,
  );
  expect(await me.json()).toMatchObject({
    capabilities: { command: false, transcription: false },
  });
  expect(limit).not.toHaveBeenCalled();
  expect(getByName).not.toHaveBeenCalled();
});

it("uses a stable per-session rate key across refreshed cookies and enforces the workspace daily cap", async () => {
  const vars = {
    ...bindings,
    COMMAND_RATE_LIMIT_PER_MINUTE: "2",
    COMMAND_DAILY_LIMIT: "1",
  };
  run.mockResolvedValue({ response: "No changes made." });
  const first = await command("Check the canvas", vars);
  expect(first.status).toBe(200);
  cookie = first.headers.get("Set-Cookie")!.split(";")[0];

  const daily = await command("Check the canvas again", vars);
  expect(daily.status).toBe(429);
  expect(await daily.json()).toMatchObject({
    error: { message: expect.stringContaining("daily limit") },
  });
  expect(limit.mock.calls[0]).toEqual(limit.mock.calls[1]);
  expect(limit.mock.calls[1][0]).toMatchObject({
    key: expect.stringMatching(/^command:/),
    delta: 500_000,
  });

  getByName.mockClear();
  limit.mockResolvedValueOnce({ success: false });
  const limited = await command("Check again", vars);
  expect(limited.status).toBe(429);
  expect(limited.headers.get("Retry-After")).toBe("60");
  expect(getByName).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledTimes(1);
});

it("meters Whisper separately and verifies the audio format and byte limit before inference", async () => {
  const buffer = new ArrayBuffer(46);
  const view = new DataView(buffer);
  view.setUint32(0, 0x52494646);
  view.setUint32(4, 38, true);
  view.setUint32(8, 0x57415645);
  view.setUint32(12, 0x666d7420);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, VOICE_SAMPLE_RATE, true);
  view.setUint32(28, VOICE_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, 0x64617461);
  view.setUint32(40, 2, true);
  const transcribe = (body: ArrayBuffer) =>
    post("/api/transcribe", body, bindings, "audio/wav");
  expect(
    (await transcribe(new ArrayBuffer(VOICE_BYTES_LIMIT + 2))).status,
  ).toBe(413);
  expect((await transcribe(new ArrayBuffer(46))).status).toBe(400);
  expect(run).not.toHaveBeenCalled();
  expect(limit).not.toHaveBeenCalled();

  run.mockResolvedValue({ text: " Update my guidance. " });
  const response = await transcribe(buffer);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ text: "Update my guidance." });
  expect(run).toHaveBeenCalledWith(
    "@cf/openai/whisper-large-v3-turbo",
    {
      audio: expect.stringMatching(/^UklGR/),
    },
    { signal: expect.any(AbortSignal) },
  );
  expect(limit.mock.calls[0][0].key).toMatch(/^transcribe:/);
});

it("sends Anthropic tool results with their original tool-use IDs", async () => {
  const fetchMessage = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({
        content: [
          {
            type: "tool_use",
            id: "toolu_1",
            name: "set_guidance",
            input: { text: "Keep billing visible." },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        content: [{ type: "text", text: "Updated your guidance." }],
      }),
    );
  try {
    const response = await command("Keep billing visible from now on", {
      ...bindings,
      ANTHROPIC_API_KEY: "fixture-key",
      ANTHROPIC_COMMAND_MODEL: "fixture-model",
    } as typeof bindings);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      changes: [{ type: "guidance" }],
    });
    expect(run).not.toHaveBeenCalled();
    expect(fetchMessage.mock.calls[0][0]).toBe(
      "https://api.anthropic.com/v1/messages",
    );
    const initial = JSON.parse(String(fetchMessage.mock.calls[0][1]?.body));
    expect(initial.model).toBe("fixture-model");
    expect(initial.tools).toContainEqual(
      expect.objectContaining({
        name: "set_guidance",
        input_schema: expect.objectContaining({ type: "object" }),
      }),
    );
    const followup = JSON.parse(String(fetchMessage.mock.calls[1][1]?.body));
    expect(followup.messages.at(-1).content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "toolu_1",
      is_error: false,
    });
    expect((await workspace.getGuidance()).guidance).toBe(
      "Keep billing visible.",
    );
  } finally {
    fetchMessage.mockRestore();
  }
});

it("sends Anthropic-format commands to a configured compatible endpoint", async () => {
  const fetchMessage = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    Response.json({
      content: [{ type: "text", text: "Nothing needs you." }],
    }),
  );
  try {
    const response = await command("What needs me?", {
      ...bindings,
      ANTHROPIC_API_KEY: "fixture-key",
      ANTHROPIC_COMMAND_MODEL: "fixture-model",
      ANTHROPIC_MESSAGES_URL: "https://gateway.example/v1/messages",
    } as typeof bindings);
    expect(response.status).toBe(200);
    expect(fetchMessage.mock.calls[0][0]).toBe(
      "https://gateway.example/v1/messages",
    );
  } finally {
    fetchMessage.mockRestore();
  }
});

it("returns the user's handoff reply from a command and records their identity", async () => {
  const { item_id } = await workspace.addItem(human, {
    title: "Rollout",
    status: "blocked",
  });
  await workspace.flagHandoff(human, { item_id, note: "Which environment?" });
  run
    .mockResolvedValueOnce({
      tool_calls: [
        { name: "answer_handoff", arguments: { item_id, text: "Use staging" } },
      ],
    })
    .mockResolvedValueOnce({ response: "Sent your reply." });
  const response = await command("Tell the rollout agent to use staging.");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    changes: [{ type: "item", id: item_id }],
  });
  expect(await workspace.getItem({ item_id })).toMatchObject({
    status: "active",
    handoff: 0,
    handoff_answer: "Use staging",
  });
  expect((await workspace.getItemEvents({ item_id }))[0]).toMatchObject({
    kind: "answered",
    actor: { email: "member@example.test" },
  });
});

it("gives the model the selected item and previous exchanges", async () => {
  const { item_id } = await workspace.addItem(human, {
    title: "Checkout redesign",
  });
  const fetchMessage = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ content: [{ type: "text", text: "Moved it." }] }),
    );
  try {
    const previous = {
      text: "goforex: fix the menu",
      summary: "Added fix the menu to a new Gofx project.",
      changes: [{ type: "project", id: "p1", created: true }],
    };
    const response = await post(
      "/api/command",
      JSON.stringify({
        text: "no, under Goforex",
        selected_item_id: item_id,
        previous: [
          {
            text: "What is blocked?",
            summary: "Nothing is blocked.",
            changes: [],
          },
          {
            text: "What needs me?",
            summary: "Nothing needs you.",
            changes: [],
          },
          previous,
        ],
      }),
      {
        ...bindings,
        ANTHROPIC_API_KEY: "fixture-key",
        ANTHROPIC_COMMAND_MODEL: "fixture-model",
      } as typeof bindings,
    );
    expect(response.status).toBe(200);
    const body = JSON.parse(String(fetchMessage.mock.calls[0][1]?.body));
    expect(body.system).toContain(`"selected_item":{"id":"${item_id}"`);
    const [message] = body.messages;
    expect(message.content).toContain(
      "Previous request: goforex: fix the menu",
    );
    expect(message.content).toContain('"created":true');
    expect(message.content).toMatch(/^Earlier in this conversation:/);
    expect(message.content).toMatch(
      /What is blocked\?[\s\S]*Nothing is blocked\.[\s\S]*What needs me\?[\s\S]*goforex: fix the menu/,
    );
    expect(message.content).toMatch(/New message: no, under Goforex$/);
  } finally {
    fetchMessage.mockRestore();
  }
});

it("rejects a single previous exchange that is not in an array", async () => {
  const response = await post(
    "/api/command",
    JSON.stringify({
      text: "no, under Goforex",
      previous: { text: "fix the menu", summary: "Added it.", changes: [] },
    }),
    {
      ...bindings,
      ANTHROPIC_API_KEY: "fixture-key",
      ANTHROPIC_COMMAND_MODEL: "fixture-model",
    } as typeof bindings,
  );
  expect(response.status).toBe(400);
});

it("creates a radar-prefixed item in that project and band, under the goal", async () => {
  const project = await workspace.createProject({ name: "Zupaflow" });
  const goal = await workspace.addItem(human, {
    title: "Launch",
    project: project.id,
  });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        call("add_item", {
          title: "Write the spec",
          parent_id: goal.item_id,
        }),
      ),
    )
    .mockResolvedValueOnce(turn("Added Write the spec under Launch."));
  const result = await runCommand(
    workspace,
    { next },
    "Launch › backlog: Write the spec",
    undefined,
    { selected_item_id: goal.item_id },
  );
  const { system, text } = next.mock.calls[0][0];
  expect(text).toBe("Launch › backlog: Write the spec");
  expect(system).toContain("'<project> <band>: <title>'");
  expect(system).toContain("backlog → leave scheduled_on unset");
  // Later starts after this week's last day, not always next Monday (on a
  // Sunday that is tomorrow, in This week).
  expect(system).toContain("later → radar_dates.later,");
  const dates = workspaceCalendar(Date.now(), "UTC");
  expect(system).toContain(
    `"radar_dates":${JSON.stringify({
      today: dates.today,
      this_week: dates.tomorrow,
      later: dates.laterStart,
      later_months: dates.laterMonths,
    })}`,
  );
  expect(system).toContain(`"selected_item":{"id":"${goal.item_id}"`);
  const [change] = result.changes;
  expect(change).toMatchObject({ type: "item" });
  expect(
    await workspace.getItem({ item_id: (change as { id: string }).id }),
  ).toMatchObject({
    title: "Write the spec",
    parent_id: goal.item_id,
    project_id: project.id,
    scheduled_on: null,
  });
});

it("links items in different projects and reports what a finish unblocked", async () => {
  const inbox = await workspace.addItem(human, { title: "Cloudflare setup" });
  const games = await workspace.createProject({ name: "Zupaflow" });
  const game = await workspace.addItem(human, {
    title: "Trading game integration",
    project: games.id,
  });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        call("set_dependency", {
          item_id: game.item_id,
          blocked_by_id: inbox.item_id,
          action: "add",
        }),
      ),
    )
    .mockResolvedValueOnce(
      turn("Trading game integration now waits on Cloudflare setup."),
    );
  const result = await runCommand(
    workspace,
    { next },
    "Trading game integration needs Cloudflare setup first",
  );
  expect(next.mock.calls[0][0].system).toContain(
    "'X needs Y first', 'Y has to be done before X' and 'X waits on Y' mean X waits on Y",
  );
  expect(result.changes).toEqual([
    { type: "dependency", id: game.item_id, blockedById: inbox.item_id },
  ]);
  expect(await workspace.listDependencies()).toContainEqual({
    item_id: game.item_id,
    blocked_by_id: inbox.item_id,
  });

  const finish = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        call("report_progress", { item_id: inbox.item_id, status: "done" }),
      ),
    )
    .mockResolvedValueOnce(turn("Marked Cloudflare setup done."));
  await runCommand(workspace, { next: finish }, "Cloudflare setup is done");
  const [reply] = finish.mock.calls[1][0].history[0].replies;
  expect(JSON.parse(reply.content)).toMatchObject({
    unblocked: [{ id: game.item_id, title: "Trading game integration" }],
  });
});

const heedReply = {
  label: "Create a Heed project for it",
  text: "Create project Heed and move “Create logo” there",
};

it("plans tomorrow as a proposal with a reply that schedules it", async () => {
  const schedule = {
    label: "Schedule them",
    text: "schedule Menu draft and Invoice Acme for tomorrow",
  };
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "For tomorrow: Menu draft and Invoice Acme.",
        call("suggest_replies", { options: [schedule] }),
      ),
    );
  const result = await runCommand(workspace, { next }, "plan tomorrow");
  const { system } = next.mock.calls[0][0];
  expect(system).toContain("'plan tomorrow' asks for a proposal, not a change");
  expect(system).toContain("Tomorrow is radar_dates.this_week");
  expect(result).toEqual({
    summary: "For tomorrow: Menu draft and Invoice Acme.",
    needsClarification: false,
    changes: [],
    suggestions: [schedule],
  });
});

async function addPlanItems() {
  const goforex = await workspace.createProject({ name: "Goforex" });
  const trading = await workspace.createProject({ name: "Trading Game" });
  const fx = await workspace.addItem(human, {
    title: "Hand off Goforex repo access and automated builds to clients",
    short_title: "Client repo & builds",
    project: goforex.id,
  });
  const game = await workspace.addItem(human, {
    title: "Hand off Trading Game repo access and automated builds to clients",
    short_title: "Client repo & builds",
    project: trading.id,
  });
  const katja = await workspace.addItem(human, {
    title: "Set up hosted propr for Katja",
    short_title: "Hosted propr for Katja",
  });
  const proofreading = await workspace.addItem(human, {
    title: "Russian proofreading",
  });
  return { fx, game, katja, proofreading };
}

const liveProposal =
  "Proposed for tomorrow (Dec 12): Hand off Goforex repo access and automated builds to clients, Hand off Trading Game repo access and automated builds to clients, Set up hosted propr for Katja, and Russian proofreading.";

it("names items in replies by their short titles, with the project when two share one", async () => {
  const { fx, game, katja, proofreading } = await addPlanItems();
  const next = vi.fn().mockResolvedValueOnce(turn(liveProposal));
  const result = await runCommand(workspace, { next }, "plan tomorrow");
  expect(next.mock.calls[0][0].system).toContain(
    "refer to an item by its short_title",
  );
  expect(result.summary).toBe(
    "Proposed for tomorrow (Dec 12): Client repo & builds (Goforex), Client repo & builds (Trading Game), Hosted propr for Katja, and Russian proofreading.",
  );
  expect(result.mentions).toEqual([
    fx.item_id,
    game.item_id,
    katja.item_id,
    proofreading.item_id,
  ]);
  // The engine still finds an item by the short name a reply gives it.
  const canvas = await workspace.getCanvas({ query: "hosted propr for katja" });
  expect(canvas.items.map(({ id }) => id)).toEqual([katja.item_id]);
});

it("always offers scheduling the whole plan first, even when the model's option was too long", async () => {
  const { fx, game, katja, proofreading } = await addPlanItems();
  // Live 0.4.49: the model's full-title option ran past the text limit and
  // was dropped, leaving only the smaller set.
  const tooLong = {
    label: "Schedule these for tomorrow",
    text: `schedule ${"Hand off Goforex repo access and automated builds to clients, ".repeat(10)}for tomorrow`,
  };
  const smaller = {
    label: "Smaller set",
    text: "schedule Set up hosted propr for Katja and Russian proofreading for tomorrow",
  };
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        liveProposal,
        call("suggest_replies", { options: [tooLong, smaller] }),
      ),
    );
  const result = await runCommand(workspace, { next }, "plan tomorrow");
  expect(result.suggestions).toEqual([
    {
      label: "Schedule these for tomorrow",
      text: "schedule Client repo & builds (Goforex), Client repo & builds (Trading Game), Hosted propr for Katja and Russian proofreading for tomorrow",
    },
    {
      label: "Smaller set",
      text: "schedule Hosted propr for Katja and Russian proofreading for tomorrow",
    },
  ]);
  expect(result.mentions).toHaveLength(4);
  expect(result.mentions).toContain(fx.item_id);
  expect(result.mentions).toContain(game.item_id);
  expect(result.mentions).toContain(katja.item_id);
  expect(result.mentions).toContain(proofreading.item_id);

  // The model's own full option, in any order, is the same reply once.
  const again = vi.fn().mockResolvedValueOnce(
    turn(
      liveProposal,
      call("suggest_replies", {
        options: [
          smaller,
          {
            label: "Schedule all four",
            text: "schedule Russian proofreading, Set up hosted propr for Katja, Hand off Goforex repo access and automated builds to clients and Hand off Trading Game repo access and automated builds to clients for tomorrow",
          },
        ],
      }),
    ),
  );
  const { suggestions } = await runCommand(
    workspace,
    { next: again },
    "plan tomorrow",
  );
  expect(suggestions!.map(({ label }) => label)).toEqual([
    "Schedule these for tomorrow",
    "Smaller set",
  ]);
});

it("returns suggested replies with the summary, without counting them as a change", async () => {
  const next = vi
    .fn()
    .mockResolvedValueOnce(turn("", call("add_item", { title: "Create logo" })))
    .mockResolvedValueOnce(
      turn(
        "Added Create logo to Inbox.",
        call("suggest_replies", { options: [heedReply] }),
      ),
    );
  const result = await runCommand(workspace, { next }, "Heed: Create logo");
  expect(result).toEqual({
    summary: "Added Create logo to Inbox.",
    needsClarification: false,
    changes: [{ type: "item", id: expect.any(String) }],
    suggestions: [heedReply],
    // The reply names the new item, so the radar emphasises it.
    mentions: [result.changes[0].id],
  });
  // The summary came with the suggestions, so there is no third model call.
  expect(next).toHaveBeenCalledTimes(2);
  const { system, tools } = next.mock.calls[0][0];
  expect(system).toContain("suggest_replies");
  expect(
    tools.find(({ name }: { name: string }) => name === "suggest_replies"),
  ).toMatchObject({
    parameters: {
      properties: { options: { minItems: 1, maxItems: 3 } },
    },
  });
  // Only the command loop knows the tool.
  expect(
    await workspace.executeCommandTool("suggest_replies", {
      options: [heedReply],
    }),
  ).toMatchObject({ isError: true });
});

it("returns where the radar should zoom without counting it as a change", async () => {
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "Zoomed into Nowhere.",
        call("zoom_radar", { band: "today", project: "Nowhere" }),
      ),
    )
    .mockResolvedValueOnce(
      turn(
        "Zoomed into Inbox today.",
        call("zoom_radar", { band: "today", project: "inbox" }),
      ),
    );
  const result = await runCommand(workspace, { next }, "look at inbox today");
  expect(result).toEqual({
    summary: "Zoomed into Inbox today.",
    needsClarification: false,
    changes: [],
    zoom: { band: "today", project_id: "inbox" },
  });
  // The unknown project went back to the model instead of ending the command.
  expect(next.mock.calls[1][0].history[0].replies[0]).toMatchObject({
    content: JSON.stringify({ error: "Project not found." }),
    isError: true,
  });
});

it.each(["shown", "created", "renamed"])(
  "zooms into a project %s earlier in the same command",
  async (change) => {
    const before =
      change === "created"
        ? undefined
        : await workspace.createProject({
            name: change === "renamed" ? "Old" : "Acme",
            hidden: change === "shown" ? 1 : 0,
          });
    const edit =
      change === "created"
        ? call("create_project", { name: "Acme" })
        : call("update_project", {
            project: before!.id,
            ...(change === "shown" ? { hidden: false } : { name: "Acme" }),
          });
    const zoom = call("zoom_radar", { band: "today", project: "Acme" }, "zoom");
    const next = vi
      .fn()
      .mockResolvedValueOnce(turn("", edit, zoom))
      .mockResolvedValueOnce(turn("Zoomed into Acme today."));
    const result = await runCommand(workspace, { next }, "Zoom into Acme");
    const project = (await workspace.listProjects()).find(
      ({ name }) => name === "Acme",
    )!;
    expect(result.zoom).toEqual({ band: "today", project_id: project.id });
    expect(next.mock.calls[1][0].history[0].replies[1].isError).toBe(false);
  },
);

it("does not zoom into a project hidden earlier in the same command", async () => {
  const project = await workspace.createProject({ name: "Acme" });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        call("update_project", { project: project.id, hidden: true }),
        call("zoom_radar", { band: "today", project: "Acme" }, "zoom"),
      ),
    )
    .mockResolvedValueOnce(turn("Hid Acme."));
  const result = await runCommand(workspace, { next }, "Hide Acme");
  expect(result.zoom).toBeUndefined();
  expect(next.mock.calls[1][0].history[0].replies[1]).toMatchObject({
    content: JSON.stringify({
      error: "This project is hidden. Show it first.",
    }),
    isError: true,
  });
});

it("returns suggested replies from /api/command", async () => {
  run.mockResolvedValueOnce({
    response: "Nothing is blocked.",
    tool_calls: [
      { name: "suggest_replies", arguments: { options: [heedReply] } },
    ],
  });
  const response = await command("What should I do next?");
  expect(await response.json()).toEqual({
    summary: "Nothing is blocked.",
    needsClarification: false,
    changes: [],
    suggestions: [heedReply],
  });
});

it("caps suggested replies and drops or trims invalid options", async () => {
  const options = [
    { label: "  Long\n label ".padEnd(80, "x"), text: "  Move it\nto Acme " },
    { label: "Duplicate", text: "Move it to Acme" },
    { label: "Too long", text: "x".repeat(601) },
    { label: " ", text: "Blank label" },
    "not an option",
    { label: "Second", text: "x".repeat(600) },
    { label: "Third", text: "Third" },
    { label: "Fourth", text: "Fourth" },
  ];
  const { suggestions } = await runCommand(
    workspace,
    {
      next: vi
        .fn()
        .mockResolvedValueOnce(
          turn("Done.", call("suggest_replies", { options })),
        ),
    },
    "Plan the launch",
  );
  expect(suggestions).toEqual([
    {
      label: expect.stringMatching(/^Long label x+…$/),
      text: "Move it to Acme",
    },
    { label: "Second", text: "x".repeat(600) },
    { label: "Third", text: "Third" },
  ]);
  expect(suggestions![0].label).toHaveLength(48);
});

it.each([
  { options: [] },
  { options: [{ label: "No text" }] },
  { options: "Create a project" },
  null,
])("ignores an unusable suggestion call: %j", async (input) => {
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn("", { id: "bad", name: "suggest_replies", input }),
    )
    .mockResolvedValueOnce(turn("Nothing to change."));
  expect(await runCommand(workspace, { next }, "Anything else?")).toEqual({
    summary: "Nothing to change.",
    needsClarification: false,
    changes: [],
  });
  expect(next.mock.calls[1][0].history[0].replies[0].isError).toBe(true);
});

it("accepts suggested replies once, as the last call, and drops outdated ones", async () => {
  const suggest = (text: string, id = text) =>
    call("suggest_replies", { options: [{ label: text, text }] }, id);
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn(
        "",
        suggest("Misplaced"),
        call("set_guidance", { text: "First" }),
        suggest("Outdated"),
      ),
    )
    .mockResolvedValueOnce(
      turn("", call("set_guidance", { text: "Second" }), suggest("Kept")),
    )
    .mockResolvedValueOnce(turn("", suggest("Repeated")))
    .mockResolvedValueOnce(turn("Updated guidance."));
  const result = await runCommand(workspace, { next }, "Update guidance");
  expect(result.suggestions).toEqual([{ label: "Kept", text: "Kept" }]);
  expect(
    next.mock.calls[3][0].history.map(
      ({ replies }: { replies: { isError: boolean }[] }) =>
        replies.map(({ isError }) => isError),
    ),
  ).toEqual([[true, false, false], [false, false], [true]]);
});

it("drops suggested replies when clarification stops a command after changes", async () => {
  const next = vi
    .fn()
    .mockResolvedValueOnce(turn("", call("add_item", { title: "Create logo" })))
    .mockResolvedValueOnce(
      turn("", call("suggest_replies", { options: [heedReply] })),
    )
    .mockResolvedValueOnce(
      turn(
        "",
        call("request_clarification", { question: "Which project is it for?" }),
      ),
    );
  const result = await runCommand(workspace, { next }, "Heed: Create logo");
  expect(next).toHaveBeenCalledTimes(3);
  // The earlier offer was accepted.
  expect(next.mock.calls[2][0].history[1].replies[0]).toMatchObject({
    content: JSON.stringify({ ok: true }),
    isError: false,
  });
  expect(result).toEqual({
    summary:
      "The command made changes before asking for clarification. Review those changes before continuing.",
    needsClarification: false,
    changes: [{ type: "item", id: expect.any(String) }],
  });
});

it("drops a suggestion that repeats the user's request", async () => {
  const next = vi.fn().mockResolvedValueOnce(
    turn(
      "Moved Create logo to Heed.",
      call("suggest_replies", {
        options: [
          {
            ...heedReply,
            text: 'create project Heed and move "Create logo" there.',
          },
          { label: heedReply.text, text: "Create it" },
          { label: "Schedule it", text: "Move “Create logo” to today" },
        ],
      }),
    ),
  );
  const result = await runCommand(
    workspace,
    { next },
    heedReply.text,
    undefined,
    {
      previous: [{ text: "Heed: Create logo", summary: "Added.", changes: [] }],
    },
  );
  expect(result.suggestions).toEqual([
    { label: "Schedule it", text: "Move “Create logo” to today" },
  ]);
  const { system } = next.mock.calls[0][0];
  expect(system).toContain("Never suggest anything the user just asked for");
  // A literal example chip gets copied into later replies.
  expect(system).not.toContain(heedReply.label);
});

it("keeps suggest_replies outside the tool-call budget", async () => {
  const writes = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      call("set_guidance", { text: `Guidance ${i}` }, `write-${i}`),
    );
  const suggest = call("suggest_replies", { options: [heedReply] });
  const within = await runCommand(
    workspace,
    {
      next: vi
        .fn()
        .mockResolvedValueOnce(
          turn("", ...writes(MAX_COMMAND_TOOL_CALLS), suggest),
        )
        .mockResolvedValueOnce(turn("Updated guidance.")),
    },
    "Update guidance",
  );
  expect(within).toMatchObject({
    summary: "Updated guidance.",
    suggestions: [heedReply],
  });
  const over = await runCommand(
    workspace,
    {
      next: vi
        .fn()
        .mockResolvedValueOnce(
          turn("", ...writes(MAX_COMMAND_TOOL_CALLS + 1), suggest),
        ),
    },
    "Update guidance",
  );
  expect(over.summary).toBe(
    `Made ${MAX_COMMAND_TOOL_CALLS} changes before reaching the step limit. Ask again to finish.`,
  );
  expect(over.suggestions).toBeUndefined();
}, 30_000);

it("proposes a not-wanted rule with the command model, or the title without one", async () => {
  run.mockResolvedValueOnce({
    response: '"Vehicle research write-ups (Fahrzeugrecherche)."',
  });
  const body = JSON.stringify({
    title: "Fahrzeugrecherche dokumentieren",
    note: "Modelle vergleichen",
    project: "Garage",
  });
  const proposed = await post("/api/unwanted-rules/propose", body);
  expect(proposed.status).toBe(200);
  expect(await proposed.json()).toEqual({
    text: "Vehicle research write-ups (Fahrzeugrecherche)",
    source: "model",
  });
  const [, input] = run.mock.calls[0];
  expect(input.messages[0].content).toContain("general enough");
  expect(input.messages[1].content).toContain(
    "Fahrzeugrecherche dokumentieren",
  );

  const fallback = await post("/api/unwanted-rules/propose", body, {
    ...bindings,
    WORKERS_AI_COMMAND_MODEL: undefined,
  } as unknown as typeof bindings);
  expect(await fallback.json()).toEqual({
    text: "Fahrzeugrecherche dokumentieren",
    source: "title",
  });
  expect(
    (await post("/api/unwanted-rules/propose", JSON.stringify({}))).status,
  ).toBe(400);
});

it.each([true, false])(
  "returns both candidates for project-only clarification choices (explicit IDs: %s)",
  async (explicit) => {
    const { fx, game } = await addPlanItems();
    const next = vi.fn().mockResolvedValueOnce(
      turn(
        "",
        call("request_clarification", {
          question: "Which one should move to Wednesday?",
          options: ["Goforex", "Trading Game", "Both"],
          ...(explicit && {
            candidate_item_ids: [
              fx.item_id,
              "missing",
              game.item_id,
              fx.item_id,
            ],
          }),
        }),
      ),
    );
    const result = await runCommand(
      workspace,
      { next },
      "snooze client repo until Wednesday",
    );
    expect(result.needsClarification).toBe(true);
    expect(result.changes).toEqual([]);
    expect(result.mentions?.sort()).toEqual([fx.item_id, game.item_id].sort());
  },
);

it("keeps numbers in names but not internal priority scores", async () => {
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn("Moved Campaign (8) and set its priority to high (8)."),
    );
  const result = await runCommand(workspace, { next }, "Change the campaign");
  expect(result.summary).toBe("Moved Campaign (8) and gave it high priority.");
});

it("proposes groupings for explicit confirmation without executing a model write", async () => {
  const { id } = await workspace.createProject({ name: "Project" });
  const next = vi
    .fn()
    .mockResolvedValueOnce(
      turn("", call("propose_areas", { rows: [{ id, area: "Study" }] })),
    )
    .mockResolvedValueOnce(
      turn("", call("create_project", { name: "Unsafe" })),
    );
  const ask = () =>
    runCommand(workspace, { next }, "group my projects into Work and Study");
  expect(await ask()).toMatchObject({
    changes: [],
    suggestions: [
      {
        label: "Confirm",
        areas: { rows: [{ id, before: null, after: "Study" }] },
      },
    ],
  });
  expect(await ask()).toMatchObject({ changes: [] });
  expect((await workspace.listProjects()).map((p) => p.area)).toEqual([
    null,
    null,
  ]);
});
