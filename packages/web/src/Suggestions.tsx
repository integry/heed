import { useState } from "react";
import {
  projectCode,
  SUGGESTION_TTL_MS,
  workspaceInstant,
  type Project,
  type Suggestion,
} from "@heedwork/core";
import { badgeProject, ProjectBadge } from "./ProjectBadge";
import { useAction, type SaveMutation } from "./workspace-controls";

/**
 * The suggestions still pending at `now`: expiry is derived from the
 * timestamp, so one older than seven days is gone here before the server
 * prunes its row.
 */
export function pendingSuggestions(
  suggestions: readonly Suggestion[] | undefined,
  now: number,
): Suggestion[] {
  return (suggestions ?? []).filter(
    ({ created_at }) => workspaceInstant(created_at) + SUGGESTION_TTL_MS > now,
  );
}

/** The agents that made the suggestions, in order of their first one. */
export function suggestionAgents(suggestions: readonly Suggestion[]) {
  return [...new Set(suggestions.map(({ agent }) => agent))];
}

/** "<agent> · <reason>", or just the agent without a reason. */
export function suggestionMeta({ agent, reason }: Suggestion) {
  return reason?.trim() ? `${agent} · ${reason.trim()}` : agent;
}

function SuggestionRow({
  suggestion,
  projects,
  live,
  save,
}: {
  suggestion: Suggestion;
  projects: ReadonlyMap<string, Project>;
  live: boolean;
  save: SaveMutation;
}) {
  const { busy, error, run } = useAction();
  const project = suggestion.project_id
    ? badgeProject(suggestion.project_id, projects)
    : suggestion.project
      ? {
          name: suggestion.project,
          code: projectCode({
            id: suggestion.project,
            name: suggestion.project,
            color: null,
          }),
        }
      : undefined;
  const title = suggestion.short_title?.trim() || suggestion.title;
  return (
    <li className="suggestion-row">
      <div className="suggestion-main">
        {project && <ProjectBadge project={project} title={project.name} />}
        <span className="suggestion-text">
          <strong title={suggestion.title}>{title}</strong>
          <span className="suggestion-meta">{suggestionMeta(suggestion)}</span>
        </span>
      </div>
      <span className="suggestion-actions">
        <button
          type="button"
          className="primary"
          aria-label={`Add ${title}`}
          disabled={busy || !live}
          onClick={() =>
            void run(() =>
              save(
                {
                  type: "ACCEPT_SUGGESTION",
                  input: { suggestion_id: suggestion.id },
                },
                { callerReportsError: true },
              ),
            )
          }
        >
          Add
        </button>
        <button
          type="button"
          className="subtle"
          aria-label={`Dismiss ${title}`}
          disabled={busy || !live}
          onClick={() =>
            void run(() =>
              save(
                {
                  type: "DISMISS_SUGGESTIONS",
                  input: { suggestion_ids: [suggestion.id] },
                },
                { callerReportsError: true },
              ),
            )
          }
        >
          Dismiss
        </button>
      </span>
      {error && (
        <p role="alert" className="suggestion-error">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * Agents' new items waiting for the user: a quiet "Suggestions · n" chip at
 * the bottom of the right column (and the phone's list), hidden at zero.
 * Clicking it opens a small panel with Add and Dismiss per suggestion.
 */
export function SuggestionsChip({
  suggestions,
  projects,
  now,
  live,
  save,
}: {
  suggestions: readonly Suggestion[] | undefined;
  projects: ReadonlyMap<string, Project>;
  now: number;
  live: boolean;
  save: SaveMutation;
}) {
  const [open, setOpen] = useState(false);
  const { busy, error, run } = useAction();
  const pending = pendingSuggestions(suggestions, now);
  if (!pending.length) return null;
  const agents = suggestionAgents(pending);
  const label = `Suggestions · ${pending.length}`;
  const dismiss = (agent?: string) =>
    void run(() =>
      save(
        {
          type: "DISMISS_SUGGESTIONS",
          input: {
            suggestion_ids: pending
              .filter((suggestion) => !agent || suggestion.agent === agent)
              .map(({ id }) => id),
          },
        },
        { callerReportsError: true },
      ),
    );
  return (
    <section
      className="suggestions"
      aria-label="Suggestions"
      data-open={open || undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.stopPropagation();
        setOpen(false);
        event.currentTarget
          .querySelector<HTMLButtonElement>(".suggestions-chip")
          ?.focus();
      }}
    >
      <button
        type="button"
        className="suggestions-chip"
        aria-expanded={open}
        aria-controls="suggestions-panel"
        onClick={() => setOpen((value) => !value)}
      >
        {label}
        <span aria-hidden="true" className="suggestions-caret">
          {open ? "▴" : "▾"}
        </span>
      </button>
      {open && (
        <div
          id="suggestions-panel"
          className="suggestions-panel"
          role="group"
          aria-label={label}
        >
          <div className="suggestions-head">
            <button
              type="button"
              className="text-control"
              disabled={busy || !live}
              onClick={() => dismiss()}
            >
              Dismiss all
            </button>
            {agents.length > 1 &&
              agents.map((agent) => (
                <button
                  key={agent}
                  type="button"
                  className="text-control"
                  disabled={busy || !live}
                  onClick={() => dismiss(agent)}
                >
                  Dismiss all from {agent}
                </button>
              ))}
          </div>
          {error && (
            <p role="alert" className="suggestion-error">
              {error}
            </p>
          )}
          <ul className="suggestion-list">
            {pending.map((suggestion) => (
              <SuggestionRow
                key={suggestion.id}
                suggestion={suggestion}
                projects={projects}
                live={live}
                save={save}
              />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
