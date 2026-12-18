import { AreaChangesSchema } from "./areas.js";
import { ShortcutChangeSchema } from "./shortcuts.js";
import { z } from "zod";
import {
  AddItemSchema,
  AnswerHandoffSchema,
  FlagHandoffSchema,
  ItemIdSchema,
  ReopenItemSchema,
  ReportProgressSchema,
  SetDependencySchema,
  SetStatusBodySchema,
  UpdateItemSchema,
} from "./item-operations.js";
import type { ItemOperationResult } from "./item-operations.js";
import { JudgeFeedbackDetailSchema } from "./judge.js";
import {
  AddUnwantedRuleSchema,
  UnwantedRuleIdSchema,
  UpdateUnwantedRuleSchema,
} from "./unwanted.js";
import {
  DismissSuggestionsSchema,
  SetAddPolicySchema,
  SuggestionIdSchema,
} from "./suggestions.js";
import {
  GuidanceBodySchema,
  ResetWorkspaceBodySchema,
  TimezoneBodySchema,
} from "./human-api.js";
import {
  CreateProjectSchema,
  CreateTokenSchema,
  UpdateProjectSchema,
} from "./workspace.js";
import type {
  Dependency,
  Event,
  Item,
  Project,
  Settings,
  TokenMetadata,
} from "./workspace.js";

export const SocketRequestIdSchema = z.string().min(1).max(128);
export const WORKSPACE_RESET_CLOSE_CODE = 4000;
const resourceId = z.string().min(1);

const projectIdField = { project_id: resourceId };
/**
 * Moves a project in the sector order: one place up or down, directly before
 * or after another visible project, or to a 0-based index among the visible
 * projects other than Inbox (an index past the end places it last).
 */
export const MoveProjectSchema = z.union([
  z.strictObject({ ...projectIdField, direction: z.enum(["up", "down"]) }),
  z.strictObject({ ...projectIdField, before: resourceId }),
  z.strictObject({ ...projectIdField, after: resourceId }),
  z.strictObject({ ...projectIdField, index: z.int().min(0) }),
]);
export type MoveProjectInput = z.infer<typeof MoveProjectSchema>;

function mutation<Type extends string, Input extends z.ZodType>(
  type: Type,
  input: Input,
) {
  return z.strictObject({
    type: z.literal(type),
    requestId: SocketRequestIdSchema,
    input,
  });
}

export type CreatedToken = TokenMetadata & { token: string };

// Reordering, rescheduling and positioning use the same fields as HTTP item edits.
export const SocketRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("GET_SNAPSHOT") }),
  mutation("ADD_ITEM", AddItemSchema),
  mutation("UNDO_COMMAND", z.strictObject({ id: z.uuid() })),
  mutation("DELETE_ITEM", ItemIdSchema),
  mutation("REOPEN_ITEM", ReopenItemSchema),
  // Reverts a human's own finish from the last few minutes; not a reopen.
  mutation("UNDO_FINISH", ItemIdSchema),
  mutation("FLAG_HANDOFF", FlagHandoffSchema.omit({ notify: true })),
  mutation("CLEAR_HANDOFF", ItemIdSchema),
  // Sets a blocked item back to queued (or active with a fresh heartbeat).
  mutation("UNBLOCK_ITEM", ItemIdSchema),
  mutation("ANSWER_HANDOFF", AnswerHandoffSchema),
  mutation(
    "JUDGE_FEEDBACK",
    ItemIdSchema.extend(JudgeFeedbackDetailSchema.shape),
  ),
  mutation("SET_DEPENDENCY", SetDependencySchema),
  mutation(
    "SET_NOTE",
    ItemIdSchema.extend({ note: ReportProgressSchema.shape.note.unwrap() }),
  ),
  mutation("CREATE_PROJECT", CreateProjectSchema),
  mutation("SET_AREAS", AreaChangesSchema),
  mutation("MOVE_PROJECT", MoveProjectSchema),
  mutation("DELETE_PROJECT", z.strictObject({ project_id: resourceId })),
  mutation("SET_TIMEZONE", TimezoneBodySchema),
  mutation("CREATE_TOKEN", CreateTokenSchema),
  mutation("REVOKE_TOKEN", z.strictObject({ token_id: resourceId })),
  mutation("RESET_WORKSPACE", ResetWorkspaceBodySchema),
  mutation("REVOKE_CONNECTED_APP", z.strictObject({ grant_id: resourceId })),
  mutation("ADD_UNWANTED_RULE", AddUnwantedRuleSchema),
  mutation("UPDATE_UNWANTED_RULE", UpdateUnwantedRuleSchema),
  mutation("REMOVE_UNWANTED_RULE", UnwantedRuleIdSchema),
  // "Keep" on an item marked as possibly unwanted clears the marker.
  mutation("KEEP_ITEM", ItemIdSchema),
  // "Delete · not wanted" deletes the item and counts it towards its rule.
  mutation("DELETE_UNWANTED_ITEM", ItemIdSchema),
  // How agents' new items are taken: a token's or the workspace default.
  mutation("SET_ADD_POLICY", SetAddPolicySchema),
  // Adds a suggested item exactly as the agent asked, with the agent as creator.
  mutation("ACCEPT_SUGGESTION", SuggestionIdSchema),
  mutation("DISMISS_SUGGESTIONS", DismissSuggestionsSchema),
  z.strictObject({
    type: z.literal("UPDATE_ITEM"),
    requestId: SocketRequestIdSchema,
    input: UpdateItemSchema,
  }),
  z.strictObject({
    type: z.literal("SET_STATUS"),
    requestId: SocketRequestIdSchema,
    input: SetStatusBodySchema.extend(ItemIdSchema.shape),
  }),
  z.strictObject({
    type: z.literal("REORDER_ITEMS"),
    requestId: SocketRequestIdSchema,
    input: z.array(ItemIdSchema.extend({ sort_key: z.number() })).min(1),
  }),
  z.strictObject({
    type: z.literal("UPDATE_PROJECT"),
    requestId: SocketRequestIdSchema,
    project_id: z.string().min(1),
    input: UpdateProjectSchema,
  }),
  z.strictObject({
    type: z.literal("INITIALIZE_TIMEZONE"),
    requestId: SocketRequestIdSchema,
    input: TimezoneBodySchema,
  }),
  z.strictObject({
    type: z.literal("SET_SHORTCUTS"),
    requestId: SocketRequestIdSchema,
    input: ShortcutChangeSchema,
  }),
  z.strictObject({
    type: z.literal("SET_GUIDANCE"),
    requestId: SocketRequestIdSchema,
    input: GuidanceBodySchema,
  }),
]);

export type SocketRequest = z.infer<typeof SocketRequestSchema>;
type Mutation = Exclude<SocketRequest, { type: "GET_SNAPSHOT" }>;
export type WorkspaceMutation = {
  [Type in Mutation["type"]]: Omit<
    Extract<Mutation, { type: Type }>,
    "requestId"
  >;
}[Mutation["type"]];

export type ChildCounts = { done: number; total: number };
export type CanvasItem = Item & { progress: ChildCounts };

interface CanvasSnapshot {
  projects: Project[];
  items: CanvasItem[];
  dependencies: Dependency[];
}

export type WorkspaceMessage =
  | ({
      type: "SNAPSHOT";
      settings: Settings;
      timezoneConfigured: boolean;
    } & CanvasSnapshot)
  // Clients retaining an item should keep the newest last_heartbeat_at they have seen.
  | { type: "ITEM_UPSERT"; item: CanvasItem }
  | { type: "ITEM_REMOVE"; item_id: string }
  | { type: "ATTACHMENTS_CHANGED"; item_id: string }
  | { type: "PROJECT_UPSERT"; project: Project }
  | { type: "PROJECT_REMOVE"; project_id: string }
  | { type: "DEPENDENCY_ADD" | "DEPENDENCY_REMOVE"; dependency: Dependency }
  | { type: "SETTINGS_UPDATE"; settings: Settings }
  | { type: "EVENT_APPEND"; event: Event }
  | {
      type: "ACK";
      requestId: string;
      createdToken?: CreatedToken;
      item_id?: string;
      project_id?: string;
      rule_id?: string;
      ignored_fields?: ItemOperationResult["ignored_fields"];
      unblocked?: ItemOperationResult["unblocked"];
    }
  | {
      type: "ERROR";
      requestId: string | null;
      error: { code: string; message: string; limit?: string; reason?: string };
    };

// Sequence numbers are consecutive per connection, including replies and snapshots.
// The runtime-managed text ping/pong keepalive is outside the JSON protocol.
export type SocketMessage = WorkspaceMessage & { seq: number };
