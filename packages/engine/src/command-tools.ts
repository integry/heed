import { z } from "zod";
import {
  AddItemSchema,
  AnswerHandoffSchema,
  COMMAND_SUGGESTION_LIMIT,
  CanvasQuerySchema,
  FlagHandoffSchema,
  ReopenItemSchema,
  ReportProgressSchema,
  SetDependencySchema,
  SetGuidanceSchema,
  sameReply,
  SUGGESTION_LABEL_LIMIT,
  SUGGESTION_TEXT_LIMIT,
  RadarBandSchema,
  AddPolicySchema,
  matchConnectionName,
  UpdateItemSchema,
  UpdateItemsSchema,
} from "@heedwork/core";
import type {
  Actor,
  CommandSuggestion,
  CommandZoom,
  ItemOperationResult,
  WorkspaceUser,
} from "@heedwork/core";
import type { Workspace } from "./workspace.js";
import { workspaceToolDefinitions, workspaceTools } from "./workspace-tools.js";

const commandActor = {
  kind: "command",
  scope: "steer",
} as const satisfies Actor;

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

function tool<T extends z.ZodType>(
  name: string,
  description: string,
  schema: T,
  run: (
    workspace: Workspace,
    args: z.output<T>,
    actor: typeof commandActor & { user?: WorkspaceUser },
    allowItemCreation: boolean,
  ) => unknown,
) {
  const parameters = z.toJSONSchema(schema, {
    io: "input",
  });
  delete parameters.$schema;
  return {
    definition: { name, description, parameters } satisfies ToolDefinition,
    execute(
      workspace: Workspace,
      args: unknown,
      user: WorkspaceUser | undefined,
      allowItemCreation: boolean,
    ) {
      const result = schema.safeParse(args);
      if (!result.success) {
        const { path, message } = result.error.issues[0];
        return { error: [path.join("."), message].filter(Boolean).join(": ") };
      }
      return run(
        workspace,
        result.data,
        { ...commandActor, user },
        allowItemCreation,
      );
    },
  };
}

function itemResult({
  item_id,
  guidance_updated_at,
  ignored_fields,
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
    guidance_updated_at,
    ...(ignored_fields.length > 0 && { ignored_fields }),
    ...(handoff_answer !== undefined && { handoff_answer, handoff_note }),
  };
}

const CANVAS_PAGE_SIZE = 40;

export function compactCanvas(
  canvas: ReturnType<Workspace["getCanvas"]>,
  limit = CANVAS_PAGE_SIZE,
  includeDetails = false,
) {
  const { items, ...guidance } = canvas;
  return {
    ...guidance,
    // A full page can conceal another match. Ask for more specific filters.
    items: items
      .slice(0, limit)
      .map(
        ({
          id,
          title,
          short_title,
          project,
          has_logo,
          status,
          parent_id,
          band,
          link_count,
          acceptance,
          handoff_answer,
          handoff_note,
          waiting_on,
          waiting_on_count,
          ready,
        }) => ({
          id,
          title,
          ...(short_title && { short_title }),
          project: project.slice(0, 120),
          has_logo,
          status,
          parent_id,
          band,
          ...(waiting_on && { waiting_on }),
          ...(waiting_on_count !== undefined && { waiting_on_count }),
          ...(ready && { ready }),
          link_count,
          ...(includeDetails && acceptance && { acceptance }),
          ...(includeDetails &&
            handoff_answer !== undefined && {
              handoff_answer,
              handoff_note,
            }),
        }),
      ),
    may_have_more: items.length > limit,
  };
}

export const commandTools = [
  tool(
    "get_canvas",
    "Find items by partial title (query), project name or ID, or parent ID. Set include_done for completed or cancelled items. Only link counts are listed; call get_item for complete links. A full result may hide other matches. Narrow the search or clarify before acting.",
    CanvasQuerySchema,
    (workspace, input) => {
      const limit = Math.min(input.limit, CANVAS_PAGE_SIZE);
      return compactCanvas(
        workspace.getCanvas({ ...input, limit: limit + 1 }),
        limit,
        true,
      );
    },
  ),
  tool(
    "add_item",
    "Add an item or child. project takes a project name or ID; create the project first if it does not exist. An existing external_key updates its item. Supply short_title (at most 24 characters) when the title is longer than 24 characters. Use acceptance for up to eight short, checkable completion criteria.",
    AddItemSchema,
    (workspace, input, actor, allowItemCreation) => {
      // Look up the external_key first so the reply says whether this call
      // created the item or updated an existing one.
      const updated = workspace.updateExistingItem(actor, input);
      if (updated) return { ...itemResult(updated), created: false };
      if (!allowItemCreation) return null;
      return { ...itemResult(workspace.addItem(actor, input)), created: true };
    },
  ),
  tool(
    "report_progress",
    "Change status, note, assignment or links for an item. Attach a PR or preview in links when opened. Match an existing item by link_url if its ID is unknown. Status may be active, blocked, done or cancelled. When an item waits on another item, pass that item as blocked_by_id with status blocked (or use set_dependency) instead of a bare blocked; a bare blocked needs a note saying what is blocking. To lift a block the user asks to clear, use unblock_item. When changing status to done, include evidence such as actual test or CI output if available.",
    ReportProgressSchema,
    (workspace, input, actor) =>
      itemResult(workspace.reportProgress(actor, input)),
  ),
  tool(
    "update_item",
    "Edit only the specified item fields. Use links to attach or update URLs, or remove_link with an exact label or URL. When renaming to a title longer than 24 characters, supply short_title (at most 24 characters). project takes a project name or ID. Use YYYY-MM-DD for scheduled_on; null clears the date. Pass hidden to hide or show an item.",
    UpdateItemSchema,
    (workspace, input, actor) => itemResult(workspace.updateItem(actor, input)),
  ),
  tool(
    "update_items",
    "Apply the same change to up to 50 items in one call, such as moving them to a project. Moving an item also moves its children, so list only the top items. Returns per-item results, ignored_fields and not_found IDs.",
    UpdateItemsSchema,
    (workspace, input, actor) => {
      const result = workspace.updateItems(actor, input);
      delete result.judgingInputs;
      return result;
    },
  ),
  tool(
    "set_dependency",
    "Add or remove a dependency. blocked_by_id is the prerequisite item. The waiting item shows as Waiting; do not also mark it blocked.",
    SetDependencySchema,
    (workspace, input, actor) => {
      const result = workspace.setDependency(actor, input);
      return { ...itemResult(result), dependency: result.dependency };
    },
  ),
  tool(
    "flag_handoff",
    "Flag an item for a human decision and record what is needed. Pass up to four short suggested replies as options. Only send a notification if requested or warranted by guidance.",
    FlagHandoffSchema,
    async (workspace, input, actor) =>
      itemResult(await workspace.flagHandoff(actor, input)),
  ),
  tool(
    "answer_handoff",
    "Send the user's reply to an open handoff on the specified item. Use the user's own answer and ask for clarification if the item or reply is unclear.",
    AnswerHandoffSchema,
    (workspace, input, actor) =>
      itemResult(workspace.answerHandoff(actor, input)),
  ),
  tool(
    "reopen_item",
    "Reopen a completed or cancelled item. Record the reason.",
    ReopenItemSchema,
    (workspace, input, actor) => itemResult(workspace.reopenItem(actor, input)),
  ),
  tool(
    "set_add_policy",
    'Set how an agent connection takes new items, only when the user asks ("Codex can only suggest new items", "let the deploy bot add freely", "ignore new items from ChatGPT"). agent is the token or connected app name; omit it to set the workspace default for every connection that follows it. policy: "free" adds new items directly, "suggest" queues them as suggestions for the user, "ignore" drops them, and "default" (agent only) makes the connection follow the workspace default. Updates to existing items always work. Name the exact connection and the new mode in your reply.',
    z.strictObject({
      agent: z.string().trim().min(1).max(200).optional(),
      policy: z.union([AddPolicySchema, z.literal("default")]),
    }),
    (workspace, { agent, policy }, actor) => {
      if (agent === undefined) {
        if (policy === "default")
          return { error: "Choose free, suggest or ignore for the workspace." };
        return workspace.setAddPolicy(actor, { policy });
      }
      const connections = workspace
        .addPolicyConnections()
        .map(({ id, label }) => ({ id, title: label }));
      const matches = matchConnectionName(agent, connections);
      if (matches.length !== 1)
        return {
          error: matches.length
            ? `"${agent}" matches ${matches.map(({ title }) => title).join(", ")}. Ask which one.`
            : `No agent connection is named "${agent}". Connections: ${connections.map(({ title }) => title).join(", ") || "none"}.`,
        };
      return workspace.setAddPolicy(actor, {
        token_id: matches[0].id,
        policy: policy === "default" ? null : policy,
      });
    },
  ),
  tool(
    "set_guidance",
    "Replace standing guidance when explicitly asked. Keep any guidance the user wants to retain.",
    SetGuidanceSchema,
    (workspace, { text }, actor) => workspace.setGuidance(actor, text),
  ),
  ...workspaceTools
    .map(({ name }, index) => ({
      definition: workspaceToolDefinitions[index] satisfies ToolDefinition,
      execute: (
        workspace: Workspace,
        args: unknown,
        user: WorkspaceUser | undefined,
      ) => workspace.runWorkspaceTool({ ...commandActor, user }, name, args),
    }))
    .filter(
      ({ definition }) =>
        !["set_project_area", "rename_area"].includes(definition.name),
    ),
];

const suggestRepliesParameters = z.toJSONSchema(
  z.strictObject({
    options: z
      .array(
        z.strictObject({
          label: z.string().min(1).max(SUGGESTION_LABEL_LIMIT),
          text: z.string().min(1).max(SUGGESTION_TEXT_LIMIT),
        }),
      )
      .min(1)
      .max(COMMAND_SUGGESTION_LIMIT),
  }),
  { io: "input" },
);
delete suggestRepliesParameters.$schema;

/** Handled by the command loop. It never reaches the workspace or MCP. */
export const suggestRepliesTool = {
  name: "suggest_replies",
  description:
    "Offer the user one to three follow-up replies as chips below your summary. label is what the chip shows; text is the complete message sent when it is tapped, naming its items and projects. Never offer what the user just asked for or what is already done. Call it at most once, as the last tool call, together with your one-line summary as text in the same reply.",
  parameters: suggestRepliesParameters,
} satisfies ToolDefinition;

const zoomRadarInput = z.strictObject({
  band: RadarBandSchema,
  project: z.string().trim().min(1).max(120).optional(),
});
const zoomRadarParameters = z.toJSONSchema(zoomRadarInput, { io: "input" });
delete zoomRadarParameters.$schema;

/** Handled by the command loop and the client. It changes only the view. */
export const zoomRadarTool = {
  name: "zoom_radar",
  description:
    "Zoom the user's radar into a time band, or with project (name or ID) into that project's part of the band. Use it only when the user asks to zoom or look there. It changes no items.",
  parameters: zoomRadarParameters,
} satisfies ToolDefinition;

/** Where a zoom_radar call points, or why it cannot. */
export async function radarZoom(
  input: unknown,
  listProjects: () => Promise<
    readonly { id: string; name: string; hidden: number }[]
  >,
): Promise<{ zoom: CommandZoom } | { error: string }> {
  const parsed = zoomRadarInput.safeParse(input);
  if (!parsed.success) return { error: "Choose a band and optional project." };
  const { band, project: wanted } = parsed.data;
  if (wanted === undefined) return { zoom: { band } };
  const name = wanted.toLowerCase();
  const matches = (await listProjects()).filter(
    (project) => project.id === wanted || project.name.toLowerCase() === name,
  );
  const project = matches.find(({ id }) => id === wanted) ?? matches[0];
  if (!project) return { error: "Project not found." };
  if (project.hidden)
    return { error: "This project is hidden. Show it first." };
  return { zoom: { band, project_id: project.id } };
}

const suggestRepliesInput = z.object({ options: z.array(z.unknown()) });
const replyText = z
  .string()
  .transform((value) => value.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1));
const suggestedReply = z.object({
  label: replyText.transform((label) =>
    label.length > SUGGESTION_LABEL_LIMIT
      ? // Never leave half of a surrogate pair before the ellipsis.
        `${label
          .slice(0, SUGGESTION_LABEL_LIMIT - 1)
          .replace(/[\ud800-\udbff]$/, "")
          .trimEnd()}…`
      : label,
  ),
  // Cutting a message could change its meaning, so long ones are rejected.
  text: replyText.pipe(z.string().max(SUGGESTION_TEXT_LIMIT)),
});

/** The usable options of a suggest_replies call, which may be none. */
export function suggestedReplies(
  input: unknown,
  request: string,
): CommandSuggestion[] {
  const parsed = suggestRepliesInput.safeParse(input);
  if (!parsed.success) return [];
  const options = new Map<string, CommandSuggestion>();
  for (const value of parsed.data.options) {
    const option = suggestedReply.safeParse(value);
    if (
      option.success &&
      !options.has(option.data.text) &&
      // What the user just asked for is not a next step.
      !sameReply(option.data.text, request) &&
      !sameReply(option.data.label, request)
    )
      options.set(option.data.text, option.data);
  }
  return [...options.values()].slice(0, COMMAND_SUGGESTION_LIMIT);
}
