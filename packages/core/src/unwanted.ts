import { z } from "zod";

/**
 * "Not wanted" rules: kinds of items the user has told Heed agents must not
 * add. They are checked before an agent's add_item creates an item.
 */
export const MAX_UNWANTED_RULES = 50;
export const UNWANTED_RULE_TEXT_LIMIT = 200;
/** At or above this probability an agent's add is refused. */
export const UNWANTED_REFUSE_PROBABILITY = 0.8;
/** At or above this probability (and below the refusal) the add is marked. */
export const UNWANTED_MARK_PROBABILITY = 0.5;
/** The whole model check, including the provider call, gives up after this. */
export const UNWANTED_CHECK_TIMEOUT_MS = 3_000;
/** Most rules listed in get_canvas and the MCP server instructions. */
export const UNWANTED_RULES_IN_CONTEXT = 20;

const shortText = (limit: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) => [...value].length <= limit,
      `Use at most ${limit} characters`,
    )
    .meta({ maxLength: limit });

export const UnwantedRuleTextSchema = shortText(UNWANTED_RULE_TEXT_LIMIT);

export const UnwantedRuleSchema = z.object({
  id: z.string(),
  text: z.string(),
  example_title: z.string().nullable(),
  external_key: z.string().nullable(),
  created_at: z.string(),
  blocked_count: z.int().nonnegative(),
  last_blocked_at: z.string().nullable(),
  last_blocked_agent: z.string().nullable(),
});
export type UnwantedRule = z.infer<typeof UnwantedRuleSchema>;

export const AddUnwantedRuleSchema = z.strictObject({
  text: UnwantedRuleTextSchema.describe(
    "One short description of the kind of item the user does not want, general enough to cover the kind rather than one title.",
  ),
  example_title: shortText(200)
    .optional()
    .describe("The title of an item that was not wanted; matched exactly."),
  external_key: z
    .string()
    .min(1)
    .max(500)
    .optional()
    .describe("An external_key that must never be added again."),
});
export type AddUnwantedRuleInput = z.infer<typeof AddUnwantedRuleSchema>;

export const UnwantedRuleIdSchema = z.strictObject({
  rule_id: z.string().min(1),
});
export const UpdateUnwantedRuleSchema = UnwantedRuleIdSchema.extend({
  text: UnwantedRuleTextSchema,
});

/** The marker on an item that might be one the user does not want. */
export const UnwantedMarkSchema = z.object({
  rule_id: z.string(),
  text: z.string(),
});
export type UnwantedMark = z.infer<typeof UnwantedMarkSchema>;

/** Reads an item's stored marker, or null when there is none or it is malformed. */
export function readUnwantedMark(
  value: string | null | undefined,
): UnwantedMark | null {
  if (!value) return null;
  try {
    return UnwantedMarkSchema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

/** Case, accents, spacing and punctuation do not distinguish titles. */
export function normaliseUnwantedTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** The free exact check: an equal normalised title or an equal external_key. */
export function exactUnwantedMatch<
  Rule extends Pick<UnwantedRule, "example_title" | "external_key">,
>(
  rules: readonly Rule[],
  item: { title: string; external_key?: string | null },
): Rule | undefined {
  const title = normaliseUnwantedTitle(item.title);
  return rules.find(
    (rule) =>
      (rule.external_key !== null &&
        item.external_key != null &&
        rule.external_key === item.external_key) ||
      (rule.example_title !== null &&
        title !== "" &&
        normaliseUnwantedTitle(rule.example_title) === title),
  );
}

/** What the decision model reads about an item an agent wants to add. */
export interface UnwantedCheckItem {
  title: string;
  note: string | null;
  project: string | null;
  parent_title: string | null;
}

export interface UnwantedCheckRequest {
  item: UnwantedCheckItem;
  rules: Pick<UnwantedRule, "id" | "text">[];
}

/** Per rule, the probability that the item is the kind the rule describes. */
export interface UnwantedVerdict {
  rule_id: string;
  probability: number;
}

export const UnwantedVerdictSchema = z.object({
  rule_id: z.string().min(1),
  probability: z.number().min(0).max(1),
});

export type UnwantedDecision = "refuse" | "mark" | "add";

export function unwantedDecision(probability: number): UnwantedDecision {
  if (probability >= UNWANTED_REFUSE_PROBABILITY) return "refuse";
  if (probability >= UNWANTED_MARK_PROBABILITY) return "mark";
  return "add";
}

/** The highest-probability verdict for a known rule, if any. */
export function strongestVerdict(
  verdicts: readonly UnwantedVerdict[],
  ruleIds: ReadonlySet<string>,
): UnwantedVerdict | undefined {
  let best: UnwantedVerdict | undefined;
  for (const verdict of verdicts) {
    if (!ruleIds.has(verdict.rule_id)) continue;
    if (!best || verdict.probability > best.probability) best = verdict;
  }
  return best;
}

export function unwantedRefusalMessage(ruleText: string): string {
  return `Not added: the user doesn't want items like this — "${ruleText}". Don't add it again or rephrase it.`;
}

/** The sentence agents read next to the guidance. */
export function unwantedRulesSentence(
  rules: readonly Pick<UnwantedRule, "text">[],
): string {
  if (!rules.length) return "";
  const listed = rules
    .slice(0, UNWANTED_RULES_IN_CONTEXT)
    .map(({ text }) => `- ${text}`);
  const more = rules.length - listed.length;
  return [
    "The user does not want items like these; never add them:",
    ...listed,
    ...(more > 0 ? [`(and ${more} more)`] : []),
  ].join("\n");
}

export const UnwantedCheckUsageSchema = z.object({
  type: z.literal("unwanted.check"),
  model: z.string().min(1).max(256),
  inputTokens: z.int().nonnegative().nullable(),
});
export type UnwantedCheckUsage = z.infer<typeof UnwantedCheckUsageSchema>;

/** What the browser sends to have the command model propose a rule. */
export const ProposeUnwantedRuleSchema = z.strictObject({
  title: shortText(200),
  note: z.string().max(560).nullish(),
  project: z.string().max(120).nullish(),
});
export type ProposeUnwantedRuleInput = z.infer<
  typeof ProposeUnwantedRuleSchema
>;

/** A proposed rule; source "title" means no model was available. */
export interface UnwantedRuleProposal {
  text: string;
  source: "model" | "title";
}

/** A rule text from model output: one line, without quotes, within the limit. */
export function cleanRuleProposal(text: string): string | undefined {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find(Boolean)
    ?.replace(/^(?:rule|text)\s*:\s*/i, "")
    .replace(/^["“'`]+|["”'`.]+$/g, "")
    .trim();
  if (!line) return undefined;
  const characters = [...line];
  return characters.length > UNWANTED_RULE_TEXT_LIMIT
    ? characters.slice(0, UNWANTED_RULE_TEXT_LIMIT).join("").trimEnd()
    : line;
}
