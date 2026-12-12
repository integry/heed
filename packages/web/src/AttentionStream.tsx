import {
  effectiveSchedule,
  isBlocked,
  workspaceCalendar,
  workspaceInstant,
  type CanvasItem,
  type Project,
  type StreamRow,
} from "@heedwork/core";
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useItemDoubleTap } from "./SelectedItem";
import { badgeProject, ProjectBadge } from "./ProjectBadge";
import { AgeTag, rolledOverAge } from "./AgeTag";
import {
  AgentState,
  agentState,
  asker,
  asks,
  handoffOptions,
  itemOwner,
} from "./agent-state";
import { hasFixedOrder, reorderMove, type StreamMove } from "./stream-move";
import { useItemDrag, type DropSlot } from "./use-item-drag";
import {
  flattenRows,
  needsReason,
  rowCount,
  type AttentionGroup,
  type AttentionGroups,
  type DependencyNote,
} from "./workspace-view";

const labels: Record<AttentionGroup, string> = {
  needs: "Needs you",
  today: "Up next today",
  week: "This week",
  done: "Done today",
};

/** Review choices for a rolled-over row. */
export type TriageAction = "keep" | "week" | "drop";

/** Answering a handoff: options wait a few seconds so they can be undone. */
export interface HandoffAnswers {
  /** Item IDs with an answer waiting to be sent, and its text. */
  pending: ReadonlyMap<string, string>;
  answer: (item: CanvasItem, text: string) => void;
  /** Focuses the text line in reply mode for the item's question. */
  reply: (item: CanvasItem) => void;
  /** The item whose question the text line is replying to. */
  replying?: string;
  /** Takes back an answer still waiting out its undo delay. */
  withdraw?: (id: string) => void;
  disabled: boolean;
  replyDisabled: boolean;
}

type AttentionSlot = DropSlot & { anchor: string };
type AttentionDrag = ReturnType<typeof useItemDrag<AttentionSlot, HTMLElement>>;

type RowProps = {
  group: AttentionGroup;
  items: ReadonlyMap<string, CanvasItem>;
  projects: ReadonlyMap<string, Project>;
  notes: ReadonlyMap<string, DependencyNote>;
  calendar: ReturnType<typeof workspaceCalendar>;
  timeFormat: Intl.DateTimeFormat;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  now: number;
  selectedId: string | null;
  select: (id: string) => void;
  editTitle?: (id: string) => void;
  ordering?: AttentionDrag;
  move: (
    id: string,
    anchor: string,
    side: DropSlot["side"],
    focusedRow?: HTMLButtonElement,
  ) => void;
  rolledOver: ReadonlySet<string>;
  reviewing: boolean;
  triage?: (item: CanvasItem, action: TriageAction) => void;
  answers?: HandoffAnswers;
  /** The row linked to a hovered radar bubble, or to this row's own hover. */
  highlightedId?: string | null;
  /** Reports the hovered or focused review row, so its bubble lights up. */
  highlight?: (id: string | null) => void;
  /** Marks an item done: offered on Needs you rows that ask no question. */
  finish?: (item: CanvasItem) => void;
};

function scrollPane(stream: HTMLElement) {
  const stage = stream.closest<HTMLElement>(".attention-stage");
  return stage && getComputedStyle(stage).overflowY === "auto" ? stage : stream;
}

const scheduledDay = new Intl.DateTimeFormat("en", {
  weekday: "short",
  timeZone: "UTC",
});

/** How long ago, as the Stream's time column reads it: "now", "10 min", "3 h". */
export function agoLabel(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h`;
}

/** "ready: X is done", "after: X (+2 more)", "that is This week", "2 items wait on this". */
function dependencyParts(note?: DependencyNote, now?: number): ReactNode[] {
  if (!note) return [];
  const { after, conflict, holds, ready } = note;
  return [
    ready && (
      <span className="attention-ready">
        ready: {ready.title} {ready.dropped ? "was dropped" : "is done"}
        {now !== undefined && ` · ${agoLabel(ready.at, now)}`}
      </span>
    ),
    after && (
      <span className="attention-after">
        after: {after.title}
        {after.more > 0 && ` (+${after.more} more)`}
      </span>
    ),
    conflict && <span className="attention-conflict">that is {conflict}</span>,
    holds !== undefined &&
      holds > 0 &&
      `${holds} ${holds === 1 ? "item waits" : "items wait"} on this`,
  ];
}

const BLOCK_REASON_LENGTH = 48;

/** "Blocked: waiting for X", "Blocked: <the agent's note>", or "Blocked". */
export function blockedLabel(
  item: CanvasItem,
  items: ReadonlyMap<string, CanvasItem>,
) {
  const prerequisite = item.blocked_by_reason_id
    ? items.get(item.blocked_by_reason_id)
    : undefined;
  const reason = prerequisite
    ? `waiting for ${prerequisite.title}`
    : item.note?.trim().replace(/\s+/g, " ");
  if (!reason) return "Blocked";
  const chars = [...reason];
  if (chars.length <= BLOCK_REASON_LENGTH) return `Blocked: ${reason}`;
  // Cut at a word boundary when there is one in the second half.
  const cut = chars.slice(0, BLOCK_REASON_LENGTH - 1).join("");
  const space = cut.lastIndexOf(" ");
  const short = space > BLOCK_REASON_LENGTH / 2 ? cut.slice(0, space) : cut;
  return `Blocked: ${short.trimEnd()}…`;
}

/** What a row's second line says, joined with " · ". */
function rowParts(
  item: CanvasItem,
  {
    group,
    now,
    notes,
    items,
    calendar,
    timeFormat,
  }: Pick<
    RowProps,
    "group" | "now" | "notes" | "items" | "calendar" | "timeFormat"
  >,
): ReactNode[] {
  if (group === "done") {
    const completed = workspaceInstant(item.completed_at);
    return [
      itemOwner(item),
      Number.isFinite(completed) && `done ${timeFormat.format(completed)}`,
    ];
  }
  const state = agentState(item, now);
  const time = workspaceInstant(item.time_at);
  const fixedToday =
    item.time_type === "fixed" &&
    Number.isFinite(time) &&
    calendar.localDate(time) === calendar.today;
  const scheduled = effectiveSchedule(item, items);
  const { done, total } = item.progress;
  return [
    state && <AgentState state={state} />,
    total > 0 &&
      (done >= total ? (
        <span className="attention-all-done">All {total} done ✓</span>
      ) : (
        `${done}/${total} done`
      )),
    fixedToday && `at ${timeFormat.format(time)}`,
    group === "week" && scheduled && scheduledDay.format(Date.parse(scheduled)),
    isBlocked(item) && (
      <span className="attention-blocked">{blockedLabel(item, items)}</span>
    ),
    item.unwanted_mark ? "might be unwanted" : null,
    ...dependencyParts(notes.get(item.id), now),
  ];
}

function QuestionLine({
  item,
  now,
  reviewing,
  pending,
}: {
  item: CanvasItem;
  now: number;
  reviewing: boolean;
  pending?: string;
}) {
  if (reviewing)
    return (
      <>Question from {asker(item)} waiting · answer it after the review</>
    );
  if (pending !== undefined)
    return (
      <>
        Sending “{pending}” to {asker(item)}…
      </>
    );
  // No question text: say why the item needs the user.
  const reason = needsReason(item, now);
  if (reason) return <>{reason}</>;
  if (!item.handoff)
    return <>{agentState(item, now)?.text ?? "Agent stopped reporting"}</>;
  return (
    <>
      {asks(item)}: {item.handoff_note}
    </>
  );
}

function TriageBar({
  item,
  triage,
}: {
  item: CanvasItem;
  triage: NonNullable<RowProps["triage"]>;
}) {
  return (
    <div
      className="attention-triage"
      role="group"
      aria-label={`Review ${item.title}`}
    >
      <button type="button" onClick={() => triage(item, "keep")}>
        Keep today
      </button>
      <button
        type="button"
        onClick={() => triage(item, "week")}
        // An active item stays in Today whatever its schedule.
        disabled={item.status === "active"}
        title={
          item.status === "active"
            ? "Active items stay in Today until their agent stops"
            : undefined
        }
      >
        This week
      </button>
      <button type="button" onClick={() => triage(item, "drop")}>
        Drop
      </button>
    </div>
  );
}

function hasRolledOver(
  rows: StreamRow<CanvasItem>[],
  rolledOver: ReadonlySet<string>,
): boolean {
  return rows.some(
    ({ item, children }) =>
      rolledOver.has(item.id) || hasRolledOver(children, rolledOver),
  );
}

/**
 * Review mode lists only what is being reviewed: rolled-over rows, and the
 * parents that hold one, with their other children left out.
 */
export function reviewRows(
  rows: StreamRow<CanvasItem>[],
  rolledOver: ReadonlySet<string>,
): StreamRow<CanvasItem>[] {
  return rows.flatMap((row) => {
    const children = reviewRows(row.children, rolledOver);
    return rolledOver.has(row.item.id) || children.length
      ? [{ ...row, children }]
      : [];
  });
}

function Rows({
  rows,
  id: listId,
  ...props
}: RowProps & {
  rows: StreamRow<CanvasItem>[];
  id?: string;
}) {
  const {
    group,
    now,
    selectedId,
    select,
    editTitle,
    collapsed,
    toggle,
    projects,
    ordering,
    move,
    items,
    calendar,
    rolledOver,
    reviewing,
    triage,
    answers,
    highlightedId,
    finish,
  } = props;
  const prefix = useId();
  const doubleTap = useItemDoubleTap();
  const movable =
    ordering && !reviewing
      ? rows.map(({ item }) => item).filter((item) => !hasFixedOrder(item))
      : [];
  return (
    <ul className="attention-rows" id={listId}>
      {rows.map(({ item, children }) => {
        const project = badgeProject(item.project_id, projects);
        // Review mode opens a parent so its rolled-over sub-items can be triaged.
        const expanded =
          !collapsed.has(item.id) ||
          (reviewing && hasRolledOver(children, rolledOver));
        const index = movable.indexOf(item);
        const reorderable = index >= 0 && movable.length > 1;
        const drag = ordering?.drag;
        const rolled = rolledOver.has(item.id);
        // The shared age rule: a tag only while the item is rolled over.
        const days = rolledOverAge(item, items, calendar);
        const inReview = rolled && reviewing;
        const pending = answers?.pending.get(item.id);
        const question = group === "needs";
        const options =
          question && item.handoff && !inReview && pending === undefined
            ? handoffOptions(item)
            : [];
        const parts = question ? [] : rowParts(item, props).filter(Boolean);
        // A Needs you row with no question text still offers a next step.
        const reasoned =
          question && !inReview && pending === undefined
            ? needsReason(item, now) !== null
            : false;

        const id = `${prefix}-${item.id}`;
        const subId = `${id}-sub`;
        const hasSub = question || parts.length > 0;
        return (
          <li
            key={item.id}
            data-has-children={children.length > 0 || undefined}
            data-attention-item={item.id}
            data-reorderable={reorderable || undefined}
            data-reordering={drag?.id === item.id || undefined}
            data-rolled-over={rolled || undefined}
            data-review={inReview || undefined}
            data-replying={
              (question && answers?.replying === item.id) || undefined
            }
            data-highlighted={
              (reviewing && highlightedId === item.id) || undefined
            }
            data-insert={
              drag?.slot?.anchor === item.id ? drag.slot.side : undefined
            }
          >
            <div className="attention-line">
              {reorderable && ordering && (
                <button
                  className="text-control attention-grip"
                  type="button"
                  tabIndex={-1}
                  aria-label={`Drag to reorder ${item.title}`}
                  onPointerDown={(event) =>
                    ordering.startDrag(event, item.id, { touchHold: false })
                  }
                  onPointerMove={ordering.dragPointer}
                  onPointerUp={ordering.endDrag}
                  onPointerCancel={ordering.endDrag}
                  onLostPointerCapture={ordering.endDrag}
                >
                  <span aria-hidden="true">⠿</span>
                </button>
              )}
              <button
                className="attention-row"
                type="button"
                data-finished={
                  group === "done" || item.status === "cancelled" || undefined
                }
                // The full title names the row and shows on hover; the row
                // reads the short title, as the radar does.
                aria-label={item.title}
                title={listTitle(item) !== item.title ? item.title : undefined}
                aria-describedby={
                  [hasSub && subId, days !== null && `${id}-age`]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
                aria-pressed={selectedId === item.id}
                aria-keyshortcuts={
                  reorderable ? "Alt+ArrowUp Alt+ArrowDown" : undefined
                }
                onClick={(event) => {
                  if (editTitle && doubleTap(event, item.id))
                    editTitle(item.id);
                  else select(item.id);
                }}
                onDoubleClick={
                  editTitle
                    ? (event) => {
                        if (
                          !("pointerType" in event.nativeEvent) ||
                          event.nativeEvent.pointerType !== "touch"
                        )
                          editTitle(item.id);
                      }
                    : undefined
                }
                onKeyDown={
                  reorderable
                    ? (event) => {
                        if (
                          !event.altKey ||
                          event.ctrlKey ||
                          event.metaKey ||
                          event.shiftKey
                        )
                          return;
                        if (
                          event.key !== "ArrowUp" &&
                          event.key !== "ArrowDown"
                        )
                          return;
                        event.preventDefault();
                        const up = event.key === "ArrowUp";
                        const anchor = movable[index + (up ? -1 : 1)];
                        if (anchor)
                          move(
                            item.id,
                            anchor.id,
                            up ? "before" : "after",
                            event.currentTarget,
                          );
                      }
                    : undefined
                }
              >
                {project && (
                  <ProjectBadge project={project} title={project.name} slot />
                )}
                <span className="attention-copy">
                  <span className="attention-title">{listTitle(item)}</span>
                  {hasSub && (
                    <span id={subId} className="attention-agent">
                      {question ? (
                        <QuestionLine
                          item={item}
                          now={now}
                          reviewing={inReview}
                          pending={pending}
                        />
                      ) : (
                        parts.map((part, index) => (
                          <Fragment key={index}>
                            {index > 0 && " · "}
                            {part}
                          </Fragment>
                        ))
                      )}
                    </span>
                  )}
                </span>
              </button>
              <AgeTag days={days} id={`${id}-age`} />
              {children.length > 0 && (
                <button
                  className="text-control attention-expand"
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={expanded ? `${id}-children` : undefined}
                  aria-label={`${expanded ? "Collapse" : "Expand"} ${item.title}`}
                  onClick={() => toggle(item.id)}
                >
                  {expanded ? "−" : "+"}
                </button>
              )}
            </div>
            {/* An agent that went quiet: Check opens the card, the same as
                the row, as an ordinary outlined button (solid dark is kept
                for the card's ✓ Done); Mark done is a quieter text action
                beside it. */}
            {reasoned && !item.handoff && (
              <div
                className="attention-answers"
                role="group"
                aria-label={`Act on ${item.title}`}
              >
                <button type="button" onClick={() => select(item.id)}>
                  Check
                </button>
                {finish && (
                  <button
                    type="button"
                    className="text-control attention-secondary"
                    onClick={() => finish(item)}
                  >
                    Mark done
                  </button>
                )}
              </div>
            )}
            {question &&
              answers?.withdraw &&
              pending !== undefined &&
              !inReview && (
                <div
                  className="attention-answers"
                  role="group"
                  aria-label={`Sending to ${asker(item)}`}
                >
                  <button
                    type="button"
                    className="text-control attention-secondary"
                    onClick={() => answers.withdraw!(item.id)}
                  >
                    Undo
                  </button>
                </div>
              )}
            {question && answers && item.handoff === 1 && !inReview && (
              <div
                className="attention-answers"
                role="group"
                aria-label={`Answer ${item.title}`}
              >
                {options.map((option, index) => (
                  <button
                    key={index}
                    type="button"
                    disabled={answers.disabled}
                    onClick={() => answers.answer(item, option)}
                  >
                    {option}
                  </button>
                ))}
                {pending === undefined && (
                  <button
                    type="button"
                    disabled={answers.disabled || answers.replyDisabled}
                    onClick={() => answers.reply(item)}
                  >
                    Reply…
                  </button>
                )}
                {reasoned && finish && (
                  <button type="button" onClick={() => finish(item)}>
                    Mark done
                  </button>
                )}
              </div>
            )}
            {inReview && triage && <TriageBar item={item} triage={triage} />}
            {children.length > 0 && expanded && (
              <Rows id={`${id}-children`} rows={children} {...props} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The title a list row shows: the short title when the item has one, as the
 * radar's label does. The full title names the row and shows on hover.
 */
export function listTitle(item: Pick<CanvasItem, "title" | "short_title">) {
  return item.short_title?.trim() || item.title;
}

/** The compact Needs you list under an open card shows at most this many rows. */
export const NEEDS_STRIP_CHIPS = 5;

/**
 * One row of a compact list under the open card: the project badge and the
 * short title, borderless with a hover tint, the full title on hover.
 */
function CompactRow({
  item,
  projects,
  select,
  age,
}: {
  item: CanvasItem;
  projects: ReadonlyMap<string, Project>;
  select: (id: string) => void;
  age?: number | null;
}) {
  const project = badgeProject(item.project_id, projects);
  return (
    <li>
      <button
        type="button"
        aria-label={item.title}
        title={item.title}
        onClick={() => select(item.id)}
      >
        {project && (
          <ProjectBadge project={project} title={project.name} slot />
        )}
        <span className="attention-title">{listTitle(item)}</span>
        {age !== undefined && <AgeTag days={age} />}
      </button>
    </li>
  );
}

/**
 * Under the item card: the other questions, as plain rows like Up next that
 * open their card, then "+N more", which scrolls to the Needs you list.
 */
export function NeedsStrip({
  rows,
  openId,
  select,
  projects,
  showAll,
}: {
  rows: StreamRow<CanvasItem>[];
  openId: string | null;
  select: (id: string) => void;
  projects: ReadonlyMap<string, Project>;
  /** Closes the card and scrolls to the Needs you list. */
  showAll: () => void;
}) {
  // A sub-item that needs the user nests under a parent that does too.
  const all = flattenRows(rows);
  const others = all.filter(({ id }) => id !== openId);
  if (!others.length) return null;
  const label =
    others.length === all.length
      ? `Needs you · ${all.length}`
      : `${others.length} more ${others.length === 1 ? "needs" : "need"} you`;
  const shown = others.slice(0, NEEDS_STRIP_CHIPS);
  const rest = others.length - shown.length;
  return (
    <section
      className="attention-card attention-needs-strip attention-compact-list"
      aria-label={label}
    >
      <h2>{label}</h2>
      <ul>
        {shown.map((item) => (
          <CompactRow
            key={item.id}
            item={item}
            projects={projects}
            select={select}
          />
        ))}
        {rest > 0 && (
          <li>
            <button
              type="button"
              className="attention-compact-more"
              aria-label={`Show ${rest} more in Needs you`}
              onClick={showAll}
            >
              +{rest} more
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

/** The compact Up next list under an open card shows at most this many rows. */
export const UP_NEXT_COMPACT_ROWS = 5;

/**
 * The compact Up next list's rows: Up next today without the open item, the
 * first `UP_NEXT_COMPACT_ROWS` of them shown and the rest counted for
 * "+N more". The heading's count is `shown.length + more`.
 */
export function upNextCompactRows(
  rows: StreamRow<CanvasItem>[],
  openId: string | null,
) {
  const all = flattenRows(rows).filter(({ id }) => id !== openId);
  const shown = all.slice(0, UP_NEXT_COMPACT_ROWS);
  return { shown, more: all.length - shown.length };
}

/**
 * Under the open card, in whatever room the column has left: the next few
 * Up next today rows, one tap from their cards, then "+N more", which closes
 * the card and shows the full list. CSS hides it when there is no room.
 */
function UpNextCompact({
  rows,
  openId,
  select,
  items,
  projects,
  calendar,
  showAll,
}: {
  rows: StreamRow<CanvasItem>[];
  openId: string | null;
  select: (id: string) => void;
  items: ReadonlyMap<string, CanvasItem>;
  projects: ReadonlyMap<string, Project>;
  calendar: ReturnType<typeof workspaceCalendar>;
  showAll: () => void;
}) {
  const { shown, more } = upNextCompactRows(rows, openId);
  if (!shown.length) return null;
  const label = `Up next · ${shown.length + more}`;
  return (
    <section className="attention-up-next-compact" aria-label={label}>
      <div className="attention-card attention-compact-list">
        <h2>{label}</h2>
        <ul>
          {shown.map((item) => (
            <CompactRow
              key={item.id}
              item={item}
              projects={projects}
              select={select}
              age={rolledOverAge(item, items, calendar)}
            />
          ))}
          {more > 0 && (
            <li>
              <button
                type="button"
                className="attention-compact-more"
                aria-label={`Show ${more} more in Up next today`}
                onClick={showAll}
              >
                +{more} more
              </button>
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

export function AttentionStream({
  groups,
  rolledOver,
  items,
  projects,
  notes,
  timezone,
  now,
  selectedId,
  select,
  editTitle,
  reorder,
  triage,
  answers,
  card,
  closeCard,
  reviewing,
  setReviewing,
  highlightedId,
  highlight,
  finish,
  start,
}: Pick<
  RowProps,
  | "items"
  | "projects"
  | "notes"
  | "now"
  | "selectedId"
  | "select"
  | "editTitle"
  | "rolledOver"
  | "triage"
  | "answers"
  | "reviewing"
  | "highlightedId"
  | "highlight"
  | "finish"
> & {
  groups: AttentionGroups;
  timezone: string;
  reorder?: (mutation: StreamMove) => boolean;
  /** The item card, or the not-wanted proposal, shown in place of the lists. */
  card?: ReactNode;
  /** A new workspace's first-run card, shown above the (empty) lists. */
  start?: ReactNode;
  /** Closes the card, back to the lists. */
  closeCard?: () => void;
  /**
   * Enters or leaves review mode. The app owns it, so an item card opened
   * from the radar during review returns to the review when it closes.
   */
  setReviewing: (reviewing: boolean) => void;
}) {
  const calendar = useMemo(
    () => workspaceCalendar(now, timezone),
    [now, timezone],
  );
  const timeFormat = useMemo(
    () =>
      new Intl.DateTimeFormat("en", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone: timezone,
      }),
    [timezone],
  );
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  useEffect(() => {
    if (!reviewing || card) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        (event.target instanceof Element &&
          event.target.closest(
            "input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog, [role='dialog']",
          ))
      )
        return;
      event.preventDefault();
      setReviewing(false);
    }
    // Before the workspace's own Escape handling, which leaves item views.
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [reviewing, card, setReviewing]);

  /** The review row under the pointer or holding focus lights its bubble. */
  function highlightFrom(target: EventTarget | null) {
    if (!highlight || !reviewing || card) return;
    const row =
      target instanceof Element
        ? target.closest<HTMLElement>("li[data-review]")
        : null;
    highlight(row?.dataset.attentionItem ?? null);
  }

  const keyboardRow = useRef<HTMLButtonElement>(null);
  const peers = useMemo(() => {
    const peers = new Map<string, CanvasItem[]>();
    function collect(rows: StreamRow<CanvasItem>[]) {
      const siblings = rows.map(({ item }) => item);
      for (const { item, children } of rows) {
        peers.set(item.id, siblings);
        if (children.length) collect(children);
      }
    }
    collect(groups.today);
    collect(groups.week);
    return peers;
  }, [groups]);

  function move(
    itemId: string,
    anchor: string,
    side: DropSlot["side"],
    focusedRow?: HTMLButtonElement,
  ) {
    const siblings = peers.get(itemId);
    if (!reorder || !siblings || peers.get(anchor) !== siblings) return;
    const mutation = reorderMove(siblings, itemId, anchor, side);
    if (!mutation) return;
    keyboardRow.current = focusedRow ?? null;
    if (!reorder(mutation)) keyboardRow.current = null;
  }

  useLayoutEffect(() => {
    const row = keyboardRow.current;
    keyboardRow.current = null;
    if (!row?.isConnected) return;
    if (document.activeElement === document.body)
      row.focus({ preventScroll: true });
    if (document.activeElement === row)
      row.scrollIntoView?.({ block: "nearest" });
  }, [groups]);

  const ordering = useItemDrag<AttentionSlot, HTMLElement>(
    Boolean(reorder) && !reviewing,
    (itemId, slot) => {
      if (slot) move(itemId, slot.anchor, slot.side);
    },
    (x, y, stream, itemId) => {
      const siblings = peers.get(itemId);
      let row = document
        .elementFromPoint(x, y)
        ?.closest<HTMLElement>("[data-attention-item]");
      while (siblings && row && stream.contains(row)) {
        const anchor = row.dataset.attentionItem!;
        if (peers.get(anchor) === siblings) {
          if (anchor === itemId || !row.dataset.reorderable) return null;
          const rect = row
            .querySelector(":scope > .attention-line > .attention-row")!
            .getBoundingClientRect();
          return {
            band:
              row.closest("[data-group]")?.getAttribute("data-group") ===
              "today"
                ? "today"
                : "this-week",
            anchor,
            side: y < rect.top + rect.height / 2 ? "before" : "after",
          };
        }
        row = row.parentElement?.closest<HTMLElement>("[data-attention-item]");
      }
      return null;
    },
    () => {},
    false,
    scrollPane,
  );
  const { root } = ordering;

  useEffect(() => {
    if (!selectedId) return;
    setCollapsed((previous) => {
      let next: Set<string> | undefined;
      let parent = items.get(selectedId)?.parent_id;
      while (parent) {
        if (previous.has(parent)) {
          next ??= new Set(previous);
          next.delete(parent);
        }
        parent = items.get(parent)?.parent_id;
      }
      return next ?? previous;
    });
  }, [items, selectedId]);

  function toggle(itemId: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  const rowProps = {
    items,
    projects,
    notes,
    calendar,
    timeFormat,
    collapsed,
    toggle,
    now,
    selectedId,
    select,
    editTitle,
    move,
    rolledOver,
    reviewing,
    triage,
    answers,
    highlightedId,
    finish,
  };
  // While reviewing, each list keeps only the rows under review; the rest
  // come back when the review ends.
  const shown = reviewing
    ? (Object.fromEntries(
        (Object.keys(labels) as AttentionGroup[]).map((group) => [
          group,
          reviewRows(groups[group], rolledOver),
        ]),
      ) as unknown as AttentionGroups)
    : groups;
  const sections = (Object.keys(labels) as AttentionGroup[]).filter(
    (group) =>
      shown[group].length > 0 ||
      (!reviewing && group === "today" && rolledOver.size > 0),
  );
  // Needs you collapses to one line while reviewing, as under an open card.
  const waiting = reviewing
    ? rowCount(groups.needs) - rowCount(shown.needs)
    : 0;
  const waitingLabel = shown.needs.length
    ? `${waiting} more ${waiting === 1 ? "needs" : "need"} you`
    : `Needs you · ${waiting}`;

  // "+N more" closes the card, then the lists scroll to that group.
  const showGroup = useRef<AttentionGroup | null>(null);
  useLayoutEffect(() => {
    const group = showGroup.current;
    if (card || !group) return;
    showGroup.current = null;
    const section = root.current?.querySelector<HTMLElement>(
      `[data-group="${group}"]`,
    );
    if (!section) return;
    section
      .querySelector<HTMLElement>(".attention-row")
      ?.focus({ preventScroll: true });
    section.scrollIntoView?.({ block: "start" });
  }, [card, root]);

  return (
    <aside
      ref={root}
      className="attention-stream"
      aria-label="Day stream"
      data-card={card ? true : undefined}
      data-review={reviewing || undefined}
      onPointerOver={(event) => highlightFrom(event.target)}
      onPointerLeave={() => highlightFrom(null)}
      onFocus={(event) => highlightFrom(event.target)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          highlightFrom(null);
      }}
    >
      {card ? (
        <>
          {/* On a phone's Radar view the card is a bottom sheet, and this
              its grab handle (see `usePhoneSheet`); hidden elsewhere. */}
          <div className="phone-sheet-handle" aria-hidden="true" />
          {card}
          <NeedsStrip
            rows={groups.needs}
            openId={selectedId}
            select={select}
            projects={projects}
            showAll={() => {
              showGroup.current = "needs";
              closeCard?.();
            }}
          />
          <UpNextCompact
            rows={groups.today}
            openId={selectedId}
            select={select}
            items={items}
            projects={projects}
            calendar={calendar}
            showAll={() => {
              showGroup.current = "today";
              closeCard?.();
            }}
          />
        </>
      ) : (
        <>
          {start}
          {reviewing && (
            <div className="attention-review-bar" role="status">
              <span>
                <span aria-hidden="true">↻ </span>
                <b>Reviewing rolled over</b> ·{" "}
                <span className="attention-review-left">
                  {rolledOver.size} left
                </span>
              </span>
              <button type="button" onClick={() => setReviewing(false)}>
                Done reviewing
              </button>
            </div>
          )}
          {waiting > 0 && (
            <section
              className="attention-card attention-needs-strip attention-review-needs"
              aria-label={waitingLabel}
            >
              <h2>
                {waitingLabel}
                <small> · after the review</small>
              </h2>
            </section>
          )}
          {sections.map((group) => (
            <section
              key={group}
              className="attention-card"
              data-group={group}
              aria-label={labels[group]}
            >
              {/* While reviewing, the "Reviewing rolled over · N left" bar
                  titles Up next: no "Up next today · N" sub-header repeats
                  it. Needs you keeps its heading. */}
              {!(reviewing && group === "today") && (
                <div className="attention-card-head">
                  <h2>
                    {labels[group]} · {rowCount(shown[group])}
                  </h2>
                  {group === "today" &&
                    !reviewing &&
                    reorder &&
                    groups.today.length > 1 && (
                      <small className="attention-hint" aria-hidden="true">
                        drag ⠿ to reorder
                      </small>
                    )}
                </div>
              )}
              {group === "today" && !reviewing && rolledOver.size > 0 && (
                <div className="attention-banner">
                  <span aria-hidden="true">↻</span>
                  <span>
                    <b>{rolledOver.size} rolled over</b>: in Today for 3+ days
                  </span>
                  <button
                    type="button"
                    aria-label={`Review ${rolledOver.size} rolled over`}
                    onClick={() => setReviewing(true)}
                  >
                    Review
                  </button>
                </div>
              )}
              {shown[group].length > 0 ? (
                <Rows
                  rows={shown[group]}
                  group={group}
                  {...rowProps}
                  ordering={
                    reorder && (group === "today" || group === "week")
                      ? ordering
                      : undefined
                  }
                />
              ) : (
                <p className="attention-empty">Nothing else today.</p>
              )}
            </section>
          ))}
        </>
      )}
    </aside>
  );
}
