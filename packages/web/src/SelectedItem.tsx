import { useDismiss } from "./popover";
import { HandoffActions, type PendingAnswer } from "./HandoffActions";
import {
  INBOX_PROJECT_ID,
  priorityBand,
  priorityLevels,
  classifyJudgeProbability,
  JudgedDetailSchema,
  readUnwantedMark,
  workspaceInstant,
  type CanvasItem,
  type Event,
  type Item,
  type Project,
  type ProjectColor,
} from "@heedwork/core";
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { CloseButton } from "./workspace-controls";
import type { Resource } from "./api";
import { listTitle, needsReason, type DependencyLink } from "./workspace-view";
import type { DependencyPick } from "./DependencyPicker";
import {
  AgentState,
  asks,
  itemOwner,
  shortAgo,
  type AgentStateText,
} from "./agent-state";
import { badgeProject, ProjectBadge } from "./ProjectBadge";
import { AgeTag } from "./AgeTag";

export function safeLink(value: string) {
  const url = URL.parse(value);
  return url && (url.protocol === "https:" || url.protocol === "http:")
    ? url.href
    : undefined;
}

/** A report clamped to one line; a click shows the rest. */
function ReportText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className="item-card-report-text"
      aria-expanded={open}
      title={open ? undefined : text}
      onClick={() => setOpen((value) => !value)}
    >
      {text}
    </button>
  );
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

export { itemOwner } from "./agent-state";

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

/** Where focus goes when the title editor closes by Enter or Escape. */
type TitleEditOpener = "heading" | HTMLElement | SVGElement | null;

function EditableTitle({
  title,
  shown = title,
  rename,
  editRequest,
  editEnded,
  card,
}: {
  /** A new number opens the editor, e.g. on a bubble's double-click. */
  editRequest?: number;
  /** Tells the owner the request is used, so a remount does not reopen it. */
  editEnded?: () => void;
  /** Focus falls back to the card when the opener has gone. */
  card: RefObject<HTMLElement | null>;
  title: string;
  /** What the heading reads: the short title, as the radar's label. */
  shown?: string;
  rename?: (title: string) => void;
}) {
  const [original, setOriginal] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const opener = useRef<TitleEditOpener>(null);
  // Enter and Escape end the edit before the blur that follows them, so that
  // blur neither saves a second time nor undoes the cancel.
  const ended = useRef(true);
  const returnFocus = useRef(false);

  function open(from: TitleEditOpener) {
    opener.current = from;
    ended.current = false;
    setOriginal(title);
  }

  function end(value: string | null, restoreFocus: boolean) {
    if (ended.current || original === null) return;
    ended.current = true;
    returnFocus.current = restoreFocus;
    const next = value?.trim();
    setOriginal(null);
    editEnded?.();
    if (next && value !== original && next !== title) rename?.(next);
  }

  useLayoutEffect(() => {
    if (editRequest === undefined || !rename) return;
    const active = document.activeElement;
    open(
      (active instanceof HTMLElement || active instanceof SVGElement) &&
        active !== document.body
        ? active
        : null,
    );
    // Only a new request opens the editor, not a new title or rename.
  }, [editRequest]);

  useLayoutEffect(() => {
    if (original !== null) {
      input.current?.focus();
      input.current?.select();
      return;
    }
    if (!returnFocus.current) return;
    returnFocus.current = false;
    const from = opener.current;
    opener.current = null;
    const target =
      from === "heading"
        ? button.current
        : from?.isConnected && !from.closest("[inert]")
          ? from
          : card.current;
    target?.focus({ preventScroll: true });
    // A target that cannot take focus must not leave it on the old input.
    if (document.activeElement !== target) card.current?.focus();
  }, [original, card]);

  return (
    <h2 aria-label={title}>
      {original !== null ? (
        <input
          ref={input}
          className="selected-title-input"
          aria-label="Item title"
          defaultValue={original}
          onBlur={(event) => end(event.currentTarget.value, false)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key !== "Enter" && event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            const field = event.currentTarget;
            end(event.key === "Enter" ? field.value : null, true);
            field.blur();
          }}
        />
      ) : rename ? (
        <button
          ref={button}
          className="selected-title"
          type="button"
          aria-label={`Rename ${title}`}
          onClick={() => open("heading")}
        >
          {shown}
        </button>
      ) : (
        shown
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

/** The open question on the card: the handoff's own options and Reply…. */
export interface CardQuestion {
  options: readonly string[];
  /** An answer awaiting dispatch or acknowledgement. */
  pending?: PendingAnswer;
  /** Whether the text line is replying to this question. */
  replying?: boolean;
  answer: (text: string) => void;
  reply: () => void;
  disabled: boolean;
  replyDisabled: boolean;
}

/** A child on the card's Sub-items list. */
export interface SubItem {
  item: CanvasItem;
  assigned: AgentStateText | null;
}

/** The card's ⋯ menu; each entry is absent when it doesn't apply. */
export interface CardMenu {
  moves?: [string, () => void][];
  rename?: () => void;
  hide?: () => void;
  flagHandoff?: () => void;
  clearHandoff?: () => void;
  unblock?: () => void;
}

/** Why a blocked item is blocked, shown at the top of its card. */
export interface CardBlock {
  /** The item the block is about, when the agent named one. */
  waitingFor?: { id: string; title: string };
  /** Sets the item back to queued or active; absent when it can't be edited. */
  unblock?: () => void;
}

/**
 * Who reported the latest block and when, from the item's activity. An
 * agent's block names the agent it reported (`agent_name`, such as "OpenAI
 * Dot") rather than its token ("dot") when the item has one.
 */
export function blockReport(
  events: readonly Event[],
  agentName?: string | null,
) {
  for (const event of events) {
    if (event.kind !== "status") continue;
    const detail = JSON.parse(event.detail ?? "null") as { new?: string };
    if (detail?.new !== "blocked") return undefined;
    const actor =
      typeof event.actor === "string"
        ? event.actor !== "human" && agentName?.trim()
          ? agentName.trim()
          : event.actor
        : event.actor.name || event.actor.email;
    return { actor: actor === "human" ? "you" : actor, at: event.at };
  }
}

function BlockedBox({
  item,
  block,
  events,
  selectItem,
  now,
}: {
  item: Item;
  block: CardBlock;
  events: readonly Event[];
  selectItem?: (id: string) => void;
  now: number;
}) {
  const { waitingFor, unblock } = block;
  const report = blockReport(events, item.agent_name);
  const at = report && workspaceInstant(report.at);
  const ago = at !== undefined && Number.isFinite(at) ? shortAgo(at, now) : "";
  return (
    <div
      className="item-card-blocked"
      role="group"
      aria-label={`Blocked: ${item.title}`}
    >
      <div className="item-card-blocked-head">
        <b>Blocked</b>
        {unblock && (
          <button type="button" className="item-card-button" onClick={unblock}>
            Unblock
          </button>
        )}
      </div>
      {waitingFor && (
        <p>
          Waiting for ‘
          {selectItem ? (
            <button
              type="button"
              className="text-control item-card-blocked-link"
              onClick={() => selectItem(waitingFor.id)}
            >
              {waitingFor.title}
            </button>
          ) : (
            waitingFor.title
          )}
          ’
        </p>
      )}
      {item.note ? (
        <p>{item.note}</p>
      ) : (
        !waitingFor && (
          <p className="item-card-blocked-quiet">No reason given.</p>
        )
      )}
      {report && (
        <small>
          Set by {report.actor}
          {ago && ` · ${ago === "just now" ? ago : `${ago} ago`}`}
        </small>
      )}
    </div>
  );
}

/** A progress note's text, from its `note` event. */
export function progressNote(event: Event) {
  const detail = JSON.parse(event.detail ?? "null");
  return typeof detail?.new === "string" ? detail.new.trim() : "";
}

/**
 * The agent's last three progress notes, newest first: its `note` events with
 * text, leaving out the note the card already shows. Audit events (created,
 * status changes, handoffs) stay in History.
 */
export function latestReports(
  events: readonly Event[],
  agent: string,
  current?: string | null,
) {
  return events
    .filter((event) => {
      if (event.actor !== agent || event.kind !== "note") return false;
      const text = progressNote(event);
      return text !== "" && text !== current?.trim();
    })
    .slice(0, 3);
}

/**
 * A link's label by where it goes: "Open GitHub ↗", "Open ChatGPT thread ↗",
 * otherwise "Open <host> ↗".
 */
export function linkLabel(href: string) {
  const host = URL.parse(href)?.hostname.replace(/^www\./, "") ?? "";
  const known: [RegExp, string][] = [
    [/(^|\.)github\.com$/, "GitHub"],
    [/(^|\.)gitlab\.com$/, "GitLab"],
    [/^(chatgpt\.com|chat\.openai\.com)$/, "ChatGPT thread"],
    [/^claude\.ai$/, "Claude thread"],
    [/(^|\.)linear\.app$/, "Linear"],
    [/(^|\.)atlassian\.net$/, "Jira"],
    [/(^|\.)notion\.(so|site)$/, "Notion"],
    [/^docs\.google\.com$/, "Google Docs"],
    [/(^|\.)slack\.com$/, "Slack"],
  ];
  const name = known.find(([pattern]) => pattern.test(host))?.[1] ?? host;
  return name ? `Open ${name} ↗` : "Open link ↗";
}

/** The top layer escapes both the scrolling card and the transformed phone
 * sheet while preserving DOM ancestry for sheet dismissal and focus. */
function CardPopover({
  label,
  trigger,
  triggerClass,
  children,
}: {
  label: string;
  trigger: ReactNode;
  triggerClass: string;
  children: (run: (action: () => void) => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useDismiss({ open, root, trigger: button, close: () => setOpen(false) });
  useLayoutEffect(() => {
    const menu = list.current,
      anchor = button.current;
    if (!open || !menu || !anchor) return;
    if (typeof menu.showPopover === "function") {
      menu.popover = "manual";
      menu.showPopover();
    }
    const fit = () => {
      const rect = anchor.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = menu;
      const below = rect.bottom + 4;
      const top =
        below + height <= window.innerHeight - 8
          ? below
          : rect.top - height - 4;
      const left =
        triggerClass === "item-card-meta" ? rect.left : rect.right - width;
      menu.style.top = Math.max(8, top) + "px";
      menu.style.left =
        Math.max(8, Math.min(left, window.innerWidth - width - 8)) + "px";
    };
    fit();
    menu.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(menu);
    observer?.observe(anchor);
    window.addEventListener("resize", fit);
    window.addEventListener("scroll", fit, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      window.removeEventListener("scroll", fit, true);
      if (menu.hidePopover && menu.isConnected) menu.hidePopover();
    };
  }, [open]);
  function run(action: () => void) {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
    action();
  }
  return (
    <div
      ref={root}
      className={
        triggerClass === "item-card-meta"
          ? "item-card-project"
          : "item-card-more"
      }
    >
      <button
        ref={button}
        type="button"
        className={triggerClass}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={list}
          id={menuId}
          className="item-card-menu"
          role="menu"
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const entries = [...event.currentTarget.querySelectorAll("button")];
            const index = entries.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            const step = event.key === "ArrowDown" ? 1 : -1;
            entries[(index + step + entries.length) % entries.length]?.focus();
          }}
        >
          {children(run)}
        </div>
      )}
    </div>
  );
}

function CardMenuButton({
  title,
  menu,
  remove,
  teachUnwanted,
}: {
  title: string;
  menu: CardMenu;
  remove?: () => void;
  teachUnwanted?: () => void;
}) {
  const entries: [string, (() => void) | undefined, boolean?][] = [
    ...(menu.moves ?? []),
    ["Rename", menu.rename],
    ["Hide from radar", menu.hide],
    menu.clearHandoff
      ? ["Clear: no input needed", menu.clearHandoff]
      : ["Mark as needing my input", menu.flagHandoff],
    ["Unblock", menu.unblock],
  ];
  const general = entries.filter(([, action]) => action);
  const danger: [string, (() => void) | undefined][] = [
    ["Delete", remove],
    ["Delete · don’t add things like this", teachUnwanted],
  ];
  const dangerous = danger.filter(([, action]) => action);
  if (!general.length && !dangerous.length) return null;
  return (
    <CardPopover
      label={`More actions for ${title}`}
      trigger="⋯"
      triggerClass="item-card-button"
    >
      {(run) => (
        <>
          {general.map(([label, action]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => run(action!)}
            >
              {label}
            </button>
          ))}
          {general.length > 0 && dangerous.length > 0 && (
            <hr role="separator" />
          )}
          {dangerous.map(([label, action]) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              data-danger
              onClick={() => run(action!)}
            >
              {label}
            </button>
          ))}
        </>
      )}
    </CardPopover>
  );
}

/**
 * An acceptance criterion's label from the shadow judge's probability: "Met"
 * and "Not met" for a likely verdict either way, "No evidence yet" without
 * a verdict or with an unclear one.
 */
export function acceptanceVerdict(probability: number | null | undefined) {
  if (typeof probability !== "number") return "No evidence yet";
  const verdict = classifyJudgeProbability(probability);
  return verdict === "Likely met"
    ? "Met"
    : verdict === "Likely not met"
      ? "Not met"
      : "No evidence yet";
}

function AcceptanceMarks({
  criteria,
  probabilities,
}: {
  criteria: string[];
  probabilities?: (number | null)[];
}) {
  return (
    <ul className="item-card-acceptance" aria-label="Acceptance criteria">
      {criteria.map((criterion, index) => {
        const probability = probabilities?.[index];
        const label = acceptanceVerdict(probability);
        const met = label === "Met";
        const failed = label === "Not met";
        return (
          <li
            key={index}
            data-met={met || undefined}
            data-failed={failed || undefined}
          >
            <span className="item-card-mark" aria-hidden="true">
              {met ? "✓" : failed ? "✕" : "○"}
            </span>
            <span>{criterion}</span>
            <small
              title={
                probability === undefined
                  ? undefined
                  : `Shadow verdict: ${classifyJudgeProbability(probability)}`
              }
            >
              {label}
            </small>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Whether a scrolling element has more content below its visible part, kept
 * up to date as it scrolls or resizes. Drives the shadow over a pinned footer.
 */
export function useMoreBelow<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const node = ref.current;
    if (node)
      setMore(node.scrollHeight - node.clientHeight - node.scrollTop > 1);
  }, []);
  // Content changes with every render: activity, sub-items, a long title.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.addEventListener("scroll", measure, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(node);
    return () => {
      node.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [measure]);
  return [ref, more] as const;
}

export function SelectedItem({
  item,
  project,
  projectMove,
  band,
  age,
  agent,
  question,
  block,
  subItems = [],
  toggleSubItem,
  activity,
  history,
  rename,
  setPriority,
  titleEditRequest,
  titleEditEnded,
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
  finish,
  reopen,
  menu = {},
  now = Date.now(),
}: {
  item: Item;
  projectMove?: {
    areaPicker?: ReactNode;
    projects: ReadonlyMap<string, Project>;
    move: (id: string) => void;
  };
  /** The project, for the chip; without one the chip is Inbox's neutral "IN". */
  project?: Pick<Project, "name" | "logo"> & {
    code: string;
    color?: ProjectColor;
  };
  /** "Today", "This week", "Later", "Backlog" or "Done". */
  band?: string;
  /** Days in Today while rolled over (`rolledOverAge`), else null. */
  age?: number | null;
  agent?: AgentStateText | null;
  question?: CardQuestion;
  /** Present while the item is blocked: why, and the Unblock action. */
  block?: CardBlock;
  subItems?: SubItem[];
  /** Marks a sub-item done or reopens it. */
  toggleSubItem?: (id: string, done: boolean) => void;
  activity: Resource<Event[]>;
  history?: ReactNode;
  titleEditRequest?: number;
  /** The title editor has closed, so the request is spent. */
  titleEditEnded?: () => void;
  setPriority?: (priority: number) => void;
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
  /** ✓ Done and Won't do in the pinned footer. */
  finish?: (status: "done" | "cancelled") => void;
  /** Reopen, in place of the finish buttons on a finished item. */
  reopen?: () => void;
  menu?: CardMenu;
  now?: number;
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
  const reports = owner ? latestReports(events, owner, item.note) : [];
  const link = item.ref_url && safeLink(item.ref_url);
  const linkText = link ? linkLabel(link) : "";
  // The heading reads the short title, as the radar and the lists do.
  const short = listTitle(item);
  const finished = item.status === "done" || item.status === "cancelled";
  const done = subItems.filter(
    ({ item: child }) => child.status === "done",
  ).length;
  const allDone = subItems.length > 0 && done === subItems.length;
  // No question text: the card says why the item needs the user.
  const reason = finished ? null : needsReason(item, now);
  const hasLinks = Boolean(
    links && (links.needs.length || links.unblocks.length),
  );
  const [body, moreBelow] = useMoreBelow<HTMLDivElement>();
  const chip = (
    <>
      <ProjectBadge project={project ?? { name: "Inbox", code: "IN" }} />
      <span>
        {project?.name ?? "Inbox"}
        {projectMove && (
          <span className="item-project-caret" aria-hidden="true">
            {" ▾"}
          </span>
        )}
        {band && ` · ${band}`}
      </span>
    </>
  );
  const cardRef = useRef<HTMLElement>(null);
  return (
    <section
      ref={cardRef}
      className="item-card"
      aria-label="Selected item"
      tabIndex={-1}
      data-scroll-shadow={moreBelow || undefined}
    >
      <div className="item-card-body" ref={body}>
        <div className="item-card-head">
          <div className="item-card-meta">
            {projectMove ? (
              <CardPopover
                label={`Move to project, current: ${project?.name ?? "Inbox"}`}
                trigger={chip}
                triggerClass="item-card-meta"
              >
                {(run) => (
                  <>
                    {projectMove.areaPicker}
                    {[
                      ...[...projectMove.projects.keys()].filter(
                        (id) => id !== INBOX_PROJECT_ID,
                      ),
                      INBOX_PROJECT_ID,
                    ].map((id) => {
                      const badge = badgeProject(id, projectMove.projects)!;
                      const current = id === item.project_id;
                      return (
                        <button
                          key={id}
                          type="button"
                          role="menuitemradio"
                          aria-label={badge.name}
                          aria-checked={current}
                          onClick={() =>
                            run(() => {
                              if (!current) projectMove.move(id);
                            })
                          }
                        >
                          <ProjectBadge project={badge} slot />
                          <span>{badge.name}</span>
                          {current && <span aria-hidden="true">✓</span>}
                        </button>
                      );
                    })}
                  </>
                )}
              </CardPopover>
            ) : (
              chip
            )}
            <AgeTag days={age ?? null} />
          </div>
          <CloseButton label="Clear selection" onClick={close} />
        </div>
        <EditableTitle
          title={item.title}
          shown={short}
          rename={rename}
          editRequest={titleEditRequest}
          editEnded={titleEditEnded}
          card={cardRef}
        />
        {short !== item.title && (
          <p className="item-card-subtitle">{item.title}</p>
        )}
        {(agent || state) && (
          <p className="selected-owner">
            {agent && <AgentState state={agent} />}
            {agent && state && " · "}
            {state && (
              <span className="selected-state" data-state={state}>
                {state}
              </span>
            )}
          </p>
        )}
        {setPriority && (
          <div className="item-priority" role="group" aria-label="Priority">
            <span>Priority</span>
            {Object.entries(priorityLevels).map(([label, value]) => {
              const current = priorityBand(item.priority) === label;
              return (
                <button
                  key={label}
                  type="button"
                  aria-pressed={current}
                  onClick={() => {
                    if (!current) setPriority(value);
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}
        {block && item.status === "blocked" && (
          <BlockedBox
            item={item}
            block={block}
            events={events}
            selectItem={selectItem}
            now={now}
          />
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
        {question && (
          <div
            className="item-card-question"
            role="group"
            aria-label={`Question about ${item.title}`}
            data-replying={question.replying || undefined}
          >
            <b>{reason ?? asks(item)}</b>
            {item.handoff_note && <p>{item.handoff_note}</p>}
            <HandoffActions {...question} />
          </div>
        )}
        {!question && reason && (
          <div className="item-card-question" role="note">
            <b>{reason}</b>
            {link && (
              <a
                className="item-card-question-action"
                href={link}
                target="_blank"
                rel="noreferrer"
              >
                {linkText}
              </a>
            )}
          </div>
        )}
        {item.note && !(block && item.status === "blocked") && (
          <p className="selected-note">{item.note}</p>
        )}
        {link && !(!question && reason) && (
          <p className="selected-actions">
            <a href={link} target="_blank" rel="noreferrer">
              {linkText}
            </a>
          </p>
        )}
        {subItems.length > 0 && (
          <div className="item-card-section">
            <h3>
              Sub-items ·{" "}
              {allDone ? (
                <span className="attention-all-done">
                  All {subItems.length} done ✓
                </span>
              ) : (
                `${done} of ${subItems.length} done`
              )}
            </h3>
            {allDone && !finished && (
              <p className="item-card-ready-hint">Ready to mark done?</p>
            )}
            <progress
              className="item-card-progress"
              max={subItems.length}
              value={done}
              aria-label={`${done} of ${subItems.length} sub-items done`}
            />
            <ul className="item-card-subitems">
              {subItems.map(({ item: child, assigned }) => (
                <li
                  key={child.id}
                  data-done={child.status === "done" || undefined}
                >
                  <label>
                    <input
                      type="checkbox"
                      checked={child.status === "done"}
                      disabled={!toggleSubItem}
                      onChange={(event) =>
                        toggleSubItem?.(child.id, event.currentTarget.checked)
                      }
                    />
                    <span>{child.title}</span>
                  </label>
                  {assigned && (
                    <small>
                      <AgentState state={assigned} />
                    </small>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {reports.length > 0 && (
          <div className="item-card-section">
            <h3>Latest from {owner}</h3>
            <ol className="item-card-reports">
              {reports.map((event) => {
                const at = workspaceInstant(event.at);
                const ago = Number.isFinite(at) ? shortAgo(at, now) : "";
                return (
                  <li key={event.id}>
                    <time dateTime={event.at}>
                      {ago && ago !== "just now" ? `${ago} ago` : ago}
                    </time>
                    <ReportText text={progressNote(event)} />
                  </li>
                );
              })}
            </ol>
          </div>
        )}
        {criteria.length > 0 && (
          <div className="item-card-section">
            <h3>Acceptance</h3>
            <AcceptanceMarks
              criteria={criteria}
              probabilities={verdict?.probabilities}
            />
          </div>
        )}
        {(hasLinks || startDependencyPick || openGraph) && (
          <div className="item-card-section selected-dependencies">
            <h3>Dependencies</h3>
            {!!links?.needs.length && (
              <>
                <h4>Needs first</h4>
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
                <h4>Then unblocks</h4>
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
            <div className="item-card-links">
              {startDependencyPick && (
                <>
                  <button
                    type="button"
                    aria-label="＋ Needs first"
                    onClick={() => startDependencyPick("needs")}
                  >
                    + Needs first
                  </button>
                  <button
                    type="button"
                    aria-label="＋ Unblocks"
                    onClick={() => startDependencyPick("unblocks")}
                  >
                    + Unblocks
                  </button>
                </>
              )}
              {openGraph && (
                <button
                  type="button"
                  aria-label="Open dependency graph"
                  onClick={openGraph}
                >
                  Open graph
                </button>
              )}
            </div>
          </div>
        )}
        {history && (
          <details className="selected-history">
            <summary>History</summary>
            {history}
          </details>
        )}
      </div>
      <div className="item-card-foot">
        {finished
          ? reopen && (
              <button
                type="button"
                className="item-card-button"
                data-primary
                onClick={reopen}
              >
                Reopen
              </button>
            )
          : finish && (
              <>
                <button
                  type="button"
                  className="item-card-button"
                  data-primary
                  onClick={() => finish("done")}
                >
                  ✓ Done
                </button>
                <button
                  type="button"
                  className="item-card-button"
                  onClick={() => finish("cancelled")}
                >
                  Won't do
                </button>
              </>
            )}
        <CardMenuButton
          title={item.title}
          menu={menu}
          remove={remove}
          teachUnwanted={teachUnwanted}
        />
      </div>
    </section>
  );
}
