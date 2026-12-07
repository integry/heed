import {
  classifyJudgeProbability,
  JudgedDetailSchema,
  readUnwantedMark,
  type Event,
  type Item,
} from "@heedwork/core";
import {
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { Resource } from "./api";
import type { DependencyLink } from "./workspace-view";
import type { DependencyPick } from "./DependencyPicker";

export function safeLink(value: string) {
  const url = URL.parse(value);
  return url && (url.protocol === "https:" || url.protocol === "http:")
    ? url.href
    : undefined;
}

export function latestVerdict(events: Event[], completionId?: number) {
  for (const event of events) {
    if (event.kind !== "judged") continue;
    const detail = JudgedDetailSchema.safeParse(
      JSON.parse(event.detail ?? "null"),
    ).data;
    if (completionId === undefined || detail?.status_event_id === completionId)
      return detail ? { event, detail } : undefined;
  }
}

export function verdictMatches(
  verdict: { criteria: string[] },
  criteria: string[],
) {
  return (
    verdict.criteria.length === criteria.length &&
    criteria.every((criterion, index) => verdict.criteria[index] === criterion)
  );
}

/** The agent on an item; the user's own items name no owner. */
export function itemOwner(item: Pick<Item, "agent_name" | "created_by">) {
  return item.agent_name || (item.created_by === "agent" ? "Agent" : null);
}

export const ITEM_DOUBLE_TAP_MS = 350;

export function useItemDoubleTap() {
  const lastTap = useRef<{ id: string; time: number } | null>(null);
  return (event: MouseEvent, id: string) => {
    const touch =
      "pointerType" in event.nativeEvent &&
      event.nativeEvent.pointerType === "touch";
    const previous = lastTap.current;
    lastTap.current = touch ? { id, time: event.timeStamp } : null;
    if (
      !touch ||
      previous?.id !== id ||
      event.timeStamp - previous.time > ITEM_DOUBLE_TAP_MS
    )
      return false;
    lastTap.current = null;
    return true;
  };
}

function EditableTitle({
  title,
  rename,
  editOnMount,
}: {
  editOnMount?: boolean;
  title: string;
  rename?: (title: string) => void;
}) {
  const [original, setOriginal] = useState<string | null>(
    editOnMount && rename ? title : null,
  );
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);

  useLayoutEffect(() => {
    if (original !== null) {
      input.current?.focus();
      input.current?.select();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      button.current?.focus();
    }
  }, [original]);

  return (
    <h2 aria-label={title}>
      {original !== null ? (
        <input
          ref={input}
          className="selected-title-input"
          aria-label="Item title"
          defaultValue={original}
          onBlur={(event) => {
            const value = event.currentTarget.value;
            const next = value.trim();
            setOriginal(null);
            if (next && value !== original && next !== title) rename?.(next);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            returnFocus.current = true;
            if (event.key === "Escape") event.currentTarget.value = original;
            event.currentTarget.blur();
          }}
        />
      ) : rename ? (
        <button
          ref={button}
          className="selected-title"
          type="button"
          aria-label={`Rename ${title}`}
          onClick={() => setOriginal(title)}
        >
          {title}
        </button>
      ) : (
        title
      )}
    </h2>
  );
}

function LinkRows({
  links,
  conflictNote,
  select,
  unlink,
}: {
  links: DependencyLink[];
  conflictNote: string;
  select: (id: string) => void;
  unlink?: (id: string) => void;
}) {
  return (
    <ul className="selected-links">
      {links.map((link) => (
        <li key={link.id} data-state={link.state}>
          <span
            className="selected-link-dot"
            data-project={link.color}
            aria-hidden="true"
          />
          <span className="selected-link-copy">
            <button
              className="text-control selected-link-title"
              type="button"
              onClick={() => select(link.id)}
            >
              {link.title}
            </button>{" "}
            <small>
              {link.project} ·{" "}
              {link.state === "open"
                ? (link.band ?? "Unscheduled")
                : link.state === "done"
                  ? "done"
                  : "dropped"}
            </small>
            {link.conflict && (
              <small className="selected-link-conflict">
                {" "}
                · {conflictNote}
              </small>
            )}
          </span>
          {unlink && (
            <button
              className="text-control selected-link-remove"
              type="button"
              aria-label={`Remove the link to ${link.title}`}
              onClick={() => unlink(link.id)}
            >
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function SelectedItem({
  item,
  hidden,
  activity,
  history,
  rename,
  titleEditRequest,
  openGraph,
  close,
  links,
  selectItem,
  startDependencyPick,
  unlink,
  state,
  keep,
  deleteUnwanted,
  remove,
  teachUnwanted,
}: {
  hidden?: boolean;
  item: Item;
  activity: Resource<Event[]>;
  history?: ReactNode;
  titleEditRequest?: number;
  rename?: (title: string) => void;
  openGraph?: () => void;
  close: () => void;
  /** Read first: what this item needs first and what it then unblocks. */
  links?: { needs: DependencyLink[]; unblocks: DependencyLink[] };
  selectItem?: (id: string) => void;
  startDependencyPick?: (direction: DependencyPick["direction"]) => void;
  /** Removes an edge; absent while the workspace is offline. */
  unlink?: (edge: { item_id: string; blocked_by_id: string }) => void;
  /** "waiting" or "ready", shown after the agent, if there is one. */
  state?: string;
  /** Clears the "might be unwanted" marker. */
  keep?: () => void;
  /** Deletes a marked item and counts it towards its rule. */
  deleteUnwanted?: () => void;
  remove?: () => void;
  /** Deletes the item and proposes a rule against items like it. */
  teachUnwanted?: () => void;
}) {
  const mark = readUnwantedMark(item.unwanted_mark);
  const criteria = JSON.parse(item.acceptance) as string[];
  const { data, loading } = activity;
  // The item and its activity arrive independently. Use the status event only
  // once the activity has caught up with the selected item's completion.
  const events = !loading && Array.isArray(data) ? data : [];
  const completion = events.find(({ kind }) => kind === "status");
  const latest =
    completion &&
    completion.at === item.completed_at &&
    JSON.parse(completion.detail ?? "null")?.new === "done"
      ? latestVerdict(events, completion.id)?.detail
      : undefined;
  const verdict =
    latest && verdictMatches(latest, criteria) ? latest : undefined;
  const owner = itemOwner(item);
  const link = item.ref_url && safeLink(item.ref_url);
  const actions = startDependencyPick && (
    <div className="selected-actions selected-dependency-actions">
      <button
        className="text-control"
        type="button"
        aria-label="＋ Needs first"
        onClick={() => startDependencyPick("needs")}
      >
        + Needs first
      </button>
      <button
        className="text-control"
        type="button"
        aria-label="＋ Unblocks"
        onClick={() => startDependencyPick("unblocks")}
      >
        + Unblocks
      </button>
    </div>
  );
  return (
    <section
      className="selected-summary"
      aria-label="Selected item"
      hidden={hidden}
    >
      <div className="selected-heading">
        <EditableTitle
          key={titleEditRequest ?? 0}
          title={item.title}
          rename={rename}
          editOnMount={titleEditRequest !== undefined}
        />
        <button
          className="text-control"
          type="button"
          aria-label="Clear selection"
          onClick={close}
        >
          ×
        </button>
      </div>
      {(owner || state) && (
        <p className="selected-owner">
          {owner}
          {owner && state && " · "}
          {state && (
            <span className="selected-state" data-state={state}>
              {state}
            </span>
          )}
        </p>
      )}
      {mark && (
        <div className="selected-unwanted" role="note">
          <p>might be unwanted: {mark.text}</p>
          {(keep || deleteUnwanted) && (
            <div className="selected-actions">
              {keep && (
                <button className="text-control" type="button" onClick={keep}>
                  Keep
                </button>
              )}
              {deleteUnwanted && (
                <button
                  className="text-control"
                  type="button"
                  onClick={deleteUnwanted}
                >
                  Delete · not wanted
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {item.note && <p className="selected-note">{item.note}</p>}
      {criteria.length > 0 && (
        <ul aria-label="Acceptance criteria">
          {criteria.map((criterion, index) => (
            <li key={index}>
              {criterion}
              {verdict && (
                <small>
                  {" "}
                  · {classifyJudgeProbability(verdict.probabilities[index])}
                </small>
              )}
            </li>
          ))}
        </ul>
      )}
      {(actions ||
        Boolean(links && (links.needs.length || links.unblocks.length))) && (
        <div className="selected-dependencies">
          {!!links?.needs.length && (
            <>
              <h3>Needs first</h3>
              <LinkRows
                links={links.needs}
                conflictNote="scheduled after this"
                select={selectItem ?? (() => {})}
                unlink={
                  unlink &&
                  ((id) => unlink({ item_id: item.id, blocked_by_id: id }))
                }
              />
            </>
          )}
          {!!links?.unblocks.length && (
            <>
              <h3>Then unblocks</h3>
              <LinkRows
                links={links.unblocks}
                conflictNote="scheduled before this"
                select={selectItem ?? (() => {})}
                unlink={
                  unlink &&
                  ((id) => unlink({ item_id: id, blocked_by_id: item.id }))
                }
              />
            </>
          )}
          {actions}
        </div>
      )}
      <div className="selected-actions">
        {link && (
          <a href={link} target="_blank" rel="noreferrer">
            Open link ↗
          </a>
        )}
        {openGraph && (
          <button className="text-control" type="button" onClick={openGraph}>
            Open dependency graph
          </button>
        )}
      </div>
      {(remove || teachUnwanted) && (
        <div className="selected-actions selected-delete-actions">
          {remove && (
            <button className="text-control" type="button" onClick={remove}>
              Delete
            </button>
          )}
          {teachUnwanted && (
            <button
              className="text-control"
              type="button"
              onClick={teachUnwanted}
            >
              Delete · don’t add things like this
            </button>
          )}
        </div>
      )}
      {history && (
        <details className="selected-history">
          <summary>History</summary>
          {history}
        </details>
      )}
    </section>
  );
}
