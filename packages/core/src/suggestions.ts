import { z } from "zod";

/**
 * How a workspace or one agent connection takes new items from agents:
 * "free" adds them, "suggest" queues them as suggestions for the user,
 * "ignore" drops them. Updates to existing items always work.
 */
export const AddPolicySchema = z.enum(["free", "suggest", "ignore"]);
export type AddPolicy = z.infer<typeof AddPolicySchema>;

/** A new workspace queues agents' new items as suggestions. */
export const DEFAULT_ADD_POLICY: AddPolicy = "suggest";

/** How the UI names each mode. */
export const ADD_POLICY_LABELS: Record<AddPolicy, string> = {
  free: "Add freely",
  suggest: "Suggest",
  ignore: "Ignore new items",
};

/** A suggestion is dropped silently this long after it was made. */
export const SUGGESTION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Pending suggestions one agent connection may have at once. */
export const MAX_PENDING_SUGGESTIONS = 10;
/** Agent-added sub-items one parent takes directly per day. */
export const MAX_AGENT_SUBITEMS_PER_DAY = 5;
export const MAX_SUGGESTION_REASON = 140;

/** A suggestion as browsers receive it with the settings. */
export const SuggestionSchema = z.object({
  id: z.string(),
  token_id: z.string().nullable(),
  agent: z.string(),
  title: z.string(),
  short_title: z.string().nullable(),
  note: z.string().nullable(),
  /** The existing project the item would go to, when it can be resolved. */
  project_id: z.string().nullable(),
  /** The project name the agent asked for, when no project has it yet. */
  project: z.string().nullable(),
  parent_id: z.string().nullable(),
  scheduled_on: z.string().nullable(),
  priority: z.int().nullable(),
  reason: z.string().nullable(),
  created_at: z.string(),
});
export type Suggestion = z.infer<typeof SuggestionSchema>;

/**
 * Sets the add policy of one token or connected app, or with no `token_id`
 * the workspace default. A token's `null` follows the workspace default.
 */
export const SetAddPolicySchema = z.union([
  z.strictObject({
    token_id: z.string().min(1),
    policy: AddPolicySchema.nullable(),
  }),
  z.strictObject({ policy: AddPolicySchema }),
]);
export type SetAddPolicyInput = z.infer<typeof SetAddPolicySchema>;

export const SuggestionIdSchema = z.strictObject({
  suggestion_id: z.string().min(1),
});
export const DismissSuggestionsSchema = z.strictObject({
  suggestion_ids: z.array(z.string().min(1)).min(1).max(500),
});

/** The one sentence that tells an agent its effective policy, up front. */
export function addPolicySentence(policy: AddPolicy): string {
  switch (policy) {
    case "free":
      return "Adding items: you may add new items directly.";
    case "suggest":
      return "Adding items: new top-level items you add become suggestions the user approves; sub-items go straight in only under an item in Today or This week or one you are working on. Updates to existing items always work.";
    case "ignore":
      return "Adding items: this workspace doesn't take new items from you; only update existing items.";
  }
}

/** The non-error `add_item` reply when an add became a suggestion. */
export const SUGGESTED_INSTRUCTION =
  "Queued for the user's approval. Tell the user you suggested it, not that you added it. Don't re-suggest it; continue with existing items.";
/** The non-error `add_item` reply when the policy drops new items. */
export const IGNORED_INSTRUCTION =
  "This workspace doesn't take new items from you. Don't retry, rephrase, or attach it as a sub-item. Continue your current work.";
/** The non-error `add_item` reply when the token has too many suggestions. */
export const QUEUE_FULL_INSTRUCTION =
  "Too many unreviewed suggestions; don't submit more.";
