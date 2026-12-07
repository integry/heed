import { useLayoutEffect, useRef, useState } from "react";
import { UnwantedRuleTextSchema } from "@heedwork/core";
import type { UnwantedRule } from "@heedwork/core";
import { useAction } from "./workspace-controls";
import type { SaveMutation } from "./workspace-controls";

function RuleText({
  rule,
  disabled,
  save,
}: {
  rule: UnwantedRule;
  disabled: boolean;
  save: SaveMutation;
}) {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { error, run } = useAction();
  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    }
  }, [editing]);
  if (!editing)
    return (
      <>
        <button
          className="text-control not-wanted-text"
          type="button"
          disabled={disabled}
          aria-label={`Edit the rule “${rule.text}”`}
          onClick={() => setEditing(true)}
        >
          {rule.text}
        </button>
        {error && <small role="alert">{error}</small>}
      </>
    );
  const finish = (value: string) => {
    setEditing(false);
    const text = value.trim();
    if (text === rule.text || !UnwantedRuleTextSchema.safeParse(text).success)
      return;
    void run(() =>
      save(
        {
          type: "UPDATE_UNWANTED_RULE",
          input: { rule_id: rule.id, text },
        },
        { callerReportsError: true },
      ),
    );
  };
  return (
    <input
      ref={input}
      className="not-wanted-input"
      aria-label="Rule text"
      defaultValue={rule.text}
      maxLength={200}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.value = rule.text;
          event.currentTarget.blur();
        } else if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/** The compact "Not wanted" list under the guidance text; hidden when empty. */
export function UnwantedRules({
  rules,
  live,
  save,
}: {
  rules: readonly UnwantedRule[];
  live: boolean;
  save: SaveMutation;
}) {
  const { error, run } = useAction();
  if (!rules.length) return null;
  return (
    <section className="not-wanted" aria-labelledby="not-wanted-title">
      <h3 id="not-wanted-title">Not wanted</h3>
      <ul>
        {rules.map((rule) => (
          <li key={rule.id}>
            <span className="not-wanted-copy">
              <RuleText rule={rule} disabled={!live} save={save} />
              <small className="muted">
                {[
                  rule.last_blocked_agent,
                  `${rule.blocked_count.toLocaleString("en-US")} blocked`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </span>
            <button
              className="text-control not-wanted-remove"
              type="button"
              disabled={!live}
              aria-label={`Remove the rule “${rule.text}”`}
              onClick={() =>
                void run(() =>
                  save(
                    {
                      type: "REMOVE_UNWANTED_RULE",
                      input: { rule_id: rule.id },
                    },
                    { callerReportsError: true },
                  ),
                )
              }
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

export interface UnwantedTeaching {
  /** The deleted item's title, used as the exact-match example. */
  title: string;
  external_key: string | null;
  /** The proposed rule; undefined while the command model is writing it. */
  text?: string;
}

/**
 * After "Delete · don't add things like this": the proposed rule as editable
 * text with Save and Cancel.
 */
export function UnwantedProposal({
  teaching,
  live,
  save,
  done,
}: {
  teaching: UnwantedTeaching;
  live: boolean;
  save: SaveMutation;
  done: (message?: string) => void;
}) {
  const [edit, setEdit] = useState<string>();
  const { busy, error, run } = useAction();
  const field = useRef<HTMLInputElement>(null);
  const draft = edit ?? teaching.text ?? "";
  const valid = UnwantedRuleTextSchema.safeParse(draft).success;
  const loading = teaching.text === undefined;
  useLayoutEffect(() => {
    if (!loading) field.current?.focus();
  }, [loading]);
  return (
    <section
      className="selected-summary not-wanted-proposal"
      aria-label="Don't add things like this"
    >
      <p className="selected-owner">
        Deleted “{teaching.title}”. Agents won’t add things like this:
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || loading) return;
          void run(async () => {
            await save(
              {
                type: "ADD_UNWANTED_RULE",
                input: {
                  text: draft.trim(),
                  example_title: teaching.title,
                  ...(teaching.external_key && {
                    external_key: teaching.external_key,
                  }),
                },
              },
              { callerReportsError: true },
            );
            done(`Agents won’t add items like “${draft.trim()}”.`);
          });
        }}
      >
        <input
          ref={field}
          className="not-wanted-input"
          aria-label="Rule"
          placeholder={loading ? "Writing a rule…" : undefined}
          value={draft}
          disabled={busy || loading}
          maxLength={200}
          aria-invalid={!loading && !valid}
          onChange={(event) => setEdit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            done();
          }}
        />
        {error && <p role="alert">{error}</p>}
        <div className="selected-actions">
          <button
            className="text-control"
            type="submit"
            disabled={!live || busy || loading || !valid}
          >
            {busy ? "Saving…" : "Save"}
          </button>
          <button
            className="text-control"
            type="button"
            disabled={busy}
            onClick={() => done()}
          >
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}
