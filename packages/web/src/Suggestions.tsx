import {
  type CSSProperties,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  projectCode,
  SUGGESTION_TTL_MS,
  workspaceInstant,
  type Project,
  type Suggestion,
} from "@heedwork/core";
import { usePhone } from "./phone-layout";
import { useDismiss } from "./popover";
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

/** The gap, in CSS pixels, between the chip and the panel and the viewport. */
const POPOVER_GAP = 8;
/** Below this much room above the chip, the panel opens downward instead. */
const POPOVER_MIN_HEIGHT = 200;

/**
 * Where the desktop panel goes: fixed, anchored to the chip and opening
 * upward over the column (the chip is its last band, usually near the
 * bottom of the screen), as wide as the column's inset lists. It opens
 * downward only when the chip is near the top with more room below.
 * Either way its height is capped to the room it has, and it scrolls.
 */
export function popoverPlacement(
  chip: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
  column: Pick<DOMRect, "left" | "right">,
  viewport: { width: number; height: number },
): CSSProperties {
  const inset = Math.max(0, chip.left - column.left);
  const left = Math.max(POPOVER_GAP, chip.left);
  const width = Math.max(
    Math.min(260, viewport.width - 2 * POPOVER_GAP),
    Math.min(column.right - inset - left, viewport.width - left - POPOVER_GAP),
  );
  const above = chip.top - 2 * POPOVER_GAP;
  const below = viewport.height - chip.bottom - 2 * POPOVER_GAP;
  return above >= POPOVER_MIN_HEIGHT || above >= below
    ? {
        left,
        width,
        bottom: viewport.height - chip.top + POPOVER_GAP,
        maxHeight: Math.max(0, above),
      }
    : {
        left,
        width,
        top: chip.bottom + POPOVER_GAP,
        maxHeight: Math.max(0, below),
      };
}

/**
 * Agents' new items waiting for the user: a quiet "Suggestions · n" chip at
 * the bottom of the right column (and the phone's list), hidden at zero.
 * Clicking it opens a panel with Add and Dismiss per suggestion: a popover
 * opening upward from the chip on a wider screen, a bottom sheet on a phone,
 * so it is on screen however far down the chip sits. Focus moves into it;
 * Escape or a press outside closes it with focus back on the chip.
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
  const [placement, setPlacement] = useState<CSSProperties>();
  const { busy, error, run } = useAction();
  const phone = usePhone();
  const root = useRef<HTMLElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pending = pendingSuggestions(suggestions, now);
  const empty = !pending.length;

  useDismiss({
    open,
    root,
    trigger: chip,
    close: () => {
      setOpen(false);
      chip.current?.focus({ preventScroll: true });
    },
    consume: true,
  });

  const place = useEffectEvent(() => {
    const anchor = chip.current?.getBoundingClientRect();
    const column = root.current?.getBoundingClientRect();
    if (!anchor || !column) return;
    setPlacement(
      popoverPlacement(anchor, column, {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    );
  });
  // Placed before paint, and again when the window resizes or the column
  // scrolls under it; a phone's sheet is placed by CSS alone.
  useLayoutEffect(() => {
    if (!open || phone) return;
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, phone]);
  useEffect(() => {
    if (open) panel.current?.focus({ preventScroll: true });
  }, [open]);
  // The last suggestion handled leaves nothing to show.
  useEffect(() => {
    if (empty) setOpen(false);
  }, [empty]);

  if (empty) return null;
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
      ref={root}
      className="suggestions"
      aria-label="Suggestions"
      data-open={open || undefined}
    >
      <button
        ref={chip}
        type="button"
        className="suggestions-chip"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="suggestions-panel"
        onClick={() => setOpen((value) => !value)}
      >
        {label}
        <span aria-hidden="true" className="suggestions-caret">
          {open ? "▾" : "▴"}
        </span>
      </button>
      {open && (
        <div
          ref={panel}
          id="suggestions-panel"
          className="suggestions-panel"
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          data-sheet={phone || undefined}
          style={phone ? undefined : placement}
        >
          {phone && <span aria-hidden="true" className="suggestions-handle" />}
          <div className="suggestions-head">
            <strong className="suggestions-title">{label}</strong>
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
