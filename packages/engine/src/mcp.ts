import {
  createMcpHandler,
  isLegacyRequest,
  Server,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  attachmentFileLimit,
  attachmentFileTooLarge,
} from "./attachment-limits.js";
import { attachFile, AttachFileSchema } from "./attachment-mcp.js";
import type { AttachmentMcpContext } from "./attachment-mcp.js";
import {
  addPolicySentence,
  AddItemSchema,
  MAX_SUGGESTION_REASON,
  AnswerHandoffSchema,
  CanvasQuerySchema,
  FlagHandoffSchema,
  MAX_CANVAS_ITEMS,
  ReopenItemSchema,
  ReportProgressSchema,
  SetDependencySchema,
  ShortcutCommandSchema,
  SetGuidanceSchema,
  LinkedUpdateItemSchema,
  UpdateItemsSchema,
  unwantedRulesSentence,
} from "@heedwork/core";
import type { Actor, ItemOperationResult } from "@heedwork/core";
import { backlogged, screenAgentAdd } from "./unwanted-check.js";
import type { UnwantedCheckCallback } from "./unwanted-check.js";
import { addItemWithLimit, SteerScopeError } from "./workspace.js";
import type { Workspace } from "./workspace.js";
import { checkLimit, LimitError, OpenPushAllowance } from "./seams.js";
import type { LimitAction, Limits } from "./seams.js";
import { mcpChallenge } from "./oauth.js";
import { mcpJsonBytes } from "./mcp-usage.js";
import type { McpToolUsage } from "./mcp-usage.js";
import { workspaceTools } from "./workspace-tools.js";
import type { JudgingInput } from "./judge.js";

const instructions =
  "Heed is the user's live view of everything they and their agents are working on. It only stays accurate if you report to it. Whenever you do work for the user: find or create the matching item, mark it active when you start, report after each meaningful step, and mark it done, blocked or flagged for handoff when you stop. Heed does not assign work — never pick up items from it on your own initiative. Use list_projects for project IDs, list_items with filters for matching work, and get_item for detail. Don't start an item that is waiting on open prerequisites (waiting_on); when you finish one, check unblocked for the items it made ready. If work is waiting on another Heed item, use set_dependency or report blocked with blocked_by_id, never a bare blocked; a bare blocked is only for external problems, and its note must say what is blocking. The user's current guidance follows; it decides where items go, how important they are and when the user may be interrupted. Follow it over your own judgement.";

const defaultGuidance =
  "Put new items in the backlog at priority 5. Notify the user only when you cannot continue at all.";

const MAX_TOOL_RESULT_BYTES = 128 * 1024;

type Agent = Extract<Actor, { kind: "agent" }>;
type McpWorkspace = Pick<
  Workspace,
  | "getMcpCanvas"
  | "getGuidance"
  | "getShortcuts"
  | "updateShortcut"
  | "addItem"
  | "updateExistingItem"
  | "reportProgress"
  | "updateItem"
  | "updateItems"
  | "setDependency"
  | "flagHandoff"
  | "answerHandoff"
  | "reopenItem"
  | "setGuidance"
  | "runWorkspaceTool"
  | "screenUnwantedAdd"
  | "recordUnwantedBlock"
  | "listUnwantedRules"
  | "effectiveAddPolicy"
  | "agentAddDecision"
  | "suggestItem"
  | "ignoredAdd"
  | "reserveAttachment"
  | "beginAttachment"
  | "finishAttachment"
  | "abandonAttachment"
>;

type McpContext = {
  workspaceId: string;
  limits: Limits;
  recordWrite: (operation: string) => void;
  recordToolUsage?: (usage: McpToolUsage) => void;
  recordJudgingInput: (input: JudgingInput) => void;
  /** Asks the decision model about an agent's add; absent when the host has none. */
  checkUnwanted?: UnwantedCheckCallback;
  oauth: boolean;
  attachments?: AttachmentMcpContext;
};

const McpAddItemSchema = AddItemSchema.extend({
  user_requested: z
    .boolean()
    .optional()
    .describe(
      "Only for the user's in-app assistant: true when the user explicitly asked for this item in the conversation. Ignored for other callers.",
    ),
  reason: z
    .string()
    .transform((value) => value.trim().slice(0, MAX_SUGGESTION_REASON))
    .optional()
    .describe(
      `One short line (at most ${MAX_SUGGESTION_REASON} characters) on why the user needs this item. Shown to the user when the add becomes a suggestion.`,
    ),
});

export type McpLimitCheck = (
  action: LimitAction,
) => Promise<{ ok: true; pushCap?: number } | { ok: false; reason: string }>;

export function mcpLimits(check: McpLimitCheck): Limits {
  return {
    async check(_workspaceId, action) {
      const decision = await check(action);
      return decision.ok && decision.pushCap !== undefined
        ? new OpenPushAllowance(decision.pushCap)
        : decision;
    },
  };
}

function defineTool<T>(
  name: string,
  description: string,
  schema: z.ZodObject<z.ZodRawShape> & z.ZodType<T>,
  run: (
    workspace: McpWorkspace,
    actor: Agent,
    input: T,
    context: McpContext & { pushCap: number | null },
  ) => Promise<Record<string, unknown>>,
  limit?: (input: T) => LimitAction | undefined,
) {
  const inputSchema = z.toJSONSchema(schema, { io: "input" });
  const definition: Tool = {
    name,
    description,
    inputSchema: inputSchema as Tool["inputSchema"],
  };
  return {
    definition,
    async call(
      workspace: McpWorkspace,
      actor: Agent,
      args: unknown,
      context: McpContext,
    ) {
      const input = schema.safeParse(args ?? {});
      if (!input.success) {
        const { code, path, message } = input.error.issues[0];
        if (
          name === "attach_file" &&
          context.attachments &&
          code === "too_big" &&
          path.length === 1 &&
          path[0] === "bytes"
        ) {
          throw new Error(
            attachmentFileTooLarge(
              attachmentFileLimit(context.attachments.allowance),
            ),
          );
        }
        throw new Error(
          path.length ? `${path.join(".")}: ${message}` : message,
        );
      }
      const action = limit?.(input.data);
      const decision =
        action &&
        (await checkLimit(context.limits, context.workspaceId, action));
      const pushCap =
        decision instanceof OpenPushAllowance ? decision.cap : null;
      const result = await run(workspace, actor, input.data, {
        ...context,
        pushCap,
      });
      if (!readTools.has(name)) context.recordWrite(name);
      return result;
    },
  };
}

function itemResult({
  item_id,
  ignored_fields,
  guidance_updated_at,
  handoff_answer,
  handoff_note,
  unblocked,
  unblocked_count,
  status,
}: ItemOperationResult) {
  return {
    item_id,
    ...(status && { status }),
    ...(unblocked && { unblocked }),
    ...(unblocked_count !== undefined && { unblocked_count }),
    ignored_fields,
    guidance_updated_at,
    ...(handoff_answer !== undefined && { handoff_answer, handoff_note }),
  };
}

const readTools = new Set([
  "get_shortcuts",
  "get_canvas",
  ...workspaceTools.filter(({ read }) => read).map(({ name }) => name),
]);
// Hidden from report-scope callers, which the Workspace would refuse.
const steerTools = new Set([
  "get_shortcuts",
  "update_shortcut",
  "answer_handoff",
  ...workspaceTools.filter(({ steer }) => steer).map(({ name }) => name),
]);

const attachmentTool = defineTool(
  "attach_file",
  "Attach a report file or screenshot to existing work. Send only files the user authorized. Provide a small inline base64 file or use the returned one-time upload instructions; never attach build artifacts or logs unless asked.",
  AttachFileSchema,
  async (workspace, actor, input, context) => {
    if (!context.attachments)
      throw new Error("Attachments are not configured.");
    return attachFile(workspace, actor, input, context.attachments);
  },
);

const tools = [
  defineTool(
    "get_canvas",
    `Read current guidance or a broad canvas overview (includes projects with nullable area). Prefer list_projects and filtered list_items to find item IDs; use get_item for detail and the full links (the canvas shows counts only). Filter by project, parent or title to find matching work and avoid duplicates. Use parent_id: null to find top-level items. waiting_on lists an item's open prerequisites; ready marks one whose prerequisites just finished. Include completed items when looking up past work. The default limit is 50 and the maximum is ${MAX_CANVAS_ITEMS}. Re-read the current guidance here when guidance_updated_at changes. Use Heed to report on work the user assigned.`,
    CanvasQuerySchema,
    async (workspace, actor, input, context) => {
      const policy = await workspace.effectiveAddPolicy(actor);
      return {
        // The caller's add policy comes first, in one sentence.
        add_policy: policy,
        adding_items: addPolicySentence(policy),
        ...(await workspace.getMcpCanvas(input, Boolean(context.attachments))),
      };
    },
  ),
  defineTool(
    "add_item",
    'Add work to the user\'s view. Use it when you start something that has no item yet, when you split a task into parts (pass parent_id), or when you discover follow-up work that should not be forgotten (leave it in the backlog). Look up matching work with list_items first to avoid duplicates, and pass external_key (PR URL or repo#branch) so retries update the same item. project takes a project name or ID; call create_project first if it does not exist. Supply a short_title of up to 24 characters for the radar when the title is longer than 24 characters. When the work has a clear finish line, pass acceptance: up to eight short, checkable "done when" statements. Never add the kinds of items listed in not_wanted; an add the user does not want is refused, and must not be retried or rephrased. Pass reason: one short line on why the user needs the item. Depending on the user\'s add policy (adding_items in get_canvas), a new item may be queued as a suggestion for the user\'s approval (added: false, suggested: true) or not taken (status: "rejected_by_policy"). These are not errors: follow the instruction in the reply, and never retry, rephrase or re-attach the item. Updates to existing items always work.',
    McpAddItemSchema,
    async (
      workspace,
      actor,
      { user_requested, reason, ...input },
      { limits, workspaceId, checkUnwanted },
    ) => {
      // An existing external_key updates its item; only new items are checked.
      const updated = input.external_key
        ? await workspace.updateExistingItem(actor, input)
        : null;
      if (updated) return itemResult(updated);
      const decision = await workspace.agentAddDecision(
        actor,
        input,
        user_requested,
      );
      // Never an MCP error: agents retry and work around errors.
      if (decision.action === "ignore") return workspace.ignoredAdd();
      const mark = await screenAgentAdd(workspace, actor, input, {
        userRequested: user_requested,
        check: checkUnwanted,
      });
      if (decision.action === "suggest")
        return workspace.suggestItem(
          actor,
          mark ? backlogged(input) : input,
          reason,
        );
      return itemResult(
        await addItemWithLimit(
          () => workspace,
          actor,
          mark ? backlogged(input) : input,
          limits,
          workspaceId,
          mark,
        ),
      );
    },
  ),
  defineTool(
    "report_progress",
    'Tell the user what you are working on. Call this (1) when you start work, with status "active"; (2) after each meaningful step, or at least every 10 minutes during long work, with a one-line note, and attach the PR or preview in links as soon as it opens; (3) when you finish, with status "done", the PR or issue in links, and as evidence the actual output that shows the item\'s acceptance criteria are met (test summary, CI result), copied rather than paraphrased; (4) when you cannot continue, with status "blocked" and a note that says what is blocking. If the work is waiting on another Heed item, never report a bare blocked: pass that item as blocked_by_id (or use set_dependency, and the item shows as Waiting), so the block clears itself when that item is done, cancelled or deleted. A bare blocked is only for external problems. If no item exists for the work yet, call add_item first. Always pass a stable agent_name. Use link_url only when matching an existing item by its exact attached URL.',
    ReportProgressSchema,
    async (workspace, actor, input, context) => {
      const result = await workspace.reportProgress(actor, input);
      if (result.judgingInput) context.recordJudgingInput(result.judgingInput);
      return itemResult(result);
    },
  ),
  defineTool(
    "update_item",
    "Use when the details or placement of an existing item change. Use item_id or an exact link_url. Attach a PR or preview in links when opened; an existing URL keeps its place and updates its supplied label. Pass only the fields you intend to edit and follow the user's guidance for placement. When renaming to a title longer than 24 characters, supply a short_title of up to 24 characters for the radar. Check ignored_fields for edits the user's locks prevented. project takes a project name or ID. kept_on (YYYY-MM-DD, or null) records the user's 'Keep today' in the rolled-over review and does not change the schedule. Changing project, visibility, sort order, layout position, field locks or kept_on requires a steer token.",
    LinkedUpdateItemSchema,
    async (workspace, actor, input) =>
      itemResult(await workspace.updateItem(actor, input)),
  ),
  defineTool(
    "update_items",
    "Apply the same change to up to 50 items at once, for example moving several items to one project or rescheduling them together. Pass each item ID once; moving an item also moves its children, so list only the top items. changes takes project, parent_id, status, priority, scheduled_on, tags and hidden. Changing project or visibility requires a steer token. Check each result for ignored_fields (edits the user's locks prevented) and error, and not_found for unknown IDs.",
    UpdateItemsSchema,
    async (workspace, actor, input, context) => {
      const { judgingInputs, ...result } = await workspace.updateItems(
        actor,
        input,
      );
      for (const judgingInput of judgingInputs ?? [])
        context.recordJudgingInput(judgingInput);
      return result;
    },
  ),
  defineTool(
    "set_dependency",
    "Add a dependency when an item must wait for another Heed item. Pass the waiting item as item_id and its prerequisite as blocked_by_id. The item then shows as Waiting, so do not also report it blocked; use this (or report_progress with blocked_by_id), never a bare blocked status, for work that waits on another item. Remove the edge when the prerequisite no longer applies.",
    SetDependencySchema,
    async (workspace, actor, input) => {
      const result = await workspace.setDependency(actor, input);
      return { ...itemResult(result), dependency: result.dependency };
    },
  ),
  defineTool(
    "flag_handoff",
    "Use when the user must decide or provide something before the work can continue or be trusted: a decision, a review, a credential, a manual step. Say exactly what you need in the note, phrased so it can be answered in one line. When there are obvious answers, pass up to four as options. The user's reply comes back as handoff_answer on your next report_progress for the item; while you wait, report on it no more than once a minute. Set notify to true only if the user's guidance says this kind of thing is worth interrupting them for; a notification reaches their phone immediately. When in doubt, flag without notifying.",
    FlagHandoffSchema,
    async (workspace, actor, input, { pushCap }) => {
      const result = await workspace.flagHandoff(actor, input, pushCap);
      const { notification } = result;
      return {
        ...itemResult(result),
        ...(notification && { notification }),
        ...(notification === "rate_limited" && {
          message:
            "Handoff flagged. No push sent because this token reached its hourly push limit.",
        }),
      };
    },
    (input) => (input.notify === true ? "push" : undefined),
  ),
  defineTool(
    "answer_handoff",
    "Record the user's reply to an open handoff. Only call when the user provides the answer. This requires a steer token.",
    AnswerHandoffSchema,
    async (workspace, actor, input) =>
      itemResult(await workspace.answerHandoff(actor, input)),
  ),
  defineTool(
    "reopen_item",
    "Use when a regression or follow-up brings a done or cancelled item back into scope. Find the original item with list_items and include_done, then give a short reason for reopening it.",
    ReopenItemSchema,
    async (workspace, actor, input) =>
      itemResult(await workspace.reopenItem(actor, input)),
  ),
  defineTool(
    "get_shortcuts",
    "Read the user’s ordered free-text shortcuts. Requires a steer token.",
    z.strictObject({}),
    async (workspace, actor) => ({
      shortcuts: await workspace.getShortcuts(actor),
    }),
  ),
  defineTool(
    "update_shortcut",
    'Only when explicitly requested. Use save shortcut "label": command, edit shortcut "label": command, rename shortcut A to B, remove shortcut A, put A first, or move A after B. Never executes saved text. Requires a steer token.',
    ShortcutCommandSchema,
    async (workspace, actor, input) => ({
      shortcuts: await workspace.updateShortcut(actor, input),
    }),
  ),
  defineTool(
    "set_guidance",
    "Use only when the user explicitly changes their standing instructions for placement, priority or notifications. Send the full replacement text, keeping any guidance the user wants to retain. This requires a steer token.",
    SetGuidanceSchema,
    async (workspace, actor, { text }) => ({
      ...(await workspace.setGuidance(actor, text)),
    }),
  ),
  ...workspaceTools.map(({ name, description, schema, steer, limit }) =>
    defineTool(
      name,
      steer ? `${description} This requires a steer token.` : description,
      schema,
      (workspace, actor, input, context) =>
        workspace.runWorkspaceTool(
          actor,
          name,
          input,
          context.attachments?.origin,
        ),
      limit && (() => limit),
    ),
  ),
];

function toolResult(
  data: Record<string, unknown>,
  isError: boolean,
  measure: (bytes: number) => void,
): CallToolResult {
  let text = JSON.stringify(data);
  let bytes = mcpJsonBytes(text);
  if (bytes > MAX_TOOL_RESULT_BYTES) {
    data = {
      error:
        "Canvas result is too large. Narrow the filters or lower the limit.",
      guidance_updated_at: data.guidance_updated_at,
    };
    isError = true;
    text = JSON.stringify(data);
    bytes = mcpJsonBytes(text);
  }
  measure(bytes);
  return {
    content: [{ type: "text", text }],
    structuredContent: data,
    ...(isError && { isError }),
  };
}

class HeedMcpServer extends Server {
  constructor(
    private readonly workspace: McpWorkspace,
    private readonly actor: Agent,
  ) {
    super({ name: "heed", version: "0.1.0" }, { capabilities: { tools: {} } });
  }

  // Keep the SDK's version negotiation and read guidance only for discovery.
  protected override _wrapHandler(...args: Parameters<Server["_wrapHandler"]>) {
    const [method] = args;
    const handle = super._wrapHandler(...args);
    if (method !== "initialize" && method !== "server/discover") return handle;
    return async (...call: Parameters<typeof handle>) => {
      const result = await handle(...call);
      const { guidance } = await this.workspace.getGuidance();
      const unwanted = unwantedRulesSentence(
        await this.workspace.listUnwantedRules(),
      );
      const policy = addPolicySentence(
        await this.workspace.effectiveAddPolicy(this.actor),
      );
      return {
        ...result,
        // The caller's add policy comes first, in one sentence.
        instructions: `${policy}\n\n${instructions}\n\n${guidance || defaultGuidance}${unwanted ? `\n\n${unwanted}` : ""}`,
      };
    };
  }
}

function createServer(
  actor: Agent,
  workspace: McpWorkspace,
  context: McpContext,
  scopeDenied: () => void,
) {
  const server = new HeedMcpServer(workspace, actor);
  const available = context.attachments ? [...tools, attachmentTool] : tools;
  server.setRequestHandler("tools/list", () => ({
    tools: available
      .map(({ definition }) => definition)
      .filter(({ name }) => !steerTools.has(name) || actor.scope === "steer"),
  }));
  server.setRequestHandler("tools/call", async ({ params }) => {
    const tool = available.find(
      ({ definition }) => definition.name === params.name,
    );
    let outputBytes = 0;
    const finish = (data: Record<string, unknown>, isError = false) =>
      toolResult(data, isError, (bytes) => {
        outputBytes = bytes;
      });
    try {
      if (!tool)
        throw new Error(
          "Unknown tool. Call tools/list to see the available tools.",
        );
      return finish(
        await tool.call(workspace, actor, params.arguments, context),
      );
    } catch (error) {
      if (context.oauth && error instanceof SteerScopeError) scopeDenied();
      if (error instanceof LimitError)
        return finish(
          {
            error: `${error.action}: ${error.message}`.slice(0, 1_000),
            limit: error.action,
          },
          true,
        );
      let message =
        error instanceof Error ? error.message : "The operation failed.";
      if (message === "Item not found") {
        message =
          "Item not found. Call list_items to find an item ID, or add_item if the work has no item yet.";
      }
      const { guidance_updated_at } = await workspace.getGuidance();
      return finish(
        {
          error: message
            .replace("Use reopenItem", "Use reopen_item")
            .slice(0, 1_000),
          guidance_updated_at,
        },
        true,
      );
    } finally {
      try {
        context.recordToolUsage?.({
          // Unknown names are untrusted and may contain private content or
          // inflate cardinality. Registered names come from Heed itself.
          tool: tool?.definition.name ?? "unknown",
          inputBytes:
            (tool === attachmentTool
              ? context.attachments?.inline?.inputBytes
              : undefined) ??
            mcpJsonBytes(JSON.stringify(params.arguments ?? {})),
          outputBytes,
        });
      } catch {
        // Observability must never change a tool's result.
      }
    }
  });
  return server;
}

export async function handleMcp(
  request: Request,
  actor: Agent,
  workspace: McpWorkspace,
  context: McpContext,
) {
  let denied = false;
  const server = () =>
    createServer(actor, workspace, context, () => {
      denied = true;
    });
  const response = await dispatchMcp(request, server);
  if (!denied) return response;
  const headers = new Headers(response.headers);
  headers.set("WWW-Authenticate", mcpChallenge(request, true));
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: 403, headers });
}

async function dispatchMcp(request: Request, create: () => HeedMcpServer) {
  // The SDK's built-in compatibility fallback uses SSE for 2025 requests.
  if (!(await isLegacyRequest(request))) {
    const handler = createMcpHandler(create, {
      legacy: "reject",
      responseMode: "json",
      maxSubscriptions: 0,
    });
    return handler.fetch(request);
  }

  const server = create();
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}
