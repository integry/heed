import {
  strongestVerdict,
  UNWANTED_CHECK_TIMEOUT_MS,
  unwantedDecision,
  unwantedRefusalMessage,
  UnwantedVerdictSchema,
} from "@heedwork/core";
import type {
  Actor,
  AddItemInput,
  UnwantedCheckRequest,
  UnwantedMark,
  UnwantedVerdict,
} from "@heedwork/core";
import { z } from "zod";
import type { AppContext } from "./app.js";
import { recordUsage } from "./seams.js";
import type { Workspace } from "./workspace.js";

/**
 * Asks the configured decision model about an agent's add. Resolves to null
 * when no model is configured or the call failed, so the add goes ahead.
 * The Worker passes it to the Workspace with each MCP request.
 */
export type UnwantedCheckCallback = (
  request: UnwantedCheckRequest,
) => Promise<UnwantedVerdict[] | null>;

/** The MCP error for an add the user's rules refuse. */
export class UnwantedRefusalError extends Error {
  constructor(readonly ruleText: string) {
    super(unwantedRefusalMessage(ruleText));
  }
}

type Screening = Pick<
  Workspace,
  "screenUnwantedAdd" | "recordUnwantedBlock" | "listUnwantedRules"
>;

/** The placement a possibly unwanted item gets: the backlog at the default priority. */
export function backlogged(input: AddItemInput): AddItemInput {
  const placed = { ...input };
  delete placed.scheduled_on;
  delete placed.priority;
  delete placed.time_at;
  delete placed.time_type;
  // An open item in the backlog: not active in Today, and not already done or
  // cancelled, so the user can review it before it counts as anything.
  placed.status = "queued";
  return placed;
}

let reportedMissingModel = false;

/**
 * Checks an agent's new item against the user's "not wanted" rules. Throws
 * UnwantedRefusalError when the item must not be added, returns a marker when
 * it might be unwanted, and nothing otherwise. Human, text-line and command
 * model adds are never checked; neither is the in-app assistant when it says
 * the user asked for this item.
 */
export async function screenAgentAdd(
  workspace: Screening,
  actor: Actor,
  input: AddItemInput,
  options: { userRequested?: boolean; check?: UnwantedCheckCallback },
): Promise<UnwantedMark | undefined> {
  if (actor.kind !== "agent") return undefined;
  // Only the user's own in-app assistant (a steer grant bound to the signed-in
  // user) may vouch that the user explicitly asked for this item.
  if (options.userRequested && actor.scope === "steer" && actor.user)
    return undefined;
  const screen = workspace.screenUnwantedAdd(actor, input);
  if (screen.kind === "none") return undefined;
  const agent = input.agent_name ?? actor.name;
  if (screen.kind === "exact") {
    workspace.recordUnwantedBlock(screen.rule.id, agent);
    throw new UnwantedRefusalError(screen.rule.text);
  }
  if (!options.check) {
    if (!reportedMissingModel) {
      reportedMissingModel = true;
      console.warn(
        "Not-wanted check skipped: no decision model is configured. Agent adds go ahead.",
      );
    }
    return undefined;
  }
  let verdicts: UnwantedVerdict[] | null;
  try {
    verdicts = await withTimeout(
      options.check(screen.request),
      // The Worker enforces the provider timeout; this bounds the RPC as well.
      UNWANTED_CHECK_TIMEOUT_MS + 500,
    );
  } catch (error) {
    console.warn(
      "Not-wanted check failed open:",
      error instanceof Error ? error.name : "error",
    );
    return undefined;
  }
  if (!verdicts) return undefined;
  const rules = new Map(screen.request.rules.map((rule) => [rule.id, rule]));
  const best = strongestVerdict(verdicts, new Set(rules.keys()));
  if (!best) return undefined;
  const rule = rules.get(best.rule_id)!;
  switch (unwantedDecision(best.probability)) {
    case "refuse":
      workspace.recordUnwantedBlock(rule.id, agent);
      throw new UnwantedRefusalError(rule.text);
    case "mark":
      return { rule_id: rule.id, text: rule.text };
    default:
      return undefined;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new DOMException("Timed out", "TimeoutError")),
        ms,
      );
    }),
  ]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

const VerdictsSchema = z.array(UnwantedVerdictSchema);

/**
 * Runs the check in the Worker with the host's provider: one short model call
 * bounded to about three seconds. Any failure resolves to null (fail open).
 */
export function unwantedCheckCallback(
  app: Pick<AppContext, "unwanted" | "ctx" | "usage">,
  workspaceId: string,
): UnwantedCheckCallback | undefined {
  const provider = app.unwanted;
  if (!provider) return undefined;
  return async (request) => {
    try {
      const checker = await provider.checker(workspaceId);
      if (!checker) {
        if (!reportedMissingModel) {
          reportedMissingModel = true;
          console.warn(
            "Not-wanted check skipped: no decision model is configured. Agent adds go ahead.",
          );
        }
        return null;
      }
      const result = await checker.check(
        request,
        AbortSignal.timeout(UNWANTED_CHECK_TIMEOUT_MS),
      );
      recordUsage(app.ctx, app.usage, workspaceId, {
        type: "unwanted.check",
        model: checker.model,
        inputTokens: result.inputTokens,
      });
      return VerdictsSchema.parse(result.verdicts);
    } catch (error) {
      // Provider errors can echo the item text, so log only the kind of failure.
      console.warn(
        "Not-wanted check failed open:",
        error instanceof Error ? error.name : "error",
      );
      return null;
    }
  };
}
