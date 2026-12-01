import {
  effectiveSchedule,
  INBOX_PROJECT_ID,
  projectCode,
  projectColor,
  workspaceInstant,
  type CanvasItem,
  type Project,
  type StreamRow,
} from "@heedwork/core";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { lastSeen } from "./RadarBubble";
import { hasFixedOrder, reorderMove, type StreamMove } from "./stream-move";
import { useItemDrag, type DropSlot } from "./use-item-drag";
import type {
  AttentionGroup,
  AttentionGroups,
  DependencyNote,
} from "./workspace-view";

const labels: Record<AttentionGroup, string> = {
  needs: "Needs you",
  ready: "Ready",
  working: "Working now",
  today: "Today",
  done: "Done",
  week: "This week",
};

type AttentionSlot = DropSlot & { anchor: string };
type AttentionDrag = ReturnType<typeof useItemDrag<AttentionSlot, HTMLElement>>;

type RowProps = {
  group: AttentionGroup;
  items: ReadonlyMap<string, CanvasItem>;
  projects: ReadonlyMap<string, Project>;
  notes: ReadonlyMap<string, DependencyNote>;
  formats: ReturnType<typeof streamTimeFormats>;
  collapsed: ReadonlySet<string>;
  toggle: (id: string) => void;
  now: number;
  selectedId: string | null;
  select: (id: string) => void;
  ordering?: AttentionDrag;
  move: (
    id: string,
    anchor: string,
    side: DropSlot["side"],
    focusedRow?: HTMLButtonElement,
  ) => void;
};

function scrollPane(stream: HTMLElement) {
  const stage = stream.closest<HTMLElement>(".attention-stage");
  return stage && getComputedStyle(stage).overflowY === "auto" ? stage : stream;
}

const scheduledDay = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  timeZone: "UTC",
});

function streamTimeFormats(timezone: string) {
  return {
    time: new Intl.DateTimeFormat(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: timezone,
    }),
    weekday: new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      timeZone: timezone,
    }),
  };
}

/** How long ago, as the Stream's time column reads it: "now", "10 min", "3 h". */
export function agoLabel(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h`;
}

function rowTime({
  item,
  group,
  formats,
  items,
  notes,
  now,
}: Pick<RowProps, "group" | "formats" | "items" | "notes" | "now"> & {
  item: CanvasItem;
}) {
  if (group === "working") return "now";
  const ready = notes.get(item.id)?.ready;
  if (group === "ready" && ready) return agoLabel(ready.at, now);
  const timestamp = workspaceInstant(
    group === "done" ? item.completed_at : item.time_at,
  );
  if (group === "week") {
    const scheduled = effectiveSchedule(item, items);
    if (scheduled) return scheduledDay.format(Date.parse(scheduled));
    if (Number.isFinite(timestamp)) return formats.weekday.format(timestamp);
  } else if (Number.isFinite(timestamp)) {
    return formats.time.format(timestamp);
  }
  return "·";
}

/** "ready: X is done", "after: X (+2 more) · that is This week", "2 items wait on this". */
function DependencyDetail({ note }: { note?: DependencyNote }) {
  if (!note) return null;
  const { after, conflict, holds, ready } = note;
  return (
    <>
      {ready && (
        <>
          {" · "}
          <span className="attention-ready">
            ready: {ready.title} {ready.dropped ? "was dropped" : "is done"}
          </span>
        </>
      )}
      {after && (
        <>
          {" · "}
          <span className="attention-after">
            after: {after.title}
            {after.more > 0 && ` (+${after.more} more)`}
          </span>
        </>
      )}
      {conflict && (
        <>
          {" · "}
          <span className="attention-conflict">that is {conflict}</span>
        </>
      )}
      {holds !== undefined && holds > 0 && (
        <>
          {" · "}
          {holds} {holds === 1 ? "item waits" : "items wait"} on this
        </>
      )}
    </>
  );
}

function Rows({
  rows,
  id: listId,
  ...props
}: RowProps & { rows: StreamRow<CanvasItem>[]; id?: string }) {
  const {
    group,
    now,
    selectedId,
    select,
    collapsed,
    toggle,
    notes,
    projects,
    ordering,
    move,
  } = props;
  const prefix = useId();
  const movable = ordering
    ? rows.map(({ item }) => item).filter((item) => !hasFixedOrder(item))
    : [];
  return (
    <ul className="attention-rows" id={listId}>
      {rows.map(({ item, children }) => {
        const stamp = rowTime({ item, ...props });
        const project =
          item.project_id === INBOX_PROJECT_ID
            ? undefined
            : projects.get(item.project_id);
        const expanded = !collapsed.has(item.id);
        const index = movable.indexOf(item);
        const reorderable = index >= 0 && movable.length > 1;
        const drag = ordering?.drag;
        const detail =
          group === "needs" && !item.handoff
            ? lastSeen(item.last_heartbeat_at, now)
            : group === "needs"
              ? item.handoff_note
              : group === "working"
                ? item.note
                : item.time_type === "fixed"
                  ? "fixed time"
                  : null;

        const id = `${prefix}-${item.id}`;
        return (
          <li
            key={item.id}
            data-has-children={children.length > 0 || undefined}
            data-attention-item={item.id}
            data-reorderable={reorderable || undefined}
            data-reordering={drag?.id === item.id || undefined}
            data-insert={
              drag?.slot?.anchor === item.id ? drag.slot.side : undefined
            }
          >
            <button
              className="attention-row"
              type="button"
              aria-labelledby={`${id}-title`}
              aria-describedby={
                stamp === "·" ? `${id}-agent` : `${id}-time ${id}-agent`
              }
              aria-pressed={selectedId === item.id}
              aria-keyshortcuts={
                reorderable ? "Alt+ArrowUp Alt+ArrowDown" : undefined
              }
              onClick={() => select(item.id)}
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
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown")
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
              <span
                id={`${id}-time`}
                className="attention-time"
                aria-hidden={stamp === "·"}
              >
                {stamp}
              </span>
              <span className="attention-copy">
                <span id={`${id}-title`} className="attention-title">
                  {project && (
                    <span
                      className="attention-project-badge"
                      data-project={projectColor(project)}
                      title={project.name}
                      aria-hidden="true"
                    >
                      <span>{projectCode(project)}</span>
                      {project.logo && <img src={project.logo} alt="" />}
                    </span>
                  )}
                  {item.title}
                </span>
                <span id={`${id}-agent`} className="attention-agent">
                  {item.agent_name ??
                    (item.created_by === "human" ? "you" : "Agent")}
                  {detail && ` · ${detail}`}
                  <DependencyDetail note={notes.get(item.id)} />
                </span>
              </span>
            </button>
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
            {children.length > 0 && (
              <>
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
                {expanded && (
                  <Rows id={`${id}-children`} rows={children} {...props} />
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function AttentionStream({
  groups,
  items,
  projects,
  notes,
  timezone,
  now,
  selectedId,
  select,
  radarSelection,
  reorder,
}: Pick<
  RowProps,
  "items" | "projects" | "notes" | "now" | "selectedId" | "select"
> & {
  groups: AttentionGroups;
  timezone: string;
  radarSelection: string | null;
  reorder?: (mutation: StreamMove) => boolean;
}) {
  const id = useId();
  const formats = useMemo(() => streamTimeFormats(timezone), [timezone]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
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
    Boolean(reorder),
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
          const rect = row.firstElementChild!.getBoundingClientRect();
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

  useEffect(() => {
    // Preserve the field in view on phones. The selected row is still marked.
    if (radarSelection && window.matchMedia?.("(min-width: 761px)").matches)
      root.current
        ?.querySelector('[aria-pressed="true"]')
        ?.scrollIntoView?.({ block: "nearest" });
  }, [collapsed, radarSelection, root]);

  function toggle(itemId: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  }

  return (
    <aside ref={root} className="attention-stream" aria-label="Day stream">
      {(Object.keys(labels) as AttentionGroup[]).map(
        (group) =>
          groups[group].length > 0 && (
            <section
              key={group}
              data-group={group}
              aria-labelledby={`${id}-${group}`}
            >
              <h2 id={`${id}-${group}`}>{labels[group]}</h2>
              <Rows
                rows={groups[group]}
                group={group}
                items={items}
                projects={projects}
                notes={notes}
                formats={formats}
                collapsed={collapsed}
                toggle={toggle}
                now={now}
                selectedId={selectedId}
                select={select}
                ordering={
                  reorder && (group === "today" || group === "week")
                    ? ordering
                    : undefined
                }
                move={move}
              />
            </section>
          ),
      )}
    </aside>
  );
}
