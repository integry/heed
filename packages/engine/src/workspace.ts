import type { VapidKeys } from "@block65/webcrypto-web-push";
import { DurableObject } from "cloudflare:workers";
import { z, type ZodType } from "zod";
import {
  bandsFor,
  completionBand,
  dependencyPaths,
  isGhost,
  workspaceCalendar,
} from "@heedwork/core";
import type { CommandChange } from "@heedwork/core";
import { commandTools, compactCanvas } from "./command-tools.js";
import { workspaceTools } from "./workspace-tools.js";
import { listMcpItems, McpListItemsSchema } from "./mcp-canvas-queries.js";
import {
  dependencyFields,
  readPrerequisites,
  readUnblocked,
  unblockedFields,
} from "./workspace-dependencies.js";
import { HistoryQuerySchema } from "@heedwork/core";
import {
  AddUnwantedRuleSchema,
  exactUnwantedMatch,
  MAX_UNWANTED_RULES,
  readUnwantedMark,
  UnwantedRuleIdSchema,
  UNWANTED_RULES_IN_CONTEXT,
  UpdateUnwantedRuleSchema,
} from "@heedwork/core";
import type {
  AddUnwantedRuleInput,
  UnwantedCheckRequest,
  UnwantedMark,
  UnwantedRule,
} from "@heedwork/core";
import type { HistoryItem, HistoryPage, HistoryQuery } from "@heedwork/core";
import { JudgedDetailSchema } from "@heedwork/core";
import {
  MAX_TAG_SHAPES,
  nextProjectColor,
  projectColorRepairs,
  projectIdentity,
  resolveProjectColors,
  TagShapesSchema,
} from "@heedwork/core";
import type { ItemShape } from "@heedwork/core";
import type {
  JudgeAgreement,
  JudgedDetail,
  JudgeFeedbackDetail,
} from "@heedwork/core";
import type { JudgingInput } from "./judge.js";
import {
  ADD_POLICY_LABELS,
  DismissSuggestionsSchema,
  IGNORED_INSTRUCTION,
  MAX_AGENT_SUBITEMS_PER_DAY,
  MAX_PENDING_SUGGESTIONS,
  MAX_SUGGESTION_REASON,
  QUEUE_FULL_INSTRUCTION,
  SetAddPolicySchema,
  SUGGESTED_INSTRUCTION,
  SuggestionIdSchema,
} from "@heedwork/core";
import type { AddPolicy, SetAddPolicyInput, Suggestion } from "@heedwork/core";
import {
  countPendingSuggestions,
  findSameSuggestion,
  findSuggestion,
  insertSuggestion,
  listSuggestions,
  pruneSuggestions,
  tokenAddPolicy,
  workspaceAddPolicy,
} from "./suggestions.js";
import {
  ActorSchema,
  AddItemSchema,
  AnswerHandoffSchema,
  CanvasQuerySchema,
  FlagHandoffSchema,
  ItemIdSchema,
  ITEM_LINK_MIXED_EDIT_MESSAGE,
  LinkedUpdateItemSchema,
  LinkItemSelectorSchema,
  mergeItemLinks,
  readItemLinks,
  removeItemLink,
  LockableFieldSchema,
  MAX_CANVAS_ITEMS,
  ReopenItemSchema,
  ReportProgressSchema,
  SetDependencySchema,
  UpdateItemSchema,
  UpdateItemsSchema,
} from "@heedwork/core";
import type {
  Actor,
  AddItemInput,
  AnswerHandoffInput,
  DependencyOperationResult,
  FlagHandoffInput,
  HandoffOperationResult,
  ItemIdInput,
  LinkedUpdateItemInput,
  LinkItemSelectorInput,
  ItemOperationResult,
  ReopenItemInput,
  ReportProgressInput,
  SetDependencyInput,
  UpdateItemInput,
  UpdateItemsInput,
  BulkItemResult,
  BulkItemsOperationResult,
} from "@heedwork/core";
import {
  CreateProjectSchema,
  CreateTokenSchema,
  ShortcutChangeSchema,
  ShortcutCommandSchema,
  ShortcutListSchema,
  defaultShortcuts,
  shortcutEdit,
  type ShortcutList,
  GuidanceTextSchema,
  INBOX_PROJECT_ID,
  TimezoneSchema,
  UpdateProjectSchema,
  WorkspaceUserSchema,
} from "@heedwork/core";
import {
  AreaChangesSchema,
  areaKey,
  type AreaChanges,
  MoveProjectSchema,
  moveProjectOrder,
  SocketRequestIdSchema,
  SocketRequestSchema,
  WORKSPACE_RESET_CLOSE_CODE,
} from "@heedwork/core";
import type {
  ChildCounts,
  CreatedToken,
  WorkspaceMessage,
} from "@heedwork/core";
import { workspaceOperationError } from "./api-response.js";
import type {
  Dependency,
  Event,
  EventKind,
  Guidance,
  Item,
  Project,
  Scope,
  Setting,
  Settings,
  Status,
  Token,
  TokenMetadata,
  WorkspaceUser,
} from "@heedwork/core";
import {
  equalSecretHashes,
  hashSecret,
  isTokenSecret,
  newTokenSecret,
} from "./token-secrets.js";
import {
  preparePush,
  PushEndpointSchema,
  PushSubscriptionSchema,
  vapidKeys,
} from "./web-push.js";
import type {
  HandoffPush,
  PushEnv,
  PushSubscriptionInput,
} from "./web-push.js";
import { basicPushCap } from "./basic-limits.js";
import {
  migrateWorkspace,
  resetWorkspaceWithAttachments,
} from "./workspace-migrations.js";
import { readEvent, streamWorkspaceExport } from "./workspace-export.js";
import type { EventRow } from "./workspace-export.js";
import { OAuthStorage } from "./oauth-storage.js";
import type {
  OAuthAuthorization,
  OAuthClient,
  OAuthExchange,
} from "./oauth-storage.js";
import { AttachmentLedger } from "./attachment-ledger.js";
import type {
  AttachmentIntent,
  AttachmentSubject,
} from "./attachment-ledger.js";
import type {
  AttachmentAllowance,
  AttachmentLimitContext,
} from "./attachment-limits.js";
import { attachmentKey, r2Attachments } from "./attachment-storage.js";
import type { AttachmentStore } from "./attachment-storage.js";
import { attachmentInfo } from "./attachment-http.js";
import type { RasterSize } from "./attachment-raster.js";
import type { AttachmentMcpOptions } from "./attachment-mcp.js";
import { handleMcp, mcpLimits } from "./mcp.js";
import { McpUsage } from "./mcp-usage.js";
import type { McpLimitCheck } from "./mcp.js";
import type { UnwantedCheckCallback } from "./unwanted-check.js";
import {
  checkLimit,
  LimitError,
  noUsage,
  recordUsage,
  withItemCreateLimit,
} from "./seams.js";
import type { LimitAction, Limits, UsageSink } from "./seams.js";

type CanvasRow = Pick<
  Item,
  | "id"
  | "title"
  | "short_title"
  | "status"
  | "parent_id"
  | "agent_name"
  | "acceptance"
  | "handoff_answer"
  | "handoff_note"
  | "scheduled_on"
  | "time_at"
  | "completed_at"
> & { project: string; has_logo: 0 | 1; link_count: number };

/** A rule's block count is written at most once per this interval. */
const UNWANTED_BLOCK_WRITE_MS = 60_000;

export function getWorkspaceStub(
  env: { WORKSPACE: DurableObjectNamespace<Workspace> },
  workspaceId: string,
) {
  return env.WORKSPACE.getByName(workspaceId);
}

export function addItemWithLimit(
  workspace: () => Pick<
    Workspace | ReturnType<typeof getWorkspaceStub>,
    "addItem" | "updateExistingItem"
  >,
  actor: Actor,
  input: AddItemInput,
  limits: Limits,
  workspaceId: string,
  unwanted?: UnwantedMark,
) {
  return withItemCreateLimit(
    limits,
    workspaceId,
    () => workspace().addItem(actor, input, unwanted),
    input.external_key
      ? () => workspace().updateExistingItem(actor, input)
      : undefined,
  );
}

function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error(result.error.issues[0].message);
  return result.data;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_USE_INTERVAL_MS = 60 * 60 * 1000;
const TOKEN_METADATA_COLUMNS =
  "id, label, scope, default_project_id, last_used_at, created_at, add_policy";
const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
/** An unblocked item goes back to active only with a heartbeat this recent. */
const UNBLOCK_ACTIVE_MS = 60 * 60 * 1000;
const DEPTH_ERROR =
  "Items cannot exceed depth 3. Attach to the parent of the proposed parent instead.";
const STEER_FIELDS = [
  "project",
  "hidden",
  "sort_key",
  "layout_pos",
  "unlock",
  "kept_on",
] as const;
const MOVE_FIELDS = ["scheduled_on", "project_id", "parent_id"] as const;

type ItemPatch = Partial<Omit<Item, "id" | "created_at" | "updated_at">>;
type ItemEdit = Partial<AddItemInput & UpdateItemInput>;
export type WorkspaceEnv = PushEnv & { ATTACHMENTS?: R2Bucket };
type HumanActor = Extract<Actor, { kind: "human" }>;
const UNDO_FINISH_WINDOW_MS = 10 * 60 * 1000;

const SOCKET_CREATE_LIMITS: Partial<
  Record<z.output<typeof SocketRequestSchema>["type"], LimitAction>
> = {
  CREATE_PROJECT: "project.create",
  CREATE_TOKEN: "token.create",
};

const SOCKET_USER_HEADER = "X-Heed-Workspace-User";
const SOCKET_ROLE_HEADER = "X-Heed-Workspace-Role";

type SocketAttachment = { seq: number; user?: WorkspaceUser; owner?: boolean };

export function socketUpgrade(
  request: Request,
  user: WorkspaceUser,
  role: string,
) {
  // The namespace is private. Always replace the identity header on the Worker ingress.
  const headers = new Headers(request.headers);
  headers.set(SOCKET_USER_HEADER, encodeURIComponent(JSON.stringify(user)));
  headers.set(SOCKET_ROLE_HEADER, role);
  return new Request(request, { headers });
}

type PushRow = { endpoint: string; keys: string };
type ItemChange =
  { before?: Item; after: Item } | { before: Item; after?: undefined };
type CommandItemUndo = { id: string; before: ItemPatch; after: ItemPatch };
type CommandUndo =
  | { type: "items"; root: string; rows: CommandItemUndo[] }
  | {
      type: "project";
      id: string;
      before: Project["hidden"];
      after: Project["hidden"];
    }
  | {
      type: "project-order";
      rows: { id: string; before: number; after: number }[];
    }
  | { type: "guidance"; before: string; after: string }
  | {
      type: "unwanted-rule";
      before: UnwantedRule | null;
      after: UnwantedRule | null;
    }
  | ({ type: "dependency" } & SetDependencyInput)
  | {
      type: "add-policy";
      token_id: string | null;
      before: AddPolicy | null;
      after: AddPolicy | null;
    };

type CommandEffect = { changes: CommandChange[]; undo?: CommandUndo };
const UNDO_CONFLICT =
  "The workspace changed after this command. Undo is unavailable.";

type Mutation = {
  actor: Actor;
  now: Date;
  timezone: string;
  guidance: string;
  changes: ItemChange[];
  throttledHeartbeat?: Item;
  addedDependencies?: Dependency[];
  removedDependencies?: Dependency[];
  ignored: Set<ItemOperationResult["ignored_fields"][number]>;
  pruneEvents: boolean;
  handoffReply?: Pick<ItemOperationResult, "handoff_answer" | "handoff_note">;
  unblocked?: Pick<ItemOperationResult, "unblocked" | "unblocked_count">;
};

function handoffReply({
  handoff_answer,
  handoff_note,
}: Pick<Item, "handoff_answer" | "handoff_note">) {
  return handoff_answer === null ? {} : { handoff_answer, handoff_note };
}

function isReport(actor: Actor): boolean {
  return actor.kind === "agent" && actor.scope === "report";
}

function isTerminalStatus(status: Status): boolean {
  return status === "done" || status === "cancelled";
}

function isCanvasItem(item: Item, now: number): boolean {
  return !isTerminalStatus(item.status) || isGhost(item, now);
}

export class SteerScopeError extends Error {}

function requireSteering(actor: Actor, action: string): void {
  if (isReport(actor))
    throw new SteerScopeError(
      `Report scope cannot ${action}. Use a human or steer actor.`,
    );
}

function today({ now, timezone }: Pick<Mutation, "now" | "timezone">): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function timestamp(value: string): number {
  // Schema defaults use SQLite UTC timestamps; item mutations use ISO instants.
  return Date.parse(
    value.includes(" ") ? value.replace(" ", "T") + "Z" : value,
  );
}

export class Workspace<
  Bindings extends WorkspaceEnv = WorkspaceEnv,
> extends DurableObject<Bindings> {
  /** A host can supply its Limits seam for hibernating socket mutations. */
  protected get socketLimits(): Limits | undefined {
    return undefined;
  }

  /** A host can supply its UsageSink to meter successful background push deliveries. */
  protected get pushUsage(): UsageSink {
    return noUsage;
  }

  /** Hosted auth can revoke grants kept outside this Durable Object's storage. */
  protected revokeWorkspaceGrants?(): Promise<void>;

  /** Hosts providing custom storage use the same private namespace for cleanup. */
  protected get attachmentStore(): AttachmentStore | undefined {
    return this.env.ATTACHMENTS
      ? r2Attachments(this.env.ATTACHMENTS)
      : undefined;
  }

  #attachmentCleanup?: Promise<void>;
  #attachmentCleanupAgain = false;
  #commandEffects?: CommandEffect[];
  #deferredBroadcasts?: WorkspaceMessage[];
  #resetGeneration = 0;

  readonly #sql: SqlStorage;
  readonly #attachments: AttachmentLedger;
  readonly #mcpUsage: McpUsage;
  readonly #oauth: OAuthStorage;

  constructor(ctx: DurableObjectState, env: Bindings) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#attachments = new AttachmentLedger(ctx.storage);
    this.#mcpUsage = new McpUsage(this.#sql);
    this.#oauth = new OAuthStorage(ctx.storage, ctx.id.name);
    ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong"),
    );
    void ctx.blockConcurrencyWhile(async () => {
      migrateWorkspace(ctx.storage);
    });
  }

  fetch(request: Request): Response {
    if (
      request.method !== "GET" ||
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket"
    ) {
      return new Response("Expected a WebSocket upgrade", { status: 426 });
    }
    let user: WorkspaceUser;
    try {
      user = WorkspaceUserSchema.parse(
        JSON.parse(
          decodeURIComponent(request.headers.get(SOCKET_USER_HEADER) ?? ""),
        ),
      );
    } catch {
      return new Response("Unauthorized", { status: 401 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.repairProjectColors();
    const snapshot = this.#snapshot();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({
      seq: 0,
      user,
      owner: request.headers.get(SOCKET_ROLE_HEADER) === "owner",
    } satisfies SocketAttachment);
    this.#send(server, snapshot);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (socket.readyState !== WebSocket.OPEN) return;
    let data: unknown;
    if (typeof message === "string") {
      try {
        data = JSON.parse(message);
      } catch {
        // Invalid JSON is handled by the protocol validator below.
      }
    }
    const request = SocketRequestSchema.safeParse(data);
    if (!request.success) {
      const id = SocketRequestIdSchema.safeParse(
        data && typeof data === "object" && "requestId" in data
          ? data.requestId
          : undefined,
      );
      this.#send(socket, {
        type: "ERROR",
        requestId: id.success ? id.data : null,
        error: {
          code: "invalid_input",
          message: request.error.issues[0].message,
        },
      });
      return;
    }
    if (request.data.type === "GET_SNAPSHOT") {
      this.#send(socket, this.#snapshot());
      return;
    }

    const attachment = socket.deserializeAttachment() as
      SocketAttachment | number | null;
    const actor: HumanActor = {
      kind: "human",
      user: typeof attachment === "object" ? attachment?.user : undefined,
    };
    const { requestId } = request.data;
    if (request.data.type === "JUDGE_FEEDBACK" && !actor.user) {
      this.#send(socket, {
        type: "ERROR",
        requestId,
        error: { code: "forbidden", message: "A browser session is required." },
      });
      return;
    }
    if (
      request.data.type === "RESET_WORKSPACE" &&
      (typeof attachment !== "object" || !attachment?.owner)
    ) {
      this.#send(socket, {
        type: "ERROR",
        requestId,
        error: {
          code: "forbidden",
          message: "Workspace owner access required.",
        },
      });
      return;
    }
    let createdToken: CreatedToken | undefined;
    let itemId: string | undefined;
    let projectId: string | undefined;
    let ruleId: string | undefined;
    let ignoredFields: ItemOperationResult["ignored_fields"] | undefined;
    let unblocked: ItemOperationResult["unblocked"];
    try {
      const mutation = request.data;
      const limit = SOCKET_CREATE_LIMITS[mutation.type];
      const limits = this.socketLimits;
      if (limit && limits && this.ctx.id.name) {
        await checkLimit(limits, this.ctx.id.name, limit);
        if (socket.readyState !== WebSocket.OPEN) return;
      }
      switch (mutation.type) {
        case "RESET_WORKSPACE":
          await this.#resetWorkspace(() =>
            this.#send(socket, { type: "ACK", requestId }),
          );
          return;
        case "UNDO_COMMAND":
          this.#undoCommand(mutation.input.id, actor);
          break;
        case "ADD_ITEM": {
          const item =
            limits && this.ctx.id.name
              ? await addItemWithLimit(
                  () => {
                    if (socket.readyState !== WebSocket.OPEN)
                      throw new Error("Workspace socket closed");
                    return this;
                  },
                  actor,
                  mutation.input,
                  limits,
                  this.ctx.id.name,
                )
              : this.addItem(actor, mutation.input);
          itemId = item.item_id;
          break;
        }
        case "DELETE_ITEM":
          this.deleteItem(actor, mutation.input);
          break;
        case "REOPEN_ITEM":
          this.reopenItem(actor, mutation.input);
          break;
        case "UNDO_FINISH":
          this.undoFinish(actor, mutation.input);
          break;
        case "FLAG_HANDOFF":
          await this.flagHandoff(actor, mutation.input);
          break;
        case "ANSWER_HANDOFF":
          this.answerHandoff(actor, mutation.input);
          break;
        case "CLEAR_HANDOFF":
          this.clearHandoff(actor, mutation.input);
          break;
        case "UNBLOCK_ITEM":
          this.unblockItem(actor, mutation.input);
          break;
        case "SET_DEPENDENCY":
          this.setDependency(actor, mutation.input);
          break;
        case "JUDGE_FEEDBACK":
          this.#recordJudgeFeedback(actor.user!, mutation.input);
          break;
        case "SET_NOTE":
          this.reportProgress(actor, mutation.input);
          break;
        case "UPDATE_ITEM":
          this.updateItem(actor, mutation.input);
          break;
        case "SET_STATUS":
          ({ ignored_fields: ignoredFields, unblocked } = this.reportProgress(
            actor,
            mutation.input,
          ));
          break;
        case "REORDER_ITEMS":
          this.#mutateItems(actor, (transaction) => {
            for (const input of mutation.input) {
              this.#editItem(transaction, this.#requireItem(input), input);
            }
            return mutation.input[0].item_id;
          });
          break;
        case "UPDATE_PROJECT":
          this.updateProject(mutation.project_id, mutation.input);
          break;
        case "CREATE_PROJECT":
          projectId = this.createProject(mutation.input).id;
          break;
        case "SET_AREAS":
          this.setAreas(actor, mutation.input);
          break;
        case "MOVE_PROJECT":
          this.moveProject(mutation.input);
          break;
        case "DELETE_PROJECT":
          this.deleteProject(mutation.input.project_id);
          break;
        case "INITIALIZE_TIMEZONE":
          this.setTimezone(mutation.input.timezone, true);
          break;
        case "SET_TIMEZONE":
          this.setTimezone(mutation.input.timezone);
          break;
        case "SET_SHORTCUTS":
          this.setShortcuts(actor, mutation.input);
          break;
        case "SET_GUIDANCE":
          this.setGuidance(actor, mutation.input.text);
          break;
        case "CREATE_TOKEN": {
          const { label, scope, default_project_id } = mutation.input;
          createdToken = await this.createToken(
            label,
            scope,
            default_project_id,
          );
          break;
        }
        case "REVOKE_TOKEN":
          if (!this.revokeToken(mutation.input.token_id))
            throw new Error("Token not found");
          break;
        case "REVOKE_CONNECTED_APP":
          if (!this.revokeConnectedApp(mutation.input.grant_id))
            throw new Error("Connected app not found");
          break;
        case "ADD_UNWANTED_RULE":
          ruleId = this.addUnwantedRule(actor, mutation.input).rule.id;
          break;
        case "UPDATE_UNWANTED_RULE":
          ruleId = this.updateUnwantedRule(actor, mutation.input).id;
          break;
        case "REMOVE_UNWANTED_RULE":
          this.removeUnwantedRule(actor, mutation.input);
          break;
        case "KEEP_ITEM":
          this.keepItem(actor, mutation.input);
          break;
        case "DELETE_UNWANTED_ITEM":
          this.deleteUnwantedItem(actor, mutation.input);
          break;
        case "SET_ADD_POLICY":
          this.setAddPolicy(actor, mutation.input);
          break;
        case "ACCEPT_SUGGESTION": {
          const accept = () => this.acceptSuggestion(actor, mutation.input);
          itemId = (
            limits && this.ctx.id.name
              ? await withItemCreateLimit(limits, this.ctx.id.name, () => {
                  if (socket.readyState !== WebSocket.OPEN)
                    throw new Error("Workspace socket closed");
                  return accept();
                })
              : accept()
          ).item_id;
          break;
        }
        case "DISMISS_SUGGESTIONS":
          this.dismissSuggestions(actor, mutation.input);
          break;
      }
    } catch (cause) {
      const { code, message } =
        cause instanceof LimitError
          ? cause.detail
          : workspaceOperationError(cause);
      this.#send(socket, {
        type: "ERROR",
        requestId,
        error: cause instanceof LimitError ? cause.detail : { code, message },
      });
      return;
    }
    // Plaintext is returned only to the socket that created the token.
    this.#send(socket, {
      type: "ACK",
      requestId,
      createdToken,
      ...(itemId && { item_id: itemId }),
      ...(projectId && { project_id: projectId }),
      ...(ruleId && { rule_id: ruleId }),
      ...(ignoredFields?.length && { ignored_fields: ignoredFields }),
      ...(unblocked && { unblocked }),
    });
  }

  #send(socket: WebSocket, message: WorkspaceMessage): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    // The attachment survives eviction and keeps unicast replies from creating gaps in other tabs.
    const stored = socket.deserializeAttachment() as
      SocketAttachment | number | null;
    const attachment = typeof stored === "number" ? { seq: stored } : stored;
    const seq = (attachment?.seq ?? 0) + 1;
    try {
      socket.send(JSON.stringify({ ...message, seq }));
    } catch {
      socket.close(1011, "Workspace message delivery failed");
      return;
    }
    socket.serializeAttachment({ ...attachment, seq });
  }

  #broadcast(
    message: WorkspaceMessage,
    sockets = this.ctx.getWebSockets(),
  ): void {
    if (this.#deferredBroadcasts) {
      this.#deferredBroadcasts.push(message);
      return;
    }
    for (const socket of sockets) this.#send(socket, message);
  }

  #snapshot(): WorkspaceMessage {
    return {
      type: "SNAPSHOT",
      ...this.#readSettings(),
      settings: this.#socketSettings(),

      ...this.#canvasSnapshot(),
    };
  }

  #canvasSnapshot() {
    const now = Date.now();
    const counts = this.#childCounts();
    const items = this.#sql
      .exec<Item>(
        `SELECT * FROM items WHERE status NOT IN ('done', 'cancelled')
         OR (status = 'done' AND julianday(completed_at) >= julianday(?))
         ORDER BY depth, id`,
        new Date(now - DAY_MS).toISOString(),
      )
      .toArray()
      .filter((item) => isCanvasItem(item, now))
      .map((item) => ({
        ...item,
        progress: counts.get(item.id) ?? { done: 0, total: 0 },
      }));
    return {
      projects: this.listProjects(),
      items,
      dependencies: this.listDependencies(),
    };
  }

  #childCounts(): Map<string, ChildCounts> {
    return new Map(
      this.#sql
        .exec<ChildCounts & { parent_id: string }>(
          `SELECT parent_id, SUM(status = 'done') AS done, COUNT(*) AS total
           FROM items WHERE parent_id IS NOT NULL AND status <> 'cancelled'
           GROUP BY parent_id`,
        )
        .toArray()
        .map(({ parent_id, done, total }) => [parent_id, { done, total }]),
    );
  }

  reserveCommandQuota(kind: "command" | "transcribe", limit: number): boolean {
    const key = kind === "command" ? "command_daily" : "transcribe_daily";
    const day = new Date().toISOString().slice(0, 10);
    // One retained row per kind, shared by all sessions and Worker locations.
    const current = this.#sql
      .exec<Setting>("SELECT * FROM settings WHERE key = ?", key)
      .toArray()[0]?.value;
    const count = current?.startsWith(day + ":")
      ? Number(current.slice(11))
      : 0;
    if (count >= limit) return false;
    this.#sql.exec(
      "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      key,
      day + ":" + (count + 1),
    );
    return true;
  }

  getCommandContext(selectedItemId?: string) {
    const { timezone } = this.getSettings();
    const projects = this.listProjects();
    const colors = resolveProjectColors(projects);
    const selected = selectedItemId
      ? this.#sql
          .exec<Item>("SELECT * FROM items WHERE id = ?", selectedItemId)
          .toArray()[0]
      : undefined;
    const { tag_shapes } = this.getSettings();
    const dates = workspaceCalendar(Date.now(), timezone);
    return {
      today: today({ now: new Date(), timezone }),
      timezone,
      // The first day of each radar ring, for prefixes such as "Acme later: ".
      radar_dates: {
        today: dates.today,
        this_week: dates.tomorrow,
        later: dates.laterStart,
        later_months: dates.laterMonths,
      },
      ...(tag_shapes && { tag_shapes }),
      ...(selected && {
        selected_item: {
          id: selected.id,
          title: selected.title.slice(0, 200),
          project_id: selected.project_id,
          parent_id: selected.parent_id,
          status: selected.status,
          priority: selected.priority,
          scheduled_on: selected.scheduled_on,
          handoff_note: selected.handoff_note?.slice(0, 300) ?? null,
        },
      }),
      projects: projects.slice(0, 100).map((project) => ({
        area: project.area ?? null,
        id: project.id,
        name: project.name.slice(0, 120),
        hidden: project.hidden,
        color: projectIdentity(project, colors)?.color ?? null,
        code: projectIdentity(project)?.code ?? null,
      })),
      projects_may_have_more: projects.length > 100,
      ...compactCanvas(this.getCanvas({ limit: 41 })),
      // For the engine's reply post-processing, not sent to the model.
      item_names: this.commandItemNames(),
    };
  }

  /** The open items' names, for rewriting a command reply's references. */
  commandItemNames(limit = 500) {
    return this.#sql
      .exec<{
        id: string;
        title: string;
        short_title: string | null;
        project: string;
      }>(
        `SELECT i.id, i.title, i.short_title, p.name AS project
         FROM items i JOIN projects p ON p.id = i.project_id
         WHERE i.status NOT IN ('done', 'cancelled')
         ORDER BY i.updated_at DESC, i.id
         LIMIT ?`,
        limit,
      )
      .toArray();
  }

  /** Runs a tool from the shared workspace list for MCP or the text line. */
  async runWorkspaceTool(
    actor: Actor,
    name: string,
    input: unknown,
    attachmentOrigin?: string,
  ): Promise<Record<string, unknown>> {
    const tool = workspaceTools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error("Unknown tool");
    if (tool.steer) requireSteering(actor, tool.steer);
    const parsed = tool.schema.safeParse(input ?? {});
    if (!parsed.success) {
      const { path, message } = parsed.error.issues[0];
      throw new Error([path.join("."), message].filter(Boolean).join(": "));
    }
    const result = await tool.run(this, parsed.data, actor);
    if (
      name === "get_item" &&
      attachmentOrigin &&
      result.item &&
      typeof result.item === "object"
    ) {
      const item = result.item as { id: string };
      result.item = {
        ...item,
        attachments: this.#attachments.list(item.id).map((row) => {
          const info = attachmentInfo(row);
          return { ...info, url: new URL(info.url, attachmentOrigin).href };
        }),
      };
    }
    return {
      ...result,
      guidance_updated_at: this.getGuidance().guidance_updated_at,
    };
  }

  async executeCommandTool(
    name: string,
    input: unknown,
    user?: WorkspaceUser,
    allowItemCreation = true,
  ): Promise<{
    content: string;
    isError: boolean;
    effects: CommandEffect[];
    needsItemCreation?: true;
  }> {
    const tool = commandTools.find(
      ({ definition }) => definition.name === name,
    );
    if (!tool)
      return {
        content: JSON.stringify({ error: "Unknown command tool" }),
        isError: true,
        effects: [],
      };

    const effects: CommandEffect[] = [];
    let operation: unknown;
    try {
      this.#commandEffects = effects;
      // Operations record their writes synchronously, including handoffs before
      // external notification delivery. Never keep the capture open across I/O.
      operation = tool.execute(this, input, user, allowItemCreation);
    } catch (error) {
      operation = Promise.reject(error);
    } finally {
      this.#commandEffects = undefined;
    }
    try {
      const output = await operation;
      if (output === null && name === "add_item")
        return {
          content: "",
          isError: false,
          effects,
          needsItemCreation: true,
        };
      const content = JSON.stringify(output);
      if (content.length > 20_000)
        return {
          content: JSON.stringify({
            error: "Result too large. Narrow your search.",
          }),
          isError: true,
          effects,
        };
      return {
        content,
        isError: Boolean(
          output && typeof output === "object" && "error" in output,
        ),
        effects,
      };
    } catch (error) {
      return {
        content: JSON.stringify({
          error:
            error instanceof Error
              ? error.message.slice(0, 500)
              : "Tool failed",
        }),
        isError: true,
        effects,
      };
    }
  }

  saveCommandUndo(effects: CommandEffect[]): string | undefined {
    if (!effects.length || effects.some(({ undo }) => !undo)) return undefined;
    const id = crypto.randomUUID();
    const plan = {
      id,
      expires: Date.now() + 15 * 60_000,
      actions: effects.map(({ undo }) => undo!),
    };
    const value = JSON.stringify(plan);
    if (value.length > 64_000) return undefined;
    this.#sql.exec(
      "INSERT INTO settings (key, value) VALUES ('command_undo', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      value,
    );
    return id;
  }

  #undoCommand(id: string, actor: HumanActor): void {
    const messages: WorkspaceMessage[] = [];
    try {
      this.#deferredBroadcasts = messages;
      this.ctx.storage.transactionSync(() => {
        const value = this.#sql
          .exec<Setting>("SELECT * FROM settings WHERE key = 'command_undo'")
          .toArray()[0]?.value;
        const plan =
          value &&
          (JSON.parse(value) as {
            id: string;
            expires: number;
            actions: CommandUndo[];
          });
        if (!plan || plan.id !== id || plan.expires <= Date.now()) {
          throw new Error("This command is no longer available to undo.");
        }
        for (const undo of plan.actions.reverse())
          this.#applyCommandUndo(undo, actor);
        this.#sql.exec("DELETE FROM settings WHERE key = 'command_undo'");
      });
    } finally {
      this.#deferredBroadcasts = undefined;
    }
    for (const message of messages) this.#broadcast(message);
  }

  #applyCommandUndo(undo: CommandUndo, actor: HumanActor): void {
    switch (undo.type) {
      case "items":
        this.#undoCommandItems(undo, actor);
        return;
      case "project": {
        const project = this.#sql
          .exec<Project>("SELECT * FROM projects WHERE id = ?", undo.id)
          .toArray()[0];
        if (project?.hidden !== undo.after) throw new Error(UNDO_CONFLICT);
        this.updateProject(undo.id, { hidden: undo.before });
        return;
      }
      case "project-order": {
        const sorts = new Map(
          this.listProjects().map(({ id, sort }) => [id, sort]),
        );
        if (undo.rows.some(({ id, after }) => sorts.get(id) !== after))
          throw new Error(UNDO_CONFLICT);
        for (const { id, before } of undo.rows) {
          const project = this.#sql
            .exec<Project>(
              "UPDATE projects SET sort = ? WHERE id = ? RETURNING *",
              before,
              id,
            )
            .one();
          this.#broadcast({ type: "PROJECT_UPSERT", project });
        }
        return;
      }
      case "guidance":
        if (this.getGuidance().guidance !== undo.after)
          throw new Error(UNDO_CONFLICT);
        this.setGuidance(actor, undo.before);
        return;
      case "unwanted-rule": {
        const id = (undo.after ?? undo.before)!.id;
        const current = this.#findUnwantedRule(id);
        if ((current?.text ?? null) !== (undo.after?.text ?? null))
          throw new Error(UNDO_CONFLICT);
        if (undo.before) {
          const { before } = undo;
          // Restoring a removed rule must respect the same cap as adding one.
          if (
            !current &&
            this.#sql
              .exec<{ count: number }>(
                "SELECT COUNT(*) AS count FROM unwanted_rules",
              )
              .one().count >= MAX_UNWANTED_RULES
          )
            throw new Error(
              `A workspace can have at most ${MAX_UNWANTED_RULES} not-wanted rules. Remove one before undoing.`,
            );
          const columns = Object.keys(before);
          this.#sql.exec(
            `INSERT OR REPLACE INTO unwanted_rules (${columns.join(", ")})
             VALUES (${columns.map(() => "?").join(", ")})`,
            ...Object.values(before),
          );
        } else this.#sql.exec("DELETE FROM unwanted_rules WHERE id = ?", id);
        this.#broadcastSettings();
        return;
      }
      case "add-policy": {
        const current = undo.token_id
          ? this.#tokenPolicyRow(undo.token_id)?.add_policy
          : workspaceAddPolicy(this.#sql);
        if ((current ?? null) !== undo.after) throw new Error(UNDO_CONFLICT);
        this.setAddPolicy(
          actor,
          undo.token_id
            ? { token_id: undo.token_id, policy: undo.before }
            : { policy: undo.before ?? "suggest" },
        );
        return;
      }
      case "dependency": {
        const { item_id, blocked_by_id, action } = undo;
        const present =
          this.#sql
            .exec(
              "SELECT 1 FROM dependencies WHERE item_id = ? AND blocked_by_id = ?",
              item_id,
              blocked_by_id,
            )
            .toArray().length > 0;
        if (present !== (action === "add")) throw new Error(UNDO_CONFLICT);
        this.setDependency(actor, {
          item_id,
          blocked_by_id,
          action: present ? "remove" : "add",
        });
      }
    }
  }

  #undoCommandItems(
    { root, rows }: Extract<CommandUndo, { type: "items" }>,
    actor: HumanActor,
  ): void {
    this.#mutateItems(actor, (mutation) => {
      const current = rows.map(({ id, after }) => {
        const item = this.#findItem({ item_id: id });
        if (
          !item ||
          Object.entries(after).some(
            ([key, value]) => item[key as keyof ItemPatch] !== value,
          )
        )
          throw new Error(UNDO_CONFLICT);
        return item;
      });

      const rootIndex = rows.findIndex(({ id }) => id === root);
      const old = rows[rootIndex].before;
      const item = current[rootIndex];
      if (old.parent_id !== undefined || old.project_id !== undefined) {
        const { placement, descendants } = this.#moveItem(mutation, item, {
          parent_id: old.parent_id,
          project: old.project_id,
        });
        // A newer tree edit can change the set of rows that would move back.
        // Abort the whole undo rather than rescheduling unrelated descendants.
        const expected = new Map(
          rows
            .filter(({ id }) => id !== root)
            .map(({ id, before }) => [id, before]),
        );
        for (const child of descendants) {
          const depth = child.depth + placement.depth - item.depth;
          if (
            child.project_id === placement.project_id &&
            child.depth === depth
          )
            continue;
          const patch = expected.get(child.id);
          if (
            !patch ||
            (patch.project_id ?? child.project_id) !== placement.project_id ||
            (patch.depth ?? child.depth) !== depth
          )
            throw new Error(UNDO_CONFLICT);
          expected.delete(child.id);
        }
        if (
          expected.size ||
          placement.project_id !== (old.project_id ?? item.project_id) ||
          placement.depth !== (old.depth ?? item.depth)
        )
          throw new Error(UNDO_CONFLICT);
      }
      for (let index = 0; index < rows.length; index++) {
        this.#saveItem(mutation, current[index], rows[index].before);
      }
      return root;
    });
  }

  getSettings(): Settings {
    return this.#readSettings().settings;
  }

  /** Returns a streamed JSON export for trusted host callers. */
  exportWorkspace(): ReadableStream<Uint8Array> {
    // Held block counts whose minute has passed go into the export.
    if (this.#flushUnwantedBlocks()) this.#broadcastSettings();
    const generation = this.#resetGeneration;
    return streamWorkspaceExport(
      this.#sql,
      this.getSettings(),
      () => generation !== this.#resetGeneration,
    );
  }

  /** Wipes workspace storage and seeds a fresh Inbox for trusted host callers. */
  resetWorkspace(): Promise<void> {
    return this.#resetWorkspace();
  }

  #resetWorkspace(onReset?: () => void): Promise<void> {
    return this.ctx.blockConcurrencyWhile(async () => {
      await this.revokeWorkspaceGrants?.();
      this.#resetGeneration++;
      await this.ctx.storage.deleteAlarm();
      if (this.#attachments.hasEntries()) {
        resetWorkspaceWithAttachments(this.ctx.storage);
        const next = this.#attachments.nextCleanupAt();
        if (next !== null)
          await this.#keepAttachmentAlarm(Math.max(Date.now() + 60_000, next));
        this.#scheduleAttachmentCleanup();
      } else {
        await this.ctx.storage.deleteAll();
        migrateWorkspace(this.ctx.storage);
      }
      await this.ctx.storage.sync();
      onReset?.();
      for (const socket of this.ctx.getWebSockets()) {
        socket.close(WORKSPACE_RESET_CLOSE_CODE, "Workspace reset");
      }
    });
  }

  #readSettings(): { settings: Settings; timezoneConfigured: boolean } {
    const values = Object.fromEntries(
      this.#sql
        .exec<Setting>("SELECT key, value FROM settings")
        .toArray()
        .map(({ key, value }) => [key, value]),
    );
    return {
      timezoneConfigured: values.timezone !== undefined,
      settings: {
        schema_version: Number(values.schema_version),
        timezone: values.timezone ?? "UTC",
        guidance: values.guidance,
        guidance_updated_at: values.guidance_updated_at ?? null,
        ...(values.tag_shapes && {
          tag_shapes: TagShapesSchema.catch({}).parse(
            JSON.parse(values.tag_shapes),
          ),
        }),
      },
    };
  }

  /** Counts used API tokens and consented apps with unexpired access, not the assistant. */
  countConnectedAgents(): number {
    return this.#sql
      .exec<{ count: number }>(
        `SELECT COUNT(*) AS count FROM tokens t
           LEFT JOIN oauth_grants g ON g.id = t.id
          WHERE (g.id IS NULL AND t.last_used_at IS NOT NULL) OR (
            g.assistant_user IS NULL AND g.access_expires_at IS NOT NULL
            AND COALESCE(g.refresh_expires_at, g.access_expires_at) > ?
          )`,
        Date.now(),
      )
      .one().count;
  }

  async createToken(
    label: string,
    scope?: Token["scope"],
    default_project_id?: string | null,
  ): Promise<TokenMetadata & { token: string }> {
    const input = parseInput(CreateTokenSchema, {
      label,
      scope,
      default_project_id,
    });
    const workspaceId = this.ctx.id.name;
    if (!workspaceId) throw new Error("API tokens require a named workspace");
    const secret = newTokenSecret();
    const generation = this.#resetGeneration;
    const hash = await hashSecret(secret);
    if (generation !== this.#resetGeneration)
      throw new Error("Workspace reset while creating the token");
    if (
      input.default_project_id &&
      !this.#sql
        .exec("SELECT id FROM projects WHERE id = ?", input.default_project_id)
        .toArray().length
    ) {
      throw new Error("Default project not found");
    }
    const metadata = this.#sql
      .exec<TokenMetadata>(
        `INSERT INTO tokens (id, label, scope, default_project_id, secret_hash)
       VALUES (?, ?, ?, ?, ?) RETURNING ${TOKEN_METADATA_COLUMNS}`,
        crypto.randomUUID(),
        input.label,
        input.scope,
        input.default_project_id ?? null,
        hash,
      )
      .one();
    this.#broadcastSettings();
    return { ...metadata, token: `heed_${workspaceId}_${secret}` };
  }

  listTokens(): TokenMetadata[] {
    return this.#sql
      .exec<TokenMetadata>(
        `SELECT ${TOKEN_METADATA_COLUMNS} FROM tokens
          WHERE id NOT IN (SELECT id FROM oauth_grants) ORDER BY created_at, id`,
      )
      .toArray();
  }

  revokeToken(id: string): boolean {
    const revoked =
      this.#sql.exec(
        "DELETE FROM tokens WHERE id = ? AND id NOT IN (SELECT id FROM oauth_grants)",
        id,
      ).rowsWritten > 0;
    if (revoked) this.#broadcastSettings();
    return revoked;
  }

  async verifyToken(
    secret: string,
    resource?: string,
  ): Promise<Extract<Actor, { kind: "agent" }> | null> {
    return (await this.#verifyAgentToken(secret, resource))?.actor ?? null;
  }

  registerOAuthClient(client: OAuthClient) {
    this.#oauth.register(client);
  }

  findOAuthClient(id: string) {
    return this.#oauth.findClient(id);
  }

  beginOAuthConsent(
    csrf: string,
    userId: string,
    authorization: OAuthAuthorization,
  ) {
    return this.#oauth.beginConsent(csrf, userId, authorization);
  }

  finishOAuthConsent(
    csrf: string,
    userId: string,
    resource: string,
    decision: { label: string; scope: Scope } | null,
  ) {
    return this.#oauth.finishConsent(csrf, userId, resource, decision);
  }

  async exchangeOAuthToken(input: OAuthExchange) {
    const result = await this.#oauth.exchange(input);
    // A first exchange connects an app.
    this.#broadcastSettings();
    return result;
  }

  issueAssistantAccessToken(resource: string, user: WorkspaceUser) {
    return this.#oauth.issueAssistant(resource, user);
  }

  listConnectedApps() {
    return this.#oauth.list();
  }

  revokeConnectedApp(id: string) {
    const revoked = this.#oauth.revoke(id);
    this.#broadcastSettings();
    return revoked;
  }

  getMcpUsage() {
    return this.#mcpUsage.snapshot();
  }

  async mcp(
    request: Request,
    secret: string,
    check: McpLimitCheck,
    checkUnwanted?: UnwantedCheckCallback,
    attachments?: AttachmentMcpOptions,
  ) {
    const generation = this.#resetGeneration;
    const resource = new URL("/mcp", request.url).href;
    const verified = await this.#verifyAgentToken(secret, resource);
    if (!verified)
      return {
        response: new Response("Unauthorized", { status: 401 }),
        writes: [],
      };
    if (request.method !== "POST")
      return {
        response: new Response("Method not allowed", {
          status: 405,
          headers: { Allow: "POST" },
        }),
        writes: [],
      };
    const writes: string[] = [];
    const judgingInputs: JudgingInput[] = [];
    const response = await handleMcp(request, verified.actor, this, {
      workspaceId: this.ctx.id.name!,
      limits: mcpLimits(check),
      recordWrite: (operation) => writes.push(operation),
      recordToolUsage: (usage) => {
        if (generation !== this.#resetGeneration) return;
        // Assistant credentials rotate frequently; include their calls only in totals.
        this.#mcpUsage.record(
          usage,
          verified.actor.user ? undefined : verified.actor.token_id,
        );
      },
      recordJudgingInput: (input) => judgingInputs.push(input),
      checkUnwanted,
      oauth: verified.oauth,
      attachments: attachments && {
        ...attachments,
        authorized: async () => {
          const current = await this.#verifyAgentToken(secret, resource);
          return (
            generation === this.#resetGeneration &&
            current?.actor.token_id === verified.actor.token_id
          );
        },
      },
    });
    return { response, writes, judgingInputs };
  }

  async #verifyAgentToken(secret: string, resource?: string) {
    if (!isTokenSecret(secret)) return null;
    const hash = await hashSecret(secret);
    // Use the prefix for indexed lookup and compare the full digest in constant time.
    const token = this.#sql
      .exec<
        Token & {
          resource: string | null;
          access_expires_at: number | null;
          assistant_user: string | null;
        }
      >(
        `SELECT t.*, g.resource, g.access_expires_at, g.assistant_user FROM tokens t
          LEFT JOIN oauth_grants g ON g.id = t.id
          WHERE substr(t.secret_hash, 1, 16) = ?`,
        hash.slice(0, 16),
      )
      .toArray()
      .find(({ secret_hash }) => equalSecretHashes(hash, secret_hash));
    if (!token) return null;

    const now = Date.now();
    if (
      token.resource !== null &&
      (token.resource !== resource ||
        token.access_expires_at === null ||
        token.access_expires_at <= now)
    )
      return null;
    if (
      token.last_used_at === null ||
      now - timestamp(token.last_used_at) >= TOKEN_USE_INTERVAL_MS
    ) {
      this.#sql.exec(
        "UPDATE tokens SET last_used_at = ? WHERE id = ?",
        new Date(now).toISOString(),
        token.id,
      );
      // First authenticated API use changes the header even for a read-only
      // request. OAuth apps already count from consent; never count assistants.
      if (token.resource === null && token.last_used_at === null)
        this.#broadcastSettings();
    }
    const actor: Extract<Actor, { kind: "agent" }> = {
      kind: "agent",
      name: token.label,
      token_id: token.id,
      scope: token.scope,
      default_project_id: token.default_project_id,
      ...(token.assistant_user && {
        user: WorkspaceUserSchema.parse(JSON.parse(token.assistant_user)),
      }),
    };
    return { actor, oauth: token.resource !== null };
  }

  setTimezone(timezone: string, initializeOnly = false): void {
    const value = parseInput(TimezoneSchema, timezone);
    const updated = this.#sql.exec(
      `INSERT INTO settings (key, value) VALUES ('timezone', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value
       WHERE ? = 0 AND settings.value <> excluded.value`,
      value,
      Number(initializeOnly),
    );
    if (updated.rowsWritten > 0) this.#broadcastSettings();
  }

  getGuidance(): Guidance {
    const { guidance, guidance_updated_at } = this.getSettings();
    return { guidance, guidance_updated_at };
  }

  getHistory(input: HistoryQuery): HistoryPage {
    const { q, project, before, limit } = parseInput(HistoryQuerySchema, input);
    const separator = before?.indexOf("|") ?? -1;
    const at = separator < 0 ? before : before?.slice(0, separator);
    const id = separator < 0 ? null : before!.slice(separator + 1);
    const items = this.#sql
      .exec<HistoryItem>(
        `WITH history AS (
           SELECT i.*, strftime('%Y-%m-%dT%H:%M:%fZ',
             COALESCE(i.completed_at, i.updated_at)) AS history_at
           FROM items i JOIN projects p ON p.id = i.project_id
           WHERE i.status IN ('done', 'cancelled')
             AND (?1 IS NULL OR p.id = ?1 OR p.name = ?1)
             AND (?2 IS NULL OR instr(lower(i.title), lower(?2)) > 0
               OR instr(lower(i.note), lower(?2)) > 0)
         ), cursor AS (
           SELECT strftime('%Y-%m-%dT%H:%M:%fZ', ?3) AS at
         )
         SELECT history.* FROM history CROSS JOIN cursor
         WHERE ?3 IS NULL OR history_at < cursor.at
           OR (history_at = cursor.at AND id > ?4)
         ORDER BY history_at DESC, id
         LIMIT ?5`,
        project ?? null,
        q ?? null,
        at ?? null,
        id,
        limit + 1,
      )
      .toArray();
    const last = items[limit - 1];
    return {
      items: items.slice(0, limit),
      next_before:
        items.length > limit ? `${last.history_at}|${last.id}` : null,
    };
  }

  async reserveAttachment(
    intent: AttachmentIntent,
    allowance: AttachmentAllowance,
    check?: (context: AttachmentLimitContext) => Promise<string | null>,
  ) {
    const generation = this.#resetGeneration;
    if (check) {
      const refusal = await check(this.#attachments.limitContext(intent));
      if (refusal) return { ok: false, reason: refusal } as const;
    }
    if (generation !== this.#resetGeneration)
      return { ok: false, reason: "Workspace changed; try again." } as const;
    const reservation = this.#attachments.reserve(intent, allowance);
    // Persist a cleanup wake before acknowledging pending objects, independent of user activity.
    if (reservation.ok) await this.#keepAttachmentAlarm(reservation.expiresAt);
    return reservation;
  }

  async beginAttachment(intent: AttachmentIntent) {
    const started = this.#attachments.begin(intent);
    if (started) await this.#keepAttachmentAlarm(started.until);
    return started;
  }

  finishAttachment(
    id: string,
    itemId: string,
    subject: AttachmentSubject,
    dimensions?: RasterSize,
  ) {
    const row = this.#attachments.finish(
      id,
      itemId,
      subject,
      Date.now(),
      dimensions,
    );
    if (row) this.#broadcast({ type: "ATTACHMENTS_CHANGED", item_id: itemId });
    return row;
  }

  abandonAttachment(id: string, subject: AttachmentSubject) {
    this.#attachments.abandon(id, subject);
    this.#scheduleAttachmentCleanup();
  }

  getAttachment(id: string) {
    return this.#attachments.get(id);
  }

  listAttachments(itemId: string) {
    this.getItem({ item_id: itemId });
    return this.#attachments.list(itemId);
  }

  removeAttachment(id: string, itemId: string) {
    if (!this.#attachments.remove(id, itemId)) return false;
    this.#broadcast({ type: "ATTACHMENTS_CHANGED", item_id: itemId });
    this.#scheduleAttachmentCleanup();
    return true;
  }

  async #keepAttachmentAlarm(when: number, generation = this.#resetGeneration) {
    if (!this.attachmentStore) return;
    const existing = await this.ctx.storage.getAlarm();
    if (
      generation === this.#resetGeneration &&
      (existing === null || existing > when)
    )
      await this.ctx.storage.setAlarm(when);
  }

  async alarm() {
    this.#scheduleAttachmentCleanup();
    await this.#attachmentCleanup;
  }

  #scheduleAttachmentCleanup() {
    const store = this.attachmentStore;
    const workspaceId = this.ctx.id.name;
    if (!store || !workspaceId) return;
    if (this.#attachmentCleanup) {
      this.#attachmentCleanupAgain = true;
      return;
    }
    const generation = this.#resetGeneration;
    this.#attachmentCleanup = Promise.resolve()
      .then(async () => {
        if (generation !== this.#resetGeneration) return;
        // Keep a persisted retry if storage fails or this wake is interrupted.
        const earliest = this.#attachments.nextCleanupAt();
        if (earliest === null) return;
        await this.#keepAttachmentAlarm(
          Math.max(Date.now() + 60_000, earliest),
          generation,
        );
        if (generation !== this.#resetGeneration) return;
        for (const id of this.#attachments.dueForCleanup()) {
          if (generation !== this.#resetGeneration) return;
          try {
            await store.delete(attachmentKey(workspaceId, id));
            if (generation === this.#resetGeneration)
              this.#attachments.confirmRemoved(id);
          } catch {
            // Persist backoff per failed object so old failures cannot starve the next batch.
            if (generation === this.#resetGeneration)
              this.#attachments.retryRemoval(id);
          }
        }
      })
      .finally(() => {
        this.#attachmentCleanup = undefined;
        if (this.#attachmentCleanupAgain) {
          this.#attachmentCleanupAgain = false;
          this.#scheduleAttachmentCleanup();
        }
      });
    this.ctx.waitUntil(this.#attachmentCleanup);
  }

  getItem(input: LinkItemSelectorInput): Item {
    return this.#requireItem(parseInput(LinkItemSelectorSchema, input));
  }

  /** `waiting_on` or `ready` for one item, as agents read it. */
  getItemDependencies(input: ItemIdInput) {
    const item = this.getItem(input);
    return dependencyFields(
      item,
      readPrerequisites(this.#sql, [item.id]).get(item.id),
      Date.now(),
    );
  }

  getItemEvents(input: ItemIdInput): Event[] {
    const data = parseInput(ItemIdSchema, input);
    this.#requireItem(data);
    return this.#sql
      .exec<EventRow>(
        "SELECT * FROM events WHERE item_id = ? ORDER BY julianday(at) DESC, id DESC",
        data.item_id,
      )
      .toArray()
      .map(readEvent);
  }

  getJudgeAgreement(): JudgeAgreement {
    return this.#sql
      .exec<JudgeAgreement>(
        `WITH latest_feedback AS (
         SELECT MAX(id) AS id, json_extract(detail, '$.judged_event_id') AS judged_id
         FROM events WHERE kind = 'judge_feedback'
         GROUP BY judged_id
       )
       SELECT COUNT(*) AS verdicts, COUNT(feedback.id) AS reviewed,
         COALESCE(SUM(json_extract(feedback.detail, '$.agrees')), 0) AS agreed
       FROM events AS verdict
       LEFT JOIN latest_feedback ON latest_feedback.judged_id = verdict.id
       LEFT JOIN events AS feedback ON feedback.id = latest_feedback.id
       WHERE verdict.kind = 'judged'`,
      )
      .one();
  }

  appendJudgedEvent(itemId: string, input: JudgedDetail): void {
    const detail = parseInput(JudgedDetailSchema, input);
    // The report may have been deleted or pruned while the judge was running.
    const report = this.#sql
      .exec(
        "SELECT id FROM events WHERE id = ? AND item_id = ? AND kind = 'status' AND json_extract(detail, '$.new') = 'done'",
        detail.status_event_id,
        itemId,
      )
      .toArray()[0];
    if (!report) return;
    const event = this.#insertEvent(
      itemId,
      new Date(),
      "Shadow judge",
      "judged",
      detail,
    );
    this.#broadcast({ type: "EVENT_APPEND", event });
  }

  #recordJudgeFeedback(
    user: WorkspaceUser,
    { item_id, ...detail }: ItemIdInput & JudgeFeedbackDetail,
  ): void {
    const verdict = this.#sql
      .exec(
        "SELECT id FROM events WHERE id = ? AND item_id = ? AND kind = 'judged'",
        detail.judged_event_id,
        item_id,
      )
      .toArray()[0];
    if (!verdict) throw new Error("Verdict not found");
    const now = new Date();
    const event = this.ctx.storage.transactionSync(() => {
      const event = this.#insertEvent(
        item_id,
        now,
        user,
        "judge_feedback",
        detail,
      );
      this.#pruneEvents(now);
      return event;
    });
    this.#broadcast({ type: "EVENT_APPEND", event });
  }

  // Keep the project directory and canvas in a single snapshot. Don't send
  // project logos through the DO boundary or repeat these in command context.
  getMcpCanvas(input: z.input<typeof CanvasQuerySchema>, attachments = false) {
    const projects = this.#sql
      .exec<{ id: string; name: string; area: string | null }>(
        "SELECT id, substr(name, 1, 120) AS name, area FROM projects ORDER BY sort, name LIMIT 201",
      )
      .toArray();
    return {
      ...this.getCanvas(input, attachments),
      projects: projects.slice(0, 200),
      projects_may_have_more: projects.length > 200,
    };
  }

  listMcpItems(actor: Actor, input: z.output<typeof McpListItemsSchema>) {
    return listMcpItems(this.#sql, this.ctx.id.toString(), actor, input);
  }

  getCanvas(
    input: z.input<typeof CanvasQuerySchema> = {},
    attachments = false,
  ) {
    const { project, parent_id, query, include_done, limit } = parseInput(
      CanvasQuerySchema,
      input,
    );
    const { timezone, guidance, guidance_updated_at } = this.getSettings();
    const items = this.#sql
      .exec<CanvasRow>(
        `SELECT i.id, i.title, i.short_title, i.status, i.parent_id, json_array_length(i.links) AS link_count, i.scheduled_on,
              i.time_at, i.completed_at, i.agent_name, i.acceptance,
              i.handoff_answer, i.handoff_note, p.name AS project, p.logo IS NOT NULL AS has_logo
       FROM items i JOIN projects p ON p.id = i.project_id
       WHERE (?1 IS NULL OR p.id = ?1 OR p.name = ?1)
         AND (?2 OR i.parent_id IS ?3)
         AND (?4 IS NULL OR instr(lower(i.title), lower(?4)) > 0
              OR instr(lower(coalesce(i.short_title, '')), lower(?4)) > 0)
         AND (?5 OR i.status NOT IN ('done', 'cancelled'))
       ORDER BY i.status IN ('done', 'cancelled'), i.updated_at DESC, i.id
       LIMIT ?6`,
        project ?? null,
        Number(parent_id === undefined),
        parent_id ?? null,
        query ?? null,
        Number(include_done),
        Math.min(limit, MAX_CANVAS_ITEMS),
      )
      .toArray();
    const parentIds = [
      ...new Set(
        items.flatMap(({ parent_id }) =>
          parent_id === null ? [] : [parent_id],
        ),
      ),
    ];
    const ancestors =
      parentIds.length === 0
        ? []
        : this.#sql
            .exec<Pick<Item, "id" | "parent_id" | "scheduled_on">>(
              `WITH RECURSIVE ancestors(id, parent_id, scheduled_on) AS (
         SELECT id, parent_id, scheduled_on FROM items WHERE id IN (SELECT value FROM json_each(?))
         UNION
         SELECT i.id, i.parent_id, i.scheduled_on FROM items i
         JOIN ancestors a ON i.id = a.parent_id
       )
       SELECT * FROM ancestors`,
              JSON.stringify(parentIds),
            )
            .toArray();
    const now = Date.now();
    const bands = bandsFor(
      items,
      new Map(ancestors.map((item) => [item.id, item])),
      now,
      timezone,
    );
    const prerequisites = readPrerequisites(
      this.#sql,
      items.flatMap(({ id, status }) => (isTerminalStatus(status) ? [] : [id])),
    );
    const attachmentCounts = attachments
      ? this.#attachments.counts(items.map(({ id }) => id))
      : undefined;
    const unwanted = this.unwantedRulesForAgents();
    return {
      guidance,
      guidance_updated_at,
      ...(unwanted.rules.length > 0 && {
        not_wanted: {
          note: "The user does not want items like these; never add them.",
          rules: unwanted.rules,
          ...(unwanted.more > 0 && { more: unwanted.more }),
        },
      }),
      items: items.map(
        ({
          id,
          title,
          short_title,
          project,
          has_logo,
          status,
          parent_id,
          link_count,
          agent_name,
          acceptance,
          handoff_answer,
          handoff_note,
        }) => ({
          id,
          title,
          ...(short_title && { short_title }),
          project,
          has_logo: Boolean(has_logo),
          status,
          parent_id,
          link_count,
          ...(attachmentCounts && {
            attachment_count: attachmentCounts.get(id) ?? 0,
          }),
          agent_name,
          band: bands.get(id) ?? null,
          ...dependencyFields({ id, status }, prerequisites.get(id), now),
          ...handoffReply({ handoff_answer, handoff_note }),
          ...(acceptance !== "[]" && {
            acceptance: JSON.parse(acceptance) as string[],
          }),
        }),
      ),
    };
  }

  setGuidance(actor: Actor, guidance: string): Guidance {
    requireSteering(parseInput(ActorSchema, actor), "change guidance");
    const value = parseInput(GuidanceTextSchema, guidance);
    const previousText = this.#commandEffects
      ? this.getGuidance().guidance
      : undefined;
    const previous = this.#sql
      .exec<{ value: string }>(
        "SELECT value FROM settings WHERE key = 'guidance_updated_at'",
      )
      .toArray()[0]?.value;
    // Agents use this timestamp to detect changes, including writes in the same millisecond.
    const now = Date.now();
    const updatedAt = new Date(
      previous ? Math.max(now, Date.parse(previous) + 1) : now,
    ).toISOString();
    this.#sql.exec(
      `INSERT INTO settings (key, value)
       VALUES ('guidance', ?), ('guidance_updated_at', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      value,
      updatedAt,
    );
    if (previousText !== undefined && previousText !== value) {
      this.#commandEffects?.push({
        changes: [{ type: "guidance" }],
        undo: { type: "guidance", before: previousText, after: value },
      });
    }
    this.#broadcastSettings();
    return { guidance: value, guidance_updated_at: updatedAt };
  }

  getShortcuts(actor: Actor): ShortcutList {
    requireSteering(parseInput(ActorSchema, actor), "read shortcuts");
    const stored = this.#sql
      .exec<{ value: string }>(
        "SELECT value FROM settings WHERE key='shortcuts'",
      )
      .toArray()[0];
    if (stored) return ShortcutListSchema.parse(JSON.parse(stored.value));
    this.#sql.exec(
      "INSERT INTO settings (key,value) VALUES ('shortcuts',?)",
      JSON.stringify(defaultShortcuts),
    );
    return defaultShortcuts;
  }
  updateShortcut(actor: Actor, input: { command: string }) {
    const before = this.getShortcuts(actor);
    const edit = shortcutEdit(
      parseInput(ShortcutCommandSchema, input).command,
      before,
    );
    if (!edit) throw new Error("Shortcut: expected a shortcut command.");
    return this.setShortcuts(actor, { before, after: edit.after });
  }
  /** Compare-and-swap also makes Undo safe across tabs. */
  private setShortcuts(
    actor: Actor,
    change: { before: ShortcutList; after: ShortcutList },
  ) {
    const current = this.getShortcuts(actor);
    const { before, after } = parseInput(ShortcutChangeSchema, change);
    if (JSON.stringify(before) !== JSON.stringify(current))
      throw new Error("Shortcut: list changed. Please try again.");
    this.#sql.exec(
      "UPDATE settings SET value=? WHERE key='shortcuts'",
      JSON.stringify(after),
    );
    this.#broadcastSettings();
    return after;
  }
  /** Settings as sent to browsers, with the live connection count. */
  #socketSettings(): Settings {
    return {
      ...this.getSettings(),
      shortcuts: this.getShortcuts({ kind: "human" }),
      agents_connected: this.countConnectedAgents(),
      unwanted_rules: this.listUnwantedRules(),
      add_policy: workspaceAddPolicy(this.#sql),
      suggestions: listSuggestions(this.#sql, Date.now()),
    };
  }

  /** Gives items with this tag a bubble shape; null or "circle" removes it. */
  setTagShape(actor: Actor, tag: string, shape: ItemShape | null) {
    requireSteering(actor, "change item shapes");
    const key = tag.trim().toLowerCase();
    if (!key || key.length > 40)
      throw new Error("Use a tag of 1 to 40 characters");
    const shapes = { ...this.getSettings().tag_shapes };
    if (shape === null || shape === "circle") delete shapes[key];
    else shapes[key] = shape;
    if (Object.keys(shapes).length > MAX_TAG_SHAPES)
      throw new Error(`At most ${MAX_TAG_SHAPES} tags can have a shape`);
    this.#sql.exec(
      `INSERT INTO settings (key, value) VALUES ('tag_shapes', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      JSON.stringify(shapes),
    );
    this.#broadcastSettings();
    return { tag_shapes: shapes };
  }

  #broadcastSettings(): void {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length > 0) {
      this.#broadcast(
        { type: "SETTINGS_UPDATE", settings: this.#socketSettings() },
        sockets,
      );
    }
  }

  /**
   * Writes back, once, the colour of each project whose stored palette name
   * duplicates an earlier project's, so the stored colour matches the one
   * shown (see `projectColorRepairs`). Runs when a browser connects; with
   * nothing to repair it only reads.
   */
  repairProjectColors(): Project[] {
    const repairs = projectColorRepairs(this.listProjects());
    if (!repairs.length) return [];
    const repaired = this.ctx.storage.transactionSync(() =>
      repairs.map(({ id, color }) =>
        this.#sql
          .exec<Project>(
            "UPDATE projects SET color = ? WHERE id = ? RETURNING *",
            color,
            id,
          )
          .one(),
      ),
    );
    for (const project of repaired)
      this.#broadcast({ type: "PROJECT_UPSERT", project });
    return repaired;
  }

  listProjects(): Project[] {
    return this.#sql
      .exec<Project>("SELECT * FROM projects ORDER BY sort, name")
      .toArray();
  }

  /** Same project directory without materializing uploaded logo contents. */
  listMcpProjects() {
    return this.#sql
      .exec<Omit<Project, "logo"> & { has_logo: number }>(
        `SELECT id, name, color, sort, hidden, code, area, length(logo) > 0 AS has_logo
         FROM projects ORDER BY sort, name`,
      )
      .toArray();
  }

  /** Finds a project by ID, or by name ignoring case. */
  findProject(reference: string): Project;
  findProject(reference: string, required: false): Project | undefined;
  findProject(reference: string, required = true): Project | undefined {
    const project = this.#sql
      .exec<Project>(
        `SELECT * FROM projects WHERE id = ?1 OR name = ?1 COLLATE NOCASE
          ORDER BY id = ?1 DESC, sort, name LIMIT 1`,
        reference.trim(),
      )
      .toArray()[0];
    if (!project && required)
      throw new Error(
        "Project not found. Call list_projects, or create_project to add it.",
      );
    return project;
  }

  createProject(
    input: Pick<Project, "name"> & Partial<Omit<Project, "id" | "name">>,
  ): Project {
    const project = this.#insertProject(parseInput(CreateProjectSchema, input));
    this.#commandEffects?.push({
      changes: [{ type: "project", id: project.id, created: true }],
    });
    this.#broadcast({ type: "PROJECT_UPSERT", project });
    return project;
  }

  #insertProject({
    name,
    color,
    code = null,
    logo = null,
    sort = 0,
    hidden = 0,
  }: z.output<typeof CreateProjectSchema>): Project {
    // New projects take the least-used colour, counting the colours other
    // projects show (Auto ones resolved), so neighbours
    // stay distinct.
    const assigned =
      color ??
      nextProjectColor([
        ...resolveProjectColors(
          this.#sql
            .exec<Pick<Project, "id" | "name" | "color" | "sort">>(
              "SELECT id, name, color, sort FROM projects",
            )
            .toArray(),
        ).values(),
      ]);
    return this.#sql
      .exec<Project>(
        `INSERT INTO projects (id, name, color, code, logo, sort, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        crypto.randomUUID(),
        name,
        assigned,
        code,
        logo,
        sort,
        hidden,
      )
      .one();
  }

  updateProject(id: string, input: Partial<Omit<Project, "id">>): Project {
    const patch = parseInput(UpdateProjectSchema, input);
    const current = this.#sql
      .exec<Project>("SELECT * FROM projects WHERE id = ?", id)
      .toArray()[0];
    if (!current) throw new Error("Project not found");

    const {
      name = current.name,
      color = current.color,
      code = current.code ?? null,
      logo = current.logo ?? null,
      sort = current.sort,
      hidden = current.hidden,
    } = patch;
    if (id === INBOX_PROJECT_ID && name !== current.name) {
      throw new Error("Inbox cannot be renamed");
    }
    if (id === INBOX_PROJECT_ID && hidden === 1) {
      throw new Error("Inbox cannot be hidden");
    }
    if (
      name === current.name &&
      color === current.color &&
      code === (current.code ?? null) &&
      logo === (current.logo ?? null) &&
      sort === current.sort &&
      hidden === current.hidden
    ) {
      return current;
    }
    const project = this.#sql
      .exec<Project>(
        "UPDATE projects SET name = ?, color = ?, code = ?, logo = ?, sort = ?, hidden = ? WHERE id = ? RETURNING *",
        name,
        color,
        code,
        logo,
        sort,
        hidden,
        id,
      )
      .one();
    // Undo restores visibility only, so offer it only for a visibility change.
    const visibilityOnly =
      project.name === current.name &&
      project.color === current.color &&
      project.code === current.code &&
      project.logo === current.logo &&
      project.sort === current.sort &&
      project.hidden !== current.hidden;
    this.#commandEffects?.push({
      changes: [{ type: "project", id }],
      ...(visibilityOnly && {
        undo: {
          type: "project",
          id,
          before: current.hidden,
          after: project.hidden,
        },
      }),
    });
    this.#broadcast({ type: "PROJECT_UPSERT", project });
    return project;
  }

  deleteProject(id: string): void {
    if (id === INBOX_PROJECT_ID) throw new Error("Inbox cannot be deleted");
    if (
      this.#sql
        .exec("SELECT 1 FROM items WHERE project_id = ? LIMIT 1", id)
        .toArray().length
    ) {
      throw new Error("Project still has items");
    }
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec(
        "UPDATE tokens SET default_project_id = NULL WHERE default_project_id = ?",
        id,
      );
      const deleted = this.#sql.exec("DELETE FROM projects WHERE id = ?", id);
      if (deleted.rowsWritten === 0) throw new Error("Project not found");
    });
    this.#broadcast({ type: "PROJECT_REMOVE", project_id: id });
  }

  /** Places a project in the sector order. Returns the projects it renumbered. */
  setAreas(actor: Actor, input: AreaChanges) {
    requireSteering(actor, "change project areas");
    const { rows, renameFrom } = parseInput(AreaChangesSchema, input);
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (byId.size !== rows.length || byId.has(INBOX_PROJECT_ID))
      throw new Error("Choose unique non-Inbox projects.");
    const projects = this.listProjects();
    if (renameFrom) {
      const after = rows[0].after;
      if (
        rows.some((row) => row.before !== renameFrom || row.after !== after) ||
        projects.some(
          (p) =>
            !byId.has(p.id) &&
            p.area &&
            (p.area === renameFrom ||
              (after && areaKey(p.area) === areaKey(after))),
        )
      )
        throw new Error("Area membership changed. Try again.");
    }
    const names = new Map<string, string>();
    for (const project of projects) {
      const row = byId.get(project.id);
      if (row && row.before !== (project.area ?? null))
        throw new Error("Area membership changed. Try again.");
      const next = row ? row.after : project.area;
      if (next) {
        const key = areaKey(next);
        if (names.has(key) && names.get(key) !== next)
          throw new Error("Area spelling changed. Try again.");
        names.set(key, next);
      }
    }
    if (!rows.every((row) => projects.some((p) => p.id === row.id)))
      throw new Error("Project not found.");
    const changed = this.ctx.storage.transactionSync(() =>
      rows
        .filter((r) => r.before !== r.after)
        .map((row) =>
          this.#sql
            .exec<Project>(
              "UPDATE projects SET area = ? WHERE id = ? RETURNING *",
              row.after,
              row.id,
            )
            .one(),
        ),
    );
    for (const project of changed)
      this.#broadcast({ type: "PROJECT_UPSERT", project });
    return { updated: changed.length };
  }

  moveProject(input: z.input<typeof MoveProjectSchema>): Project[] {
    const move = parseInput(MoveProjectSchema, input);
    const current = this.listProjects();
    const changed = moveProjectOrder(current, move);
    if (!changed.length) return [];
    const before = new Map(current.map(({ id, sort }) => [id, sort]));
    this.ctx.storage.transactionSync(() => {
      for (const { id, sort } of changed)
        this.#sql.exec("UPDATE projects SET sort = ? WHERE id = ?", sort, id);
    });
    this.#commandEffects?.push({
      changes: changed.map(({ id }) => ({ type: "project", id })),
      undo: {
        type: "project-order",
        rows: changed.map(({ id, sort }) => ({
          id,
          before: before.get(id)!,
          after: sort,
        })),
      },
    });
    for (const project of changed)
      this.#broadcast({ type: "PROJECT_UPSERT", project });
    return changed;
  }

  addItem(
    actor: Actor,
    input: AddItemInput,
    /** Marks a new item as possibly one the user does not want. */
    unwanted?: UnwantedMark,
  ): ItemOperationResult {
    return this.#saveAddedItem(
      actor,
      parseInput(AddItemSchema, input),
      unwanted,
    );
  }

  #saveAddedItem(actor: Actor, data: AddItemInput, unwanted?: UnwantedMark) {
    return this.#mutateItems(actor, (mutation) => {
      const existing = this.#findItemByExternalKey(data);
      return existing
        ? this.#editExternalKeyItem(mutation, existing, data)
        : this.#addItem(mutation, data, unwanted).id;
    });
  }

  updateExistingItem(
    actor: Actor,
    input: AddItemInput,
  ): ItemOperationResult | null {
    const data = parseInput(AddItemSchema, input);
    const existing = this.#findItemByExternalKey(data);
    if (!existing) return null;
    return this.#mutateItems(actor, (mutation) =>
      this.#editExternalKeyItem(mutation, existing, data),
    );
  }

  #findItemByExternalKey({ external_key }: AddItemInput) {
    return external_key ? this.#findItem({ external_key }) : undefined;
  }

  #editExternalKeyItem(mutation: Mutation, existing: Item, data: AddItemInput) {
    this.#editItem(mutation, existing, data, {
      heartbeat: data.status === "active",
    });
    return existing.id;
  }

  #addItem(
    mutation: Mutation,
    data: AddItemInput,
    unwanted?: UnwantedMark,
  ): Item {
    const placement = this.#placement(mutation, data);
    const patch = this.#editPatch(mutation, data);
    if (
      patch.agent_name === undefined &&
      mutation.actor.kind === "agent" &&
      !mutation.actor.user
    ) {
      patch.agent_name = mutation.actor.name;
    }
    Object.assign(patch, placement);
    this.#applyStatus(mutation, patch, data.status);
    const id = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    const now = mutation.now.toISOString();
    const row = {
      ...patch,
      id,
      title: data.title,
      external_key: data.external_key ?? null,
      created_by:
        mutation.actor.kind === "agent" && !mutation.actor.user
          ? "agent"
          : "human",
      last_heartbeat_at: data.status === "active" ? now : null,
      ...(unwanted && {
        unwanted_mark: JSON.stringify({
          rule_id: unwanted.rule_id,
          text: unwanted.text,
        }),
      }),
      created_at: now,
      updated_at: now,
    };
    const columns = Object.keys(row);
    const item = this.#sql
      .exec<Item>(
        `INSERT INTO items (${columns.join(", ")})
         VALUES (${columns.map(() => "?").join(", ")}) RETURNING *`,
        ...Object.values(row),
      )
      .one();

    this.#appendEvent(mutation, id, "created", {
      status: item.status,
      note: item.note,
    });
    mutation.changes.push({ after: item });
    mutation.pruneEvents = true;
    return item;
  }

  updateItem(
    actor: Actor,
    input: UpdateItemInput | LinkedUpdateItemInput,
  ): ItemOperationResult {
    const data =
      input && "link_url" in input
        ? parseInput(LinkedUpdateItemSchema, input)
        : parseInput(UpdateItemSchema, input);
    return this.#mutateItems(actor, (mutation) => {
      for (const field of STEER_FIELDS) {
        if (data[field] !== undefined) {
          requireSteering(
            mutation.actor,
            field === "unlock" ? "unlock fields" : `change ${field}`,
          );
        }
      }
      if ("remove_link" in data && data.remove_link !== undefined) {
        requireSteering(mutation.actor, "remove links");
        if (data.links !== undefined)
          throw new Error(ITEM_LINK_MIXED_EDIT_MESSAGE);
      }
      const item = this.#requireItem(data);
      this.#editItem(mutation, item, data);
      mutation.handoffReply = handoffReply(item);
      return item.id;
    });
  }

  /**
   * Applies one change to several items in a single transaction. Each item
   * goes through updateItem and, for a status, reportProgress, so scope, locks
   * and child moves follow the single-item rules. A failing item is rolled
   * back on its own and reported; unknown IDs are listed in not_found.
   */
  updateItems(
    actor: Actor,
    input: UpdateItemsInput,
  ): BulkItemsOperationResult & { judgingInputs?: JudgingInput[] } {
    const { item_ids, changes } = parseInput(UpdateItemsSchema, input);
    const { status, ...fields } = changes;
    const checked = parseInput(ActorSchema, actor);
    for (const field of ["project", "hidden"] as const) {
      if (fields[field] !== undefined)
        requireSteering(checked, `change ${field}`);
    }
    const outer = !this.#deferredBroadcasts;
    const messages = this.#deferredBroadcasts ?? [];
    const results: BulkItemResult[] = [];
    const not_found: string[] = [];
    const judgingInputs: JudgingInput[] = [];
    const recorded = this.#commandEffects?.length ?? 0;
    const queued = messages.length;
    try {
      this.#deferredBroadcasts = messages;
      this.ctx.storage.transactionSync(() => {
        for (const item_id of item_ids) {
          if (!this.#findItem({ item_id })) {
            not_found.push(item_id);
            continue;
          }
          const effects = this.#commandEffects?.length ?? 0;
          const sent = messages.length;
          try {
            const ignored = new Set<string>();
            const reply: Pick<
              BulkItemResult,
              "handoff_answer" | "handoff_note"
            > = {};
            this.ctx.storage.transactionSync(() => {
              const parts = [];
              if (Object.values(fields).some((value) => value !== undefined))
                parts.push(this.updateItem(checked, { item_id, ...fields }));
              if (status !== undefined) {
                const progress = this.reportProgress(checked, {
                  item_id,
                  status,
                });
                if (progress.judgingInput)
                  judgingInputs.push(progress.judgingInput);
                parts.push(progress);
              }
              for (const result of parts) {
                for (const field of result.ignored_fields) ignored.add(field);
              }
              // The last operation saw the final item state: a terminal status
              // clears the answer, so an earlier operation's copy is stale.
              const last = parts.at(-1);
              if (last?.handoff_answer !== undefined)
                Object.assign(reply, {
                  handoff_answer: last.handoff_answer,
                  handoff_note: last.handoff_note,
                });
            });
            results.push({
              item_id,
              ...(ignored.size > 0 && {
                ignored_fields: [
                  ...ignored,
                ] as BulkItemResult["ignored_fields"],
              }),
              ...reply,
            });
          } catch (error) {
            // The nested transaction rolled this item back; drop what it recorded.
            this.#commandEffects?.splice(effects);
            messages.splice(sent);
            results.push({
              item_id,
              error:
                error instanceof Error
                  ? error.message.slice(0, 200)
                  : "Update failed",
            });
          }
        }
      });
    } catch (error) {
      this.#commandEffects?.splice(recorded);
      messages.splice(queued);
      throw error;
    } finally {
      if (outer) this.#deferredBroadcasts = undefined;
    }
    if (outer) for (const message of messages) this.#broadcast(message);
    return {
      results,
      updated_count: results.filter(({ error }) => !error).length,
      not_found,
      guidance_updated_at: this.getGuidance().guidance_updated_at,
      ...(judgingInputs.length > 0 && { judgingInputs }),
    };
  }

  reportProgress(
    actor: Actor,
    input: ReportProgressInput,
  ): ItemOperationResult & { judgingInput?: JudgingInput } {
    const data = parseInput(ReportProgressSchema, input);
    if (data.blocked_by_id !== undefined && data.status !== "blocked")
      throw new Error('blocked_by_id is only valid with status: "blocked"');
    let judgingInput: JudgingInput | undefined;
    const result = this.#mutateItems(actor, (mutation) => {
      const item = this.#requireItem(data);
      const patch = this.#editPatch(mutation, data, item);
      this.#applyStatus(mutation, patch, data.status, item);
      if (data.blocked_by_id !== undefined)
        patch.blocked_by_reason_id = this.#blockOn(
          mutation,
          item,
          data.blocked_by_id,
        );
      if (data.evidence !== undefined && patch.status !== "done") {
        mutation.ignored.add("evidence");
      }
      mutation.handoffReply = handoffReply({ ...item, ...patch });
      const statusEventId = this.#saveItem(mutation, item, patch, {
        heartbeat: actor.kind === "agent",
        evidence: patch.status === "done" ? data.evidence : undefined,
      });
      if (
        patch.status !== undefined &&
        isTerminalStatus(patch.status) &&
        !isTerminalStatus(item.status)
      )
        mutation.unblocked = unblockedFields(readUnblocked(this.#sql, item.id));
      if (
        mutation.actor.kind === "agent" &&
        patch.status === "done" &&
        statusEventId !== undefined
      ) {
        const criteria = JSON.parse(item.acceptance) as string[];
        if (criteria.length) {
          judgingInput = {
            item_id: item.id,
            status_event_id: statusEventId,
            title: item.title,
            criteria,
            evidence: data.evidence ?? null,
            note: data.note ?? null,
            guidance: mutation.guidance,
          };
        }
      }
      return item.id;
    });
    // The final status shows the agent a block that cleared itself.
    const status = this.#findItem({ item_id: result.item_id })?.status;
    const reported = status ? { ...result, status } : result;
    return judgingInput ? { ...reported, judgingInput } : reported;
  }

  /**
   * Records that a block is about another item: adds the dependency edge
   * (as set_dependency add does) and returns the reason to store.
   */
  #blockOn(mutation: Mutation, item: Item, blockedById: string): string {
    if (blockedById === item.id)
      throw new Error("An item cannot be blocked by itself");
    const prerequisite = this.#findItem({ item_id: blockedById });
    if (!prerequisite) throw new Error("blocked_by_id: Item not found");
    if (isTerminalStatus(prerequisite.status))
      throw new Error(
        `"${prerequisite.title}" is already ${prerequisite.status === "done" ? "done" : "cancelled"}; it cannot block this item`,
      );
    this.#rejectDependencyCycle(item.id, blockedById);
    const added =
      this.#sql.exec(
        "INSERT INTO dependencies (item_id, blocked_by_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
        item.id,
        blockedById,
      ).rowsWritten > 0;
    if (added)
      (mutation.addedDependencies ??= []).push({
        item_id: item.id,
        blocked_by_id: blockedById,
      });
    return blockedById;
  }

  /** Where a blocked item goes when it is unblocked. */
  #unblockedStatus(mutation: Mutation, item: Item): Status {
    return item.last_heartbeat_at !== null &&
      mutation.now.getTime() - timestamp(item.last_heartbeat_at) <=
        UNBLOCK_ACTIVE_MS
      ? "active"
      : "queued";
  }

  /**
   * Clears the blocks that were about an item that was just finished,
   * cancelled or deleted, in the same write. When `only` is given, just that
   * dependent is released: its edge was removed, the others still wait.
   */
  #releaseBlocks(
    mutation: Mutation,
    prerequisite: Item,
    outcome: string,
    skip?: ReadonlySet<string>,
    only?: string,
  ): void {
    const dependents = this.#sql
      .exec<Item>(
        "SELECT * FROM items WHERE blocked_by_reason_id = ?",
        prerequisite.id,
      )
      .toArray();
    for (const dependent of dependents) {
      if (skip?.has(dependent.id)) continue;
      if (only !== undefined && dependent.id !== only) continue;
      const patch: ItemPatch = { blocked_by_reason_id: null };
      if (dependent.status === "blocked") {
        patch.note = `Unblocked: '${prerequisite.title}' ${outcome}.`;
        this.#applyStatus(
          mutation,
          patch,
          this.#unblockedStatus(mutation, dependent),
          dependent,
        );
      }
      this.#saveItem(mutation, dependent, patch);
    }
  }

  /**
   * The person's way out of a block: back to queued, or active when the
   * agent reported in the last hour. Clears the reason and logs who did it.
   */
  unblockItem(actor: Actor, input: ItemIdInput): ItemOperationResult {
    const data = parseInput(ItemIdSchema, input);
    return this.#mutateItems(actor, (mutation) => {
      requireSteering(mutation.actor, "unblock an item");
      const item = this.#requireItem(data);
      if (item.status !== "blocked") throw new Error("Item is not blocked");
      const { actor } = mutation;
      const who =
        actor.user?.name ||
        actor.user?.email ||
        (actor.kind === "agent" ? actor.name : "the user");
      const patch: ItemPatch = {
        note: `Unblocked by ${who}`,
        blocked_by_reason_id: null,
      };
      this.#applyStatus(
        mutation,
        patch,
        this.#unblockedStatus(mutation, item),
        item,
      );
      this.#saveItem(mutation, item, patch);
      return item.id;
    });
  }

  async flagHandoff(
    actor: Actor,
    input: FlagHandoffInput,
    pushCap: number | null = basicPushCap(this.env),
  ): Promise<HandoffOperationResult> {
    const data = parseInput(FlagHandoffSchema, input);
    const vapid = vapidKeys(this.env);
    let delivery:
      | {
          actorName: string;
          user?: WorkspaceUser;
          payload: HandoffPush;
          subscriptions: PushRow[];
        }
      | undefined;
    let notification: HandoffOperationResult["notification"];
    const result = this.#mutateItems(actor, (mutation) => {
      const item = this.#requireItem(data);
      const agent = mutation.actor.kind === "agent" ? mutation.actor : null;
      // Command-bar handoffs are already bounded by the command rate limits.
      const fromCommand = mutation.actor.kind === "command";
      const notify = data.notify === true && (agent !== null || fromCommand);
      this.#saveItem(
        mutation,
        item,
        {
          handoff: 1,
          handoff_note: data.note,
          handoff_options: JSON.stringify(data.options ?? []),
          handoff_answer: null,
          handoff_answered_at: null,
        },
        { notify },
      );

      if (notify) {
        const tokenId = agent?.token_id;
        const subscriptions =
          vapid && (tokenId || fromCommand)
            ? this.#sql
                .exec<PushRow>("SELECT endpoint, keys FROM push_subscriptions")
                .toArray()
            : [];
        if (!subscriptions.length || (!tokenId && !fromCommand)) {
          notification = "unavailable";
        } else if (
          tokenId &&
          pushCap !== null &&
          !this.#reservePush(tokenId, mutation.now.getTime(), pushCap)
        ) {
          notification = "rate_limited";
        } else {
          notification = "queued";
          delivery = {
            actorName: agent ? agent.name : "Command bar",
            user: mutation.actor.user,
            payload: {
              title: item.title,
              body: data.note,
              url: `/?item=${encodeURIComponent(item.id)}`,
            },
            subscriptions,
          };
        }
      }
      return item.id;
    });
    if (delivery && this.#commandEffects) {
      // A queued notification cannot be recalled, so the command loses its Undo.
      for (const effect of this.#commandEffects) delete effect.undo;
      if (!this.#commandEffects.length) {
        this.#commandEffects.push({
          changes: [{ type: "item", id: data.item_id }],
        });
      }
    }
    if (delivery && vapid) {
      this.ctx.waitUntil(
        this.#notifyHandoff(
          delivery.actorName,
          delivery.user,
          data.item_id,
          delivery.payload,
          delivery.subscriptions,
          vapid,
        ),
      );
    }
    return notification ? { ...result, notification } : result;
  }

  getPushStatus(input: PushSubscriptionInput): { registered: boolean } {
    const { endpoint, keys } = parseInput(PushSubscriptionSchema, input);
    return {
      registered: this.#hasPushSubscription(endpoint, JSON.stringify(keys)),
    };
  }

  subscribePush(input: PushSubscriptionInput): { ok: true } {
    const { endpoint, keys } = parseInput(PushSubscriptionSchema, input);
    this.#sql.exec(
      `INSERT INTO push_subscriptions (endpoint, keys) VALUES (?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET keys = excluded.keys
       WHERE push_subscriptions.keys <> excluded.keys`,
      endpoint,
      JSON.stringify(keys),
    );
    return { ok: true };
  }

  unsubscribePush(input: { endpoint: string }): { ok: true } {
    const { endpoint } = parseInput(PushEndpointSchema, input);
    this.#sql.exec(
      "DELETE FROM push_subscriptions WHERE endpoint = ?",
      endpoint,
    );
    return { ok: true };
  }

  #hasPushSubscription(endpoint: string, keys: string): boolean {
    return (
      this.#sql
        .exec(
          "SELECT 1 FROM push_subscriptions WHERE endpoint = ? AND keys = ?",
          endpoint,
          keys,
        )
        .toArray().length > 0
    );
  }

  #reservePush(tokenId: string, now: number, cap: number): boolean {
    const row = this.#sql
      .exec<{ attempts: string | null }>(
        `SELECT attempts FROM tokens
       LEFT JOIN push_rate_limits ON push_rate_limits.token_id = tokens.id
       WHERE tokens.id = ?`,
        tokenId,
      )
      .toArray()[0];
    if (!row) return false;
    const cutoff = now - 60 * 60 * 1000;
    const attempts: number[] =
      row.attempts === null ? [] : JSON.parse(row.attempts);
    const recent = attempts.filter((at) => at > cutoff);
    if (recent.length >= cap) return false;

    // Reserve once per handoff fan-out, before delivery. Failed attempts also use
    // quota so provider failures can't turn into unbounded outbound requests.
    this.#sql.exec(
      `INSERT INTO push_rate_limits (token_id, attempts) VALUES (?, ?)
       ON CONFLICT (token_id) DO UPDATE SET attempts = excluded.attempts`,
      tokenId,
      JSON.stringify([...recent, now]),
    );
    return true;
  }

  answerHandoff(actor: Actor, input: AnswerHandoffInput): ItemOperationResult {
    const data = parseInput(AnswerHandoffSchema, input);
    return this.#mutateItems(actor, (mutation) => {
      requireSteering(mutation.actor, "answer a handoff");
      const item = this.#requireItem(data);
      if (!item.handoff || isTerminalStatus(item.status)) {
        throw new Error("Item has no open handoff to answer");
      }
      const patch: ItemPatch = {
        handoff: 0,
        handoff_answer: data.text,
        handoff_answered_at: mutation.now.toISOString(),
      };
      if (item.status === "blocked") {
        this.#applyStatus(mutation, patch, "active", item);
      }
      this.#saveItem(mutation, item, patch, { answered: data.text });
      return item.id;
    });
  }

  clearHandoff(actor: Actor, input: ItemIdInput): ItemOperationResult {
    const data = parseInput(ItemIdSchema, input);
    return this.#mutateItems(actor, (mutation) => {
      requireSteering(mutation.actor, "clear a handoff");
      const item = this.#requireItem(data);
      if (item.handoff_answer === null) {
        this.#saveItem(mutation, item, {
          handoff: 0,
          handoff_note: null,
          handoff_options: "[]",
        });
      }
      return item.id;
    });
  }

  reopenItem(actor: Actor, input: ReopenItemInput): ItemOperationResult {
    const data = parseInput(ReopenItemSchema, input);
    return this.#mutateItems(actor, (mutation) => {
      const item = this.#requireItem(data);
      if (!isTerminalStatus(item.status)) {
        throw new Error("Only done or cancelled items can be reopened");
      }
      const patch: ItemPatch = {
        status: "queued",
        completed_at: null,
        completed_band: null,
        reopen_count: item.reopen_count + 1,
        reopen_reason: data.reason,
      };
      this.#scheduleToday(mutation, patch, item);
      this.#saveItem(mutation, item, patch, { reopened: true });
      return item.id;
    });
  }

  /**
   * Reverts a person's own recent finish (done or cancelled) without counting
   * it as a reopen: the schedule, reopen count and reason stay as they were.
   */
  undoFinish(actor: Actor, input: ItemIdInput): ItemOperationResult {
    const data = parseInput(ItemIdSchema, input);
    return this.#mutateItems(actor, (mutation) => {
      const item = this.#requireItem(data);
      const last = this.#sql
        .exec<{
          at: string;
          actor: string;
          actor_user: string | null;
          detail: string;
        }>(
          "SELECT at, actor, actor_user, detail FROM events WHERE item_id = ? AND kind = 'status' ORDER BY id DESC LIMIT 1",
          item.id,
        )
        .toArray()[0];
      const detail =
        last && (JSON.parse(last.detail) as { old?: Status; new?: Status });
      const user = mutation.actor.user;
      const sameActor =
        last !== undefined &&
        (user
          ? last.actor_user !== null &&
            (JSON.parse(last.actor_user) as { id?: string }).id === user.id
          : last.actor_user === null && last.actor === "human");
      if (
        mutation.actor.kind !== "human" ||
        !detail?.old ||
        !detail.new ||
        !sameActor ||
        isTerminalStatus(detail.old) ||
        !isTerminalStatus(detail.new) ||
        detail.new !== item.status ||
        mutation.now.getTime() - timestamp(last.at) > UNDO_FINISH_WINDOW_MS
      ) {
        throw new Error(
          "This can no longer be undone. Reopen it from history instead.",
        );
      }
      this.#saveItem(mutation, item, {
        status: detail.old,
        completed_at: null,
        completed_band: null,
      });
      return item.id;
    });
  }

  deleteItem(actor: Actor, input: ItemIdInput): ItemOperationResult {
    const data = parseInput(ItemIdSchema, input);
    let deleted_count = 0;
    const result = this.#mutateItems(actor, (mutation) => {
      requireSteering(mutation.actor, "delete an item. Cancel it instead");
      const item = this.#requireItem(data);
      const removed = [item, ...this.#descendants(item.id)];
      deleted_count = removed.length;
      mutation.changes.push(...removed.map((before) => ({ before })));
      if (this.ctx.getWebSockets().length > 0) {
        const ids = new Set(removed.map(({ id }) => id));
        mutation.removedDependencies = this.listDependencies().filter(
          ({ item_id, blocked_by_id }) =>
            ids.has(item_id) || ids.has(blocked_by_id),
        );
      }
      const ids = new Set(removed.map(({ id }) => id));
      for (const gone of removed)
        this.#releaseBlocks(mutation, gone, "was deleted", ids);
      this.#sql.exec("DELETE FROM items WHERE id = ?", item.id);
      mutation.pruneEvents = true;
      return item.id;
    });
    this.#scheduleAttachmentCleanup();
    // `items` also lists the dependents the delete unblocked; count only the removed.
    return { ...result, deleted_count };
  }

  /**
   * Blocks not yet written because the rule was counted less than a minute
   * ago, with the agent of the latest one. Written by the next block or the
   * next read of the rules once the minute has passed.
   */
  readonly #pendingBlocks = new Map<
    string,
    { count: number; agent: string | null }
  >();

  listUnwantedRules(): UnwantedRule[] {
    // The flush clears what it wrote first, so the broadcast's own read is a no-op.
    if (this.#flushUnwantedBlocks()) this.#broadcastSettings();
    return this.#sql
      .exec<UnwantedRule>(
        "SELECT * FROM unwanted_rules ORDER BY created_at, rowid",
      )
      .toArray();
  }

  #findUnwantedRule(id: string): UnwantedRule | undefined {
    return this.#sql
      .exec<UnwantedRule>("SELECT * FROM unwanted_rules WHERE id = ?", id)
      .toArray()[0];
  }

  /** Teaches Heed a kind of item agents must not add. Returns an existing rule with the same text. */
  addUnwantedRule(
    actor: Actor,
    input: AddUnwantedRuleInput,
  ): { rule: UnwantedRule; created: boolean } {
    requireSteering(parseInput(ActorSchema, actor), "change not-wanted rules");
    const data = parseInput(AddUnwantedRuleSchema, input);
    const rules = this.listUnwantedRules();
    const same = rules.find(
      ({ text }) => text.toLowerCase() === data.text.toLowerCase(),
    );
    if (same) return { rule: same, created: false };
    if (rules.length >= MAX_UNWANTED_RULES)
      throw new Error(
        `A workspace can have at most ${MAX_UNWANTED_RULES} not-wanted rules. Remove one first.`,
      );
    const rule = this.#sql
      .exec<UnwantedRule>(
        `INSERT INTO unwanted_rules (id, text, example_title, external_key, created_at)
         VALUES (?, ?, ?, ?, ?) RETURNING *`,
        crypto.randomUUID().replaceAll("-", "").slice(0, 16),
        data.text,
        data.example_title ?? null,
        data.external_key ?? null,
        new Date().toISOString(),
      )
      .one();
    this.#commandEffects?.push({
      changes: [{ type: "unwanted_rule", id: rule.id }],
      undo: { type: "unwanted-rule", before: null, after: rule },
    });
    this.#broadcastSettings();
    return { rule, created: true };
  }

  updateUnwantedRule(
    actor: Actor,
    input: z.input<typeof UpdateUnwantedRuleSchema>,
  ): UnwantedRule {
    requireSteering(parseInput(ActorSchema, actor), "change not-wanted rules");
    const { rule_id, text } = parseInput(UpdateUnwantedRuleSchema, input);
    const before = this.#findUnwantedRule(rule_id);
    if (!before) throw new Error("Not-wanted rule not found");
    if (before.text === text) return before;
    const rule = this.#sql
      .exec<UnwantedRule>(
        "UPDATE unwanted_rules SET text = ? WHERE id = ? RETURNING *",
        text,
        rule_id,
      )
      .one();
    this.#commandEffects?.push({
      changes: [{ type: "unwanted_rule", id: rule.id }],
      undo: { type: "unwanted-rule", before, after: rule },
    });
    this.#broadcastSettings();
    return rule;
  }

  removeUnwantedRule(
    actor: Actor,
    input: z.input<typeof UnwantedRuleIdSchema>,
  ): UnwantedRule {
    requireSteering(parseInput(ActorSchema, actor), "change not-wanted rules");
    const { rule_id } = parseInput(UnwantedRuleIdSchema, input);
    const rule = this.#sql
      .exec<UnwantedRule>(
        "DELETE FROM unwanted_rules WHERE id = ? RETURNING *",
        rule_id,
      )
      .toArray()[0];
    if (!rule) throw new Error("Not-wanted rule not found");
    this.#pendingBlocks.delete(rule_id);
    this.#commandEffects?.push({
      changes: [{ type: "unwanted_rule", id: rule.id }],
      undo: { type: "unwanted-rule", before: rule, after: null },
    });
    this.#broadcastSettings();
    return rule;
  }

  /**
   * Decides what an agent's add needs before it is written: nothing (no rules,
   * not an agent, or an external_key that updates an existing item), a refusal
   * on an exact match, or a decision-model check with this input.
   */
  screenUnwantedAdd(
    actor: Actor,
    input: AddItemInput,
  ):
    | { kind: "none" }
    | { kind: "exact"; rule: Pick<UnwantedRule, "id" | "text"> }
    | { kind: "model"; request: UnwantedCheckRequest } {
    if (actor.kind !== "agent") return { kind: "none" };
    const data = parseInput(AddItemSchema, input);
    if (this.#findItemByExternalKey(data)) return { kind: "none" };
    const rules = this.listUnwantedRules();
    if (!rules.length) return { kind: "none" };
    const exact = exactUnwantedMatch(rules, data);
    if (exact) return { kind: "exact", rule: exact };
    const parent = data.parent_id
      ? this.#findItem({ item_id: data.parent_id })
      : undefined;
    const projectId =
      parent?.project_id ??
      (data.project !== undefined
        ? this.findProject(data.project, false)?.id
        : (actor.default_project_id ?? INBOX_PROJECT_ID));
    const project = projectId
      ? this.#sql
          .exec<Pick<Project, "name">>(
            "SELECT name FROM projects WHERE id = ?",
            projectId,
          )
          .toArray()[0]?.name
      : data.project;
    return {
      kind: "model",
      request: {
        item: {
          title: data.title,
          note: data.note ?? null,
          project: project ?? null,
          parent_title: parent?.title ?? null,
        },
        rules: rules.map(({ id, text }) => ({ id, text })),
      },
    };
  }

  /**
   * Counts an item a rule kept out. The count is written at most once per
   * rule per minute; blocks in between are held and added to the next write.
   */
  recordUnwantedBlock(ruleId: string, agent: string | null): void {
    const held = this.#pendingBlocks.get(ruleId);
    this.#pendingBlocks.set(ruleId, {
      count: (held?.count ?? 0) + 1,
      agent: agent?.slice(0, 200) ?? held?.agent ?? null,
    });
    if (this.#flushUnwantedBlocks()) this.#broadcastSettings();
  }

  /**
   * Writes held blocks for rules whose last write is at least a minute old.
   * Runs on every block and every read of the rules (get_canvas, export,
   * settings, the next agent add), so a held count is not left behind while
   * the object stays awake. Returns whether anything was written.
   */
  #flushUnwantedBlocks(): boolean {
    if (!this.#pendingBlocks.size) return false;
    const now = Date.now();
    let wrote = false;
    for (const [ruleId, { count, agent }] of this.#pendingBlocks) {
      const rule = this.#findUnwantedRule(ruleId);
      if (!rule) {
        this.#pendingBlocks.delete(ruleId);
        continue;
      }
      if (
        rule.last_blocked_at &&
        now - Date.parse(rule.last_blocked_at) < UNWANTED_BLOCK_WRITE_MS
      )
        continue;
      this.#pendingBlocks.delete(ruleId);
      this.#sql.exec(
        `UPDATE unwanted_rules SET blocked_count = blocked_count + ?,
           last_blocked_at = ?, last_blocked_agent = ? WHERE id = ?`,
        count,
        new Date(now).toISOString(),
        agent ?? rule.last_blocked_agent,
        ruleId,
      );
      wrote = true;
    }
    return wrote;
  }

  /** "Keep": the user wants an item that was marked as possibly unwanted. */
  keepItem(actor: Actor, input: ItemIdInput): ItemOperationResult {
    const data = parseInput(ItemIdSchema, input);
    return this.#mutateItems(actor, (mutation) => {
      requireSteering(mutation.actor, "keep an item");
      const item = this.#requireItem(data);
      if (item.unwanted_mark)
        this.#saveItem(mutation, item, { unwanted_mark: null });
      return item.id;
    });
  }

  /** "Delete · not wanted": deletes a marked item and counts it towards its rule. */
  deleteUnwantedItem(actor: Actor, input: ItemIdInput): ItemOperationResult {
    const data = parseInput(ItemIdSchema, input);
    const item = this.#requireItem(data);
    const result = this.deleteItem(actor, data);
    const mark = readUnwantedMark(item.unwanted_mark);
    if (mark) this.recordUnwantedBlock(mark.rule_id, item.agent_name);
    return result;
  }

  /** The add policy that applies to an agent: its token's, else the workspace's. */
  effectiveAddPolicy(actor: Actor): AddPolicy {
    return (
      (actor.kind === "agent" && tokenAddPolicy(this.#sql, actor.token_id)) ||
      workspaceAddPolicy(this.#sql)
    );
  }

  /**
   * Whether an agent's new item goes in, becomes a suggestion or is dropped.
   * People's own adds, the assistant's adds the user asked for and adds under
   * "Add freely" go in. A sub-item goes in directly when its parent is in
   * Today or This week, or the agent works on the parent, up to five agent
   * sub-items per parent a day; otherwise it follows the policy.
   */
  agentAddDecision(
    actor: Actor,
    input: AddItemInput,
    userRequested = false,
  ): { action: "add" } | { action: "suggest" | "ignore" } {
    if (actor.kind !== "agent") return { action: "add" };
    if (userRequested && actor.scope === "steer" && actor.user)
      return { action: "add" };
    const policy = this.effectiveAddPolicy(actor);
    if (policy === "free") return { action: "add" };
    const data = parseInput(AddItemSchema, input);
    if (data.parent_id) {
      const parent = this.#findItem({ item_id: data.parent_id });
      // A missing parent is refused by the add itself, with its usual error.
      if (!parent) return { action: "add" };
      if (this.#takesAgentSubItem(parent, data.agent_name ?? actor.name))
        return { action: "add" };
    }
    return { action: policy };
  }

  #takesAgentSubItem(parent: Item, agent: string): boolean {
    if (isTerminalStatus(parent.status)) return false;
    const now = Date.now();
    const owned =
      parent.agent_name !== null &&
      parent.agent_name.trim().toLowerCase() === agent.trim().toLowerCase();
    if (!owned) {
      const ancestors = this.#sql
        .exec<Pick<Item, "id" | "parent_id" | "scheduled_on">>(
          `WITH RECURSIVE ancestors(id, parent_id, scheduled_on) AS (
             SELECT id, parent_id, scheduled_on FROM items WHERE id = ?
             UNION
             SELECT i.id, i.parent_id, i.scheduled_on FROM items i
             JOIN ancestors a ON i.id = a.parent_id
           )
           SELECT * FROM ancestors`,
          parent.parent_id,
        )
        .toArray();
      const band = bandsFor(
        [parent],
        new Map(ancestors.map((item) => [item.id, item])),
        now,
        this.getSettings().timezone,
      ).get(parent.id);
      if (band !== "today" && band !== "tomorrow" && band !== "this-week")
        return false;
    }
    const added = this.#sql
      .exec<{ count: number }>(
        `SELECT COUNT(*) AS count FROM items
          WHERE parent_id = ? AND created_by = 'agent' AND created_at > ?`,
        parent.id,
        new Date(now - DAY_MS).toISOString(),
      )
      .one().count;
    return added < MAX_AGENT_SUBITEMS_PER_DAY;
  }

  /**
   * Queues an agent's new item for the user's approval. The same title from
   * the same connection returns the pending suggestion; a connection with too
   * many pending suggestions is told to stop.
   */
  suggestItem(actor: Actor, input: AddItemInput, reason?: string) {
    const agent = parseInput(ActorSchema, actor);
    if (agent.kind !== "agent") throw new Error("Only agents make suggestions");
    const data = parseInput(AddItemSchema, input);
    const now = Date.now();
    const { guidance_updated_at } = this.getGuidance();
    const owner = {
      token_id: agent.token_id ?? null,
      agent: (data.agent_name ?? agent.name).slice(0, 200),
    };
    const result = this.ctx.storage.transactionSync(() => {
      pruneSuggestions(this.#sql, now);
      const same = findSameSuggestion(this.#sql, owner, data.title, now);
      if (same) return { suggestion_id: same, created: false };
      if (
        countPendingSuggestions(this.#sql, owner, now) >=
        MAX_PENDING_SUGGESTIONS
      )
        return null;
      const parent = data.parent_id
        ? this.#requireItem({ item_id: data.parent_id })
        : undefined;
      const project =
        parent || data.project === undefined
          ? undefined
          : this.findProject(data.project, false);
      const suggestion: Suggestion = {
        id: crypto.randomUUID().replaceAll("-", "").slice(0, 16),
        ...owner,
        title: data.title,
        short_title: data.short_title ?? null,
        note: data.note ?? null,
        project_id:
          parent?.project_id ??
          project?.id ??
          (data.project === undefined
            ? (agent.default_project_id ?? INBOX_PROJECT_ID)
            : null),
        project: parent || project ? null : (data.project ?? null),
        parent_id: parent?.id ?? null,
        scheduled_on: data.scheduled_on ?? null,
        priority: data.priority ?? null,
        reason: reason?.trim().slice(0, MAX_SUGGESTION_REASON) || null,
        created_at: new Date(now).toISOString(),
      };
      insertSuggestion(this.#sql, suggestion, data);
      return { suggestion_id: suggestion.id, created: true };
    });
    if (!result)
      return {
        added: false,
        status: "queue_full",
        instruction: QUEUE_FULL_INSTRUCTION,
        guidance_updated_at,
      };
    if (result.created) this.#broadcastSettings();
    return {
      added: false,
      suggested: true,
      suggestion_id: result.suggestion_id,
      instruction: SUGGESTED_INSTRUCTION,
      guidance_updated_at,
    };
  }

  /** The reply to an add the "Ignore new items" policy drops. Stores nothing. */
  ignoredAdd() {
    return {
      added: false,
      status: "rejected_by_policy",
      policy: "ignore",
      instruction: IGNORED_INSTRUCTION,
      guidance_updated_at: this.getGuidance().guidance_updated_at,
    };
  }

  /**
   * Adds a suggested item exactly as the agent asked, with the agent as its
   * creator, through the normal add path; then the suggestion goes.
   */
  acceptSuggestion(
    actor: Actor,
    input: z.input<typeof SuggestionIdSchema>,
  ): ItemOperationResult {
    requireSteering(parseInput(ActorSchema, actor), "accept a suggestion");
    const { suggestion_id } = parseInput(SuggestionIdSchema, input);
    const suggestion = findSuggestion(this.#sql, suggestion_id, Date.now());
    if (!suggestion) throw new Error("Suggestion not found");
    const token = suggestion.token_id
      ? this.#sql
          .exec<Pick<Token, "id" | "label" | "scope" | "default_project_id">>(
            "SELECT id, label, scope, default_project_id FROM tokens WHERE id = ?",
            suggestion.token_id,
          )
          .toArray()[0]
      : undefined;
    const agent: Actor = {
      kind: "agent",
      name: token?.label ?? suggestion.agent,
      scope: token?.scope ?? "report",
      ...(token && { token_id: token.id }),
      default_project_id: token?.default_project_id ?? null,
    };
    // This input was already validated on enqueue (or migrated, with
    // previously stored destinations retained). External adds still validate.
    const result = this.#saveAddedItem(agent, suggestion.input);
    this.#sql.exec("DELETE FROM suggestions WHERE id = ?", suggestion.id);
    this.#broadcastSettings();
    return result;
  }

  /** Dismisses suggestions without a trace. */
  dismissSuggestions(
    actor: Actor,
    input: z.input<typeof DismissSuggestionsSchema>,
  ): { dismissed: number } {
    requireSteering(parseInput(ActorSchema, actor), "dismiss suggestions");
    const { suggestion_ids } = parseInput(DismissSuggestionsSchema, input);
    const dismissed = this.#sql.exec(
      "DELETE FROM suggestions WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(suggestion_ids),
    ).rowsWritten;
    pruneSuggestions(this.#sql, Date.now());
    this.#broadcastSettings();
    return { dismissed };
  }

  #tokenPolicyRow(id: string) {
    return this.#sql
      .exec<{ id: string; label: string; add_policy: AddPolicy | null }>(
        "SELECT id, label, add_policy FROM tokens WHERE id = ?",
        id,
      )
      .toArray()[0];
  }

  /**
   * Sets how one token or connected app takes new items (null follows the
   * workspace), or the workspace default. People only: never an agent tool.
   */
  setAddPolicy(actor: Actor, input: SetAddPolicyInput) {
    const checked = parseInput(ActorSchema, actor);
    if (checked.kind === "agent")
      throw new SteerScopeError("Agents cannot change the add policy.");
    const data = parseInput(SetAddPolicySchema, input);
    let result: {
      token_id: string | null;
      label: string | null;
      before: AddPolicy | null;
      after: AddPolicy | null;
    };
    if ("token_id" in data) {
      const token = this.#tokenPolicyRow(data.token_id);
      if (!token) throw new Error("Token not found");
      this.#sql.exec(
        "UPDATE tokens SET add_policy = ? WHERE id = ?",
        data.policy,
        token.id,
      );
      result = {
        token_id: token.id,
        label: token.label,
        before: token.add_policy,
        after: data.policy,
      };
    } else {
      const before = workspaceAddPolicy(this.#sql);
      this.#sql.exec(
        `INSERT INTO settings (key, value) VALUES ('add_policy', ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        data.policy,
      );
      result = { token_id: null, label: null, before, after: data.policy };
    }
    if (result.before !== result.after)
      this.#commandEffects?.push({
        changes: [
          {
            type: "add_policy",
            ...(result.token_id && { id: result.token_id }),
          },
        ],
        undo: { type: "add-policy", ...result },
      });
    this.#broadcastSettings();
    const workspace = workspaceAddPolicy(this.#sql);
    return {
      ...result,
      effective: result.after ?? workspace,
      effective_label: ADD_POLICY_LABELS[result.after ?? workspace],
    };
  }

  /** Agents' pending suggestions, newest first. */
  listSuggestions(): Suggestion[] {
    return listSuggestions(this.#sql, Date.now());
  }

  /** The tokens and connected apps whose add policy the user can set. */
  addPolicyConnections() {
    return this.#sql
      .exec<{ id: string; label: string; add_policy: AddPolicy | null }>(
        `SELECT t.id, t.label, t.add_policy FROM tokens t
           LEFT JOIN oauth_grants g ON g.id = t.id
          WHERE g.id IS NULL OR g.assistant_user IS NULL
          ORDER BY t.created_at, t.id`,
      )
      .toArray();
  }

  /** The rules agents read next to the guidance, bounded. */
  unwantedRulesForAgents() {
    const rules = this.listUnwantedRules();
    return {
      rules: rules
        .slice(0, UNWANTED_RULES_IN_CONTEXT)
        .map(({ id, text }) => ({ id, text })),
      more: Math.max(0, rules.length - UNWANTED_RULES_IN_CONTEXT),
    };
  }

  listDependencies(): Dependency[] {
    return this.#sql
      .exec<Dependency>(
        "SELECT item_id, blocked_by_id FROM dependencies ORDER BY item_id, blocked_by_id",
      )
      .toArray();
  }

  setDependency(
    actor: Actor,
    input: SetDependencyInput,
  ): DependencyOperationResult {
    const data = parseInput(SetDependencySchema, input);
    const { item_id, blocked_by_id, action } = data;
    let changed = false;
    const result = this.#mutateItems(actor, (mutation) => {
      for (const id of [item_id, blocked_by_id]) {
        const item = this.#requireItem({ item_id: id });
        if (action === "add" && item.status === "cancelled") {
          throw new Error(`Cannot add a dependency for cancelled item ${id}`);
        }
      }
      if (action === "add") {
        this.#rejectDependencyCycle(item_id, blocked_by_id);
        changed =
          this.#sql.exec(
            "INSERT INTO dependencies (item_id, blocked_by_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
            item_id,
            blocked_by_id,
          ).rowsWritten > 0;
      } else {
        changed =
          this.#sql.exec(
            "DELETE FROM dependencies WHERE item_id = ? AND blocked_by_id = ?",
            item_id,
            blocked_by_id,
          ).rowsWritten > 0;
        // A block about this edge has nothing left to wait for.
        const dependent = this.#requireItem({ item_id });
        if (changed && dependent.blocked_by_reason_id === blocked_by_id)
          this.#releaseBlocks(
            mutation,
            this.#requireItem({ item_id: blocked_by_id }),
            "is no longer a prerequisite",
            undefined,
            dependent.id,
          );
      }
      mutation.pruneEvents = changed;
      return item_id;
    });
    if (changed) {
      this.#commandEffects?.push({
        changes: [
          { type: "dependency", id: item_id, blockedById: blocked_by_id },
        ],
        undo: { type: "dependency", ...data },
      });
      this.#broadcast({
        type: action === "add" ? "DEPENDENCY_ADD" : "DEPENDENCY_REMOVE",
        dependency: { item_id, blocked_by_id },
      });
    }
    return { ...result, dependency: changed ? data : null };
  }

  #rejectDependencyCycle(itemId: string, blockedById: string): void {
    const previous = dependencyPaths(
      blockedById,
      (id) =>
        this.#sql
          .exec<Pick<Dependency, "blocked_by_id">>(
            "SELECT blocked_by_id FROM dependencies WHERE item_id = ?",
            id,
          )
          .toArray()
          .map(({ blocked_by_id }) => blocked_by_id),
      itemId,
    );
    if (!previous.has(itemId)) return;
    const path = [itemId];
    for (let id = previous.get(itemId); id !== undefined; id = previous.get(id))
      path.push(id);
    path.push(itemId);
    throw new Error(
      `Dependency would create a cycle: ${path.reverse().join(" -> ")}`,
    );
  }

  async #notifyHandoff(
    actorName: string,
    user: WorkspaceUser | undefined,
    itemId: string,
    data: HandoffPush,
    subscriptions: PushRow[],
    vapid: VapidKeys,
  ): Promise<void> {
    const handoffId = this.#latestHandoffId(itemId);
    const attempts = await Promise.allSettled(
      subscriptions.map(async ({ endpoint, keys }) => {
        const subscription = PushSubscriptionSchema.parse({
          endpoint,
          keys: JSON.parse(keys),
        });
        const payload = await preparePush(
          data,
          { ...subscription, expirationTime: null },
          vapid,
        );
        await this.ctx.storage.sync();

        // A handoff or subscription can change while the payload is prepared.
        if (
          !this.#hasPushSubscription(endpoint, keys) ||
          this.#latestHandoffId(itemId) !== handoffId
        )
          return;

        const response = await fetch(endpoint, {
          ...payload,
          redirect: "manual",
        });
        void response.body?.cancel().catch(() => {});
        if (response.status === 404 || response.status === 410) {
          this.#sql.exec(
            "DELETE FROM push_subscriptions WHERE endpoint = ? AND keys = ?",
            endpoint,
            keys,
          );
        } else if (!response.ok) {
          throw new Error("Push provider rejected delivery");
        }
        return response.ok;
      }),
    );
    const sent = attempts.filter(
      (attempt) => attempt.status === "fulfilled" && attempt.value,
    ).length;
    if (sent) {
      const workspaceId = this.ctx.id.name;
      if (workspaceId)
        recordUsage(this.ctx, this.pushUsage, workspaceId, {
          type: "push",
          count: sent,
        });
      // The item may have been deleted after the request reached the provider.
      this.#sql.exec(
        `INSERT INTO events (item_id, at, actor, kind, detail, actor_user)
         SELECT id, ?, ?, 'notified', ?, ? FROM items WHERE id = ?`,
        new Date().toISOString(),
        user?.name || user?.email || actorName,
        JSON.stringify(data),
        user ? JSON.stringify(user) : null,
        itemId,
      );
    }
    if (attempts.some((attempt) => attempt.status === "rejected")) {
      console.warn("Web Push delivery failed for one or more devices");
    }
  }

  #latestHandoffId(itemId: string): number | undefined {
    return this.#sql
      .exec<{ id: number }>(
        "SELECT id FROM events WHERE item_id = ? AND kind = 'handoff' ORDER BY id DESC LIMIT 1",
        itemId,
      )
      .toArray()[0]?.id;
  }

  #mutateItems(
    input: Actor,
    operation: (mutation: Mutation) => string,
  ): ItemOperationResult {
    const actor = parseInput(ActorSchema, input);
    const { mutation, result } = this.ctx.storage.transactionSync(() => {
      const { timezone, guidance, guidance_updated_at } = this.getSettings();
      const mutation: Mutation = {
        actor,
        now: new Date(),
        timezone,
        guidance,
        changes: [],
        ignored: new Set(),
        pruneEvents: false,
      };
      const item_id = operation(mutation);
      if (mutation.pruneEvents) this.#pruneEvents(mutation.now);
      return {
        mutation,
        result: {
          item_id,
          items: mutation.changes.map(({ before, after }) => after ?? before),
          ignored_fields: [...mutation.ignored],
          ...mutation.handoffReply,
          ...mutation.unblocked,
          guidance_updated_at,
        },
      };
    });
    if (this.#commandEffects && mutation.changes.length) {
      const rows = mutation.changes.flatMap(({ before, after }) => {
        if (!before || !after) return [];
        const fields = (
          Object.keys(after) as (keyof ItemPatch | "updated_at")[]
        ).filter(
          (field) => field !== "updated_at" && before[field] !== after[field],
        );
        return [
          {
            id: after.id,
            before: Object.fromEntries(
              fields.map((field) => [field, before[field]]),
            ),
            after: Object.fromEntries(
              fields.map((field) => [field, after[field]]),
            ),
          },
        ];
      });
      this.#commandEffects.push({
        changes: result.items.map(({ id }) => ({ type: "item", id })),
        undo:
          rows.length === mutation.changes.length
            ? { type: "items", root: result.item_id, rows }
            : undefined,
      });
    }
    this.#broadcastItemChanges(mutation);
    return result;
  }

  #broadcastItemChanges(mutation: Mutation): void {
    const {
      changes,
      now,
      addedDependencies,
      removedDependencies,
      throttledHeartbeat,
    } = mutation;
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return;
    for (const dependency of addedDependencies ?? []) {
      this.#broadcast({ type: "DEPENDENCY_ADD", dependency }, sockets);
    }
    if (changes.length === 0 && !throttledHeartbeat) return;

    const time = now.getTime();
    const upserts = new Map<string, Item>();
    const removed = new Set<string>();
    const parents = new Set<string>();
    for (const dependency of removedDependencies ?? []) {
      this.#broadcast({ type: "DEPENDENCY_REMOVE", dependency }, sockets);
    }
    for (const { before, after } of changes) {
      if (after && isCanvasItem(after, time)) {
        upserts.set(after.id, after);
      } else if (before && (!after || isCanvasItem(before, time))) {
        removed.add(before.id);
        this.#broadcast({ type: "ITEM_REMOVE", item_id: before.id }, sockets);
      }

      const oldParent =
        before?.status === "cancelled" ? null : (before?.parent_id ?? null);
      const newParent =
        after?.status === "cancelled" ? null : (after?.parent_id ?? null);
      if (
        oldParent !== newParent ||
        (before?.status === "done") !== (after?.status === "done")
      ) {
        if (oldParent) parents.add(oldParent);
        if (newParent) parents.add(newParent);
      }
    }
    if (throttledHeartbeat && isCanvasItem(throttledHeartbeat, time)) {
      upserts.set(throttledHeartbeat.id, throttledHeartbeat);
    }
    for (const id of parents) {
      if (upserts.has(id) || removed.has(id)) continue;
      const parent = this.#findItem({ item_id: id });
      if (parent && isCanvasItem(parent, time)) upserts.set(id, parent);
    }
    if (upserts.size) {
      const counts = this.#childCounts();
      for (const item of upserts.values()) {
        this.#broadcast(
          {
            type: "ITEM_UPSERT",
            item: {
              ...item,
              progress: counts.get(item.id) ?? { done: 0, total: 0 },
            },
          },
          sockets,
        );
      }
    }
  }

  #findItem({
    item_id,
    external_key,
    link_url,
  }: {
    item_id?: string;
    external_key?: string;
    link_url?: string;
  }): Item | undefined {
    if (link_url !== undefined) {
      const matches = this.#sql
        .exec<Item>(
          `SELECT i.* FROM items i WHERE EXISTS (
             SELECT 1 FROM json_each(i.links) link
             WHERE json_extract(link.value, '$.url') = ?
           ) LIMIT 2`,
          link_url,
        )
        .toArray();
      if (matches.length > 1)
        throw new Error("More than one item has this link. Use its item_id.");
      return matches[0];
    }
    return (
      item_id !== undefined
        ? this.#sql.exec<Item>("SELECT * FROM items WHERE id = ?", item_id)
        : this.#sql.exec<Item>(
            "SELECT * FROM items WHERE external_key = ?",
            external_key!,
          )
    ).toArray()[0];
  }

  #requireItem(selector: {
    item_id?: string;
    external_key?: string;
    link_url?: string;
  }): Item {
    const item = this.#findItem(selector);
    if (!item) throw new Error("Item not found");
    return item;
  }

  #descendants(id: string): Item[] {
    return this.#sql
      .exec<Item>(
        `WITH RECURSIVE descendants(id) AS (
         SELECT id FROM items WHERE parent_id = ?
         UNION ALL
         SELECT items.id FROM items JOIN descendants ON items.parent_id = descendants.id
       )
       SELECT items.* FROM items JOIN descendants USING (id) ORDER BY depth, id`,
        id,
      )
      .toArray();
  }

  #placement(mutation: Mutation, input: ItemEdit, current?: Item) {
    const parent_id =
      input.parent_id === undefined
        ? (current?.parent_id ?? null)
        : input.parent_id;
    const parent =
      parent_id === null
        ? undefined
        : this.#requireItem({ item_id: parent_id });
    const defaultProject =
      mutation.actor.kind === "agent"
        ? mutation.actor.default_project_id
        : null;
    // A project may be given by name as well as by ID.
    const project_id =
      parent?.project_id ??
      (input.project === undefined
        ? undefined
        : this.findProject(input.project).id) ??
      current?.project_id ??
      defaultProject ??
      INBOX_PROJECT_ID;

    if (
      !parent &&
      project_id !== current?.project_id &&
      !this.#sql
        .exec("SELECT 1 FROM projects WHERE id = ?", project_id)
        .toArray().length
    ) {
      throw new Error("Project not found");
    }
    const depth = parent ? parent.depth + 1 : 1;
    if (depth > 3) throw new Error(DEPTH_ERROR);
    return { parent_id, project_id, depth };
  }

  #editItem(
    mutation: Mutation,
    item: Item,
    input: ItemEdit,
    options?: { heartbeat: boolean },
  ): void {
    const patch = this.#editPatch(mutation, input, item);
    const move =
      input.parent_id !== undefined || input.project !== undefined
        ? this.#moveItem(mutation, item, input)
        : undefined;
    Object.assign(patch, move?.placement);

    this.#applyStatus(mutation, patch, input.status, item);
    this.#saveItem(mutation, item, patch, options);
    if (!move) return;

    const { placement, descendants } = move;
    for (const child of descendants) {
      this.#saveItem(mutation, child, {
        depth: child.depth + placement.depth - item.depth,
        project_id: placement.project_id,
      });
    }
  }

  #moveItem(mutation: Mutation, item: Item, input: ItemEdit) {
    // An add retry may repeat its existing placement. Any actual project move needs steering.
    if (
      input.project !== undefined &&
      input.project !== item.project_id &&
      !input.parent_id
    ) {
      requireSteering(mutation.actor, "change project");
    }
    if (input.parent_id === item.id)
      throw new Error("Parent would create an item cycle");
    const descendants =
      input.parent_id !== undefined && input.parent_id !== item.parent_id
        ? this.#descendants(item.id)
        : undefined;
    if (descendants?.some((child) => child.id === input.parent_id)) {
      throw new Error("Parent would create an item cycle");
    }

    const placement = this.#placement(mutation, input, item);
    const changesProject = placement.project_id !== item.project_id;
    if (changesProject) requireSteering(mutation.actor, "change project");
    if (
      descendants?.some(
        (child) => child.depth + placement.depth - item.depth > 3,
      )
    ) {
      throw new Error(DEPTH_ERROR);
    }
    return {
      placement,
      descendants:
        descendants ?? (changesProject ? this.#descendants(item.id) : []),
    };
  }

  #editPatch(mutation: Mutation, input: ItemEdit, item?: Item): ItemPatch {
    const patch: ItemPatch = {};
    for (const field of [
      "title",
      "short_title",
      "time_type",
      "time_at",
      "note",
      "kept_on",
    ] as const) {
      const value = input[field];
      if (value !== undefined) Object.assign(patch, { [field]: value });
    }
    if (
      item?.short_title &&
      input.title !== undefined &&
      input.title !== item.title &&
      input.short_title === undefined
    )
      patch.short_title = null;
    if (input.links !== undefined || input.remove_link !== undefined) {
      const current = readItemLinks(item?.links ?? "[]");
      patch.links = JSON.stringify(
        input.remove_link === undefined
          ? mergeItemLinks(current, input.links!)
          : removeItemLink(current, input.remove_link),
      );
    }
    if (input.tags !== undefined) patch.tags = JSON.stringify(input.tags);
    if (input.hidden !== undefined) patch.hidden = input.hidden ? 1 : 0;
    if (input.agent_name !== undefined) patch.agent_name = input.agent_name;
    const locked = LockableFieldSchema.array().parse(
      JSON.parse(item?.locked_fields ?? "[]"),
    );
    const nextLocks = new Set(locked);
    for (const field of LockableFieldSchema.options) {
      const value = input[field];
      if (value === undefined) continue;
      if (isReport(mutation.actor) && nextLocks.has(field)) {
        mutation.ignored.add(field);
        continue;
      }
      Object.assign(patch, {
        [field]:
          field === "layout_pos" || field === "acceptance"
            ? JSON.stringify(value)
            : value,
      });
      if (!isReport(mutation.actor)) nextLocks.add(field);
    }
    if (input.unlock !== undefined) nextLocks.delete(input.unlock);
    const serialized = JSON.stringify([...nextLocks]);
    if (serialized !== JSON.stringify(locked)) patch.locked_fields = serialized;
    return patch;
  }

  #applyStatus(
    mutation: Mutation,
    patch: ItemPatch,
    status?: Status,
    item?: Item,
  ): void {
    if (status === undefined || status === (item?.status ?? "queued")) return;
    if (item && isTerminalStatus(item.status) && !isTerminalStatus(status)) {
      throw new Error(
        "Use reopenItem with a reason to reopen a done or cancelled item",
      );
    }
    patch.status = status;
    // A block's reason lasts only as long as the block.
    if (item?.blocked_by_reason_id) patch.blocked_by_reason_id = null;
    if (isTerminalStatus(status)) {
      patch.handoff_answer = null;
      patch.handoff_answered_at = null;
    }
    if (status === "done") {
      const placement = { ...item, ...patch };
      const ancestors = new Map<string, Item>();
      let parentId = placement.parent_id;
      while (parentId) {
        const parent = this.#findItem({ item_id: parentId });
        if (!parent) break;
        ancestors.set(parentId, parent);
        parentId = parent.parent_id;
      }
      patch.completed_at = mutation.now.toISOString();
      patch.completed_band = completionBand(
        {
          id: item?.id ?? "",
          parent_id: placement.parent_id ?? null,
          scheduled_on: placement.scheduled_on ?? null,
          time_at: placement.time_at ?? null,
          completed_at: null,
          status: item?.status ?? "queued",
        },
        ancestors,
        mutation.now.getTime(),
        mutation.timezone,
      );
    } else if (item?.status === "done") {
      patch.completed_at = null;
      patch.completed_band = null;
    }

    const schedule =
      patch.scheduled_on === undefined
        ? item?.scheduled_on
        : patch.scheduled_on;
    if (status === "active" && schedule == null)
      this.#scheduleToday(mutation, patch, item);
  }

  #scheduleToday(mutation: Mutation, patch: ItemPatch, item?: Item): void {
    if (
      isReport(mutation.actor) &&
      item &&
      LockableFieldSchema.array()
        .parse(JSON.parse(item.locked_fields))
        .includes("scheduled_on")
    ) {
      mutation.ignored.add("scheduled_on");
    } else {
      patch.scheduled_on = today(mutation);
    }
  }

  #saveItem(
    mutation: Mutation,
    item: Item,
    patch: ItemPatch,
    options: {
      heartbeat?: boolean;
      notify?: boolean;
      reopened?: boolean;
      evidence?: string;
      answered?: string;
    } = {},
  ): number | undefined {
    // "Keep today" lasts until the item is rescheduled or finished.
    if (
      item.kept_on &&
      patch.kept_on === undefined &&
      ((patch.scheduled_on !== undefined &&
        patch.scheduled_on !== item.scheduled_on) ||
        (patch.status !== undefined && isTerminalStatus(patch.status)))
    )
      patch.kept_on = null;
    const changes = (Object.keys(patch) as (keyof ItemPatch)[]).filter(
      (field) => patch[field] !== item[field],
    );
    const meaningful = changes.length > 0;
    const now = mutation.now.toISOString();
    if (
      options.heartbeat &&
      (meaningful ||
        item.last_heartbeat_at === null ||
        mutation.now.getTime() - timestamp(item.last_heartbeat_at) >=
          HEARTBEAT_INTERVAL_MS)
    ) {
      changes.push("last_heartbeat_at");
      patch.last_heartbeat_at = now;
    }

    let updated = item;
    if (changes.length > 0) {
      const assignments = changes.map((field) => `${field} = ?`);
      const values = changes.map((field) => patch[field]!);
      if (meaningful) {
        assignments.push("updated_at = ?");
        values.push(now);
      }
      updated = this.#sql
        .exec<Item>(
          `UPDATE items SET ${assignments.join(", ")} WHERE id = ? RETURNING *`,
          ...values,
          item.id,
        )
        .one();
      mutation.changes.push({ before: item, after: updated });
      if (!isTerminalStatus(item.status) && isTerminalStatus(updated.status))
        this.#releaseBlocks(
          mutation,
          updated,
          updated.status === "done" ? "was finished" : "was cancelled",
        );
    } else if (options.heartbeat) {
      mutation.throttledHeartbeat = { ...item, last_heartbeat_at: now };
    }
    if (meaningful || options.notify) mutation.pruneEvents = true;

    if (options.answered !== undefined) {
      this.#appendEvent(mutation, item.id, "answered", {
        text: options.answered,
      });
      return;
    }

    const statusEventId =
      item.status !== updated.status
        ? this.#appendEvent(mutation, item.id, "status", {
            old: item.status,
            new: updated.status,
            evidence: options.evidence,
          })
        : undefined;
    if (item.note !== updated.note) {
      this.#appendEvent(mutation, item.id, "note", {
        old: item.note,
        new: updated.note,
      });
    }
    if (
      item.handoff !== updated.handoff ||
      item.handoff_note !== updated.handoff_note ||
      item.handoff_options !== updated.handoff_options ||
      options.notify
    ) {
      this.#appendEvent(mutation, item.id, "handoff", {
        handoff: Boolean(updated.handoff),
        note: updated.handoff_note,
        notify: options.notify ?? false,
      });
    }
    if (options.reopened) {
      this.#appendEvent(mutation, item.id, "reopened", {
        reason: updated.reopen_reason,
      });
    }
    const moves = MOVE_FIELDS.filter((field) => item[field] !== updated[field]);
    if (moves.length > 0) {
      this.#appendEvent(
        mutation,
        item.id,
        "moved",
        Object.fromEntries(
          moves.map((field) => [
            field,
            { old: item[field], new: updated[field] },
          ]),
        ),
      );
    }
    return statusEventId;
  }

  #appendEvent(
    mutation: Mutation,
    id: string,
    kind: EventKind,
    detail: object,
  ): number {
    const { actor } = mutation;
    return this.#insertEvent(
      id,
      mutation.now,
      actor.user ?? (actor.kind === "agent" ? actor.name : "human"),
      kind,
      detail,
    ).id;
  }

  #insertEvent(
    item_id: string,
    now: Date,
    actor: Event["actor"],
    kind: EventKind,
    value: object,
  ): Event {
    const at = now.toISOString();
    const detail = JSON.stringify(value);
    const { id } = this.#sql
      .exec<{ id: number }>(
        "INSERT INTO events (item_id, at, actor, kind, detail, actor_user) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
        item_id,
        at,
        typeof actor === "string"
          ? actor
          : actor.name || actor.email || "human",
        kind,
        detail,
        typeof actor === "string" ? null : JSON.stringify(actor),
      )
      .one();
    return { id, item_id, at, actor, kind, detail };
  }

  #pruneEvents(now: Date): void {
    const lastPrune = this.#sql
      .exec<{ value: string }>(
        "SELECT value FROM settings WHERE key = 'events_pruned_at'",
      )
      .toArray()[0]?.value;
    if (lastPrune && now.getTime() - timestamp(lastPrune) < DAY_MS) return;

    const cutoff = new Date(now.getTime() - 90 * DAY_MS).toISOString();
    this.#sql.exec(
      "DELETE FROM events WHERE julianday(at) < julianday(?)",
      cutoff,
    );
    // Expired suggestions are never listed; this only reclaims their rows.
    pruneSuggestions(this.#sql, now.getTime());
    this.#scheduleAttachmentCleanup();
    this.#sql.exec(
      `INSERT INTO settings (key, value) VALUES ('events_pruned_at', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      now.toISOString(),
    );
  }
}
