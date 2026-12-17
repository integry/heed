import { ShortcutListSchema } from "./shortcuts.js";
import { z } from "zod";
import { ProjectCodeSchema, TagShapesSchema } from "./project-identity.js";
import { UnwantedRuleSchema } from "./unwanted.js";
import { AddPolicySchema, SuggestionSchema } from "./suggestions.js";

export const StatusSchema = z.enum([
  "queued",
  "active",
  "blocked",
  "done",
  "cancelled",
]);
export const TimeTypeSchema = z.enum(["flexible", "fixed", "deadline"]);
export const RadarBandSchema = z.enum([
  "today",
  "this-week",
  "later",
  "backlog",
]);
export type RadarBand = z.infer<typeof RadarBandSchema>;
export const ScopeSchema = z.enum(["report", "steer"]);
export const EventKindSchema = z.enum([
  "created",
  "status",
  "note",
  "handoff",
  "answered",
  "reopened",
  "moved",
  "notified",
  "judged",
  "judge_feedback",
]);

export const DEFAULT_WORKSPACE_ID = "default";
export const INBOX_PROJECT_ID = "inbox";
export const MAX_GUIDANCE_LENGTH = 2_000;

export const TimezoneSchema = z.string().refine((value) => {
  // Intl also accepts numeric offsets in newer runtimes.
  if (!/^[a-z]/i.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, "Expected an IANA timezone name");

export const GuidanceTextSchema = z
  .string()
  .refine(
    (value) =>
      value.length <= MAX_GUIDANCE_LENGTH ||
      (value.length <= MAX_GUIDANCE_LENGTH * 2 &&
        [...value].length <= MAX_GUIDANCE_LENGTH),
    `Guidance must be at most ${MAX_GUIDANCE_LENGTH} characters`,
  );

export const GuidanceSchema = z.object({
  guidance: GuidanceTextSchema,
  guidance_updated_at: z.iso.datetime().nullable(),
});

export const SettingsSchema = GuidanceSchema.extend({
  shortcuts: ShortcutListSchema.optional(),
  schema_version: z.int().positive(),
  timezone: TimezoneSchema,
  /** API tokens used at least once, plus currently connected apps. */
  agents_connected: z.int().nonnegative().optional(),
  /** Bubble shapes by lower-case item tag. */
  tag_shapes: TagShapesSchema.optional(),
  /** Kinds of items agents must not add, sent to browsers. */
  unwanted_rules: z.array(UnwantedRuleSchema).optional(),
  /** How agents' new items are taken unless a token overrides it. */
  add_policy: AddPolicySchema.optional(),
  /** Agents' pending suggestions, newest first, sent to browsers. */
  suggestions: z.array(SuggestionSchema).optional(),
});

export const SettingSchema = z.object({
  key: z.string(),
  value: z.string(),
});

const sqliteFlag = z.union([z.literal(0), z.literal(1)]);
const nullableText = z.string().nullable();
export const MAX_PROJECT_LOGO_LENGTH = 16 * 1024;
const projectLogo = z
  .string()
  .max(MAX_PROJECT_LOGO_LENGTH)
  .regex(
    /^data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+={0,2}$/,
    "Use a WebP or PNG data URL",
  )
  .nullable();

// These schemas describe SQLite rows, including JSON columns stored as text.
export const ProjectSchema = z.object({
  area: nullableText.optional(),
  id: z.string(),
  name: z.string(),
  color: nullableText,
  /** Badge code; null derives one from the name. */
  code: nullableText.optional(),
  logo: projectLogo.optional(),
  sort: z.int(),
  hidden: sqliteFlag,
});

export const UpdateProjectSchema = ProjectSchema.omit({
  id: true,
  area: true,
})
  .extend({ code: ProjectCodeSchema.nullable() })
  .partial()
  .strict();
export const CreateProjectSchema = UpdateProjectSchema.required({ name: true });

export const ShortTitleSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (value) => [...value].length <= 24,
    "Short title must be at most 24 characters",
  )
  .meta({ maxLength: 24 });

export const ItemSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  parent_id: nullableText,
  external_key: nullableText,
  title: z.string(),
  short_title: ShortTitleSchema.nullish(),
  tags: z.string(),
  acceptance: z.string(),
  depth: z.int().min(1).max(3),
  priority: z.int().min(1).max(10),
  scheduled_on: z.iso.date().nullable(),
  /**
   * The day (in the workspace timezone) the user last chose "Keep today" in
   * the rolled-over review. It hides the item from review for three days
   * without resetting its age.
   */
  kept_on: z.iso.date().nullable(),
  sort_key: z.number().nullable(),
  layout_pos: z.string(),
  locked_fields: z.string(),
  time_type: TimeTypeSchema,
  time_at: nullableText,
  status: StatusSchema,
  handoff: sqliteFlag,
  handoff_note: nullableText,
  handoff_options: z.string(),
  handoff_answer: nullableText,
  handoff_answered_at: nullableText,
  reopen_count: z.int().nonnegative(),
  reopen_reason: nullableText,
  agent_name: nullableText,
  created_by: z.enum(["human", "agent"]),
  /** Stored as a JSON list of item links. */
  links: z.string(),
  note: nullableText,
  hidden: sqliteFlag,
  last_heartbeat_at: nullableText,
  completed_at: nullableText,
  completed_band: RadarBandSchema.nullable(),
  /** JSON {rule_id, text} when an agent's add might be one the user does not want. */
  unwanted_mark: nullableText.optional(),
  /**
   * The prerequisite a block is about, when an agent reported \`blocked\` with
   * \`blocked_by_id\`. Finishing, cancelling or deleting it clears the block.
   */
  blocked_by_reason_id: nullableText,
  created_at: z.string(),
  updated_at: z.string(),
});

export const DependencySchema = z
  .object({
    item_id: z.string(),
    blocked_by_id: z.string(),
  })
  .refine(
    ({ item_id, blocked_by_id }) => item_id !== blocked_by_id,
    "An item cannot depend on itself",
  );

export const WorkspaceUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string(),
});

export type WorkspaceUser = z.infer<typeof WorkspaceUserSchema>;

export const EventSchema = z.object({
  id: z.int(),
  item_id: z.string(),
  at: z.string(),
  actor: z.union([z.string(), WorkspaceUserSchema]),
  kind: EventKindSchema,
  detail: nullableText,
});

export const TokenSchema = z.object({
  id: z.string(),
  label: z.string(),
  scope: ScopeSchema,
  default_project_id: nullableText,
  secret_hash: z.string(),
  last_used_at: nullableText,
  created_at: z.string(),
  /** Overrides the workspace's add policy; null follows it. */
  add_policy: AddPolicySchema.nullable(),
});

export const CreateTokenSchema = z.strictObject({
  label: z.string().trim().min(1).max(200),
  scope: ScopeSchema.default("report"),
  default_project_id: z.string().min(1).nullish(),
});

export type Status = z.infer<typeof StatusSchema>;
export type TimeType = z.infer<typeof TimeTypeSchema>;
export type Scope = z.infer<typeof ScopeSchema>;
export type EventKind = z.infer<typeof EventKindSchema>;
export type Guidance = z.infer<typeof GuidanceSchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type Setting = z.infer<typeof SettingSchema>;
export type Project = z.infer<typeof ProjectSchema>;
export type Item = z.infer<typeof ItemSchema>;
export type Dependency = z.infer<typeof DependencySchema>;
export type Event = z.infer<typeof EventSchema>;
export type Token = z.infer<typeof TokenSchema>;
export type TokenMetadata = Omit<Token, "secret_hash">;
export type ConnectedApp = Pick<
  TokenMetadata,
  "id" | "label" | "scope" | "last_used_at" | "add_policy"
> & { client_name: string };
