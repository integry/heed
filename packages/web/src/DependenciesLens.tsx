import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { band, bandName, isLive } from "@heedwork/core";
import type { Dependency } from "@heedwork/core";
import {
  blockerCounts,
  CARD_HEIGHT,
  CARD_WIDTH,
  TWO_COLUMN_WIDTH,
  dependencyPath,
  layoutDependencies,
  scopeChain,
  scopeDependencies,
  visibleDependencies,
  verticalPath,
} from "./dependency-graph";
import type { LensProps } from "./lenses";
import { itemStatus } from "./workspace-view";
import { badgeProject, ProjectBadge } from "./ProjectBadge";
import { usePhone } from "./phone-layout";
import "./dependencies.css";

type Point = { x: number; y: number };

export function DependenciesLens(props: LensProps) {
  const { closeDependencies, dependenciesParent } = props;
  const back = `Back to ${dependenciesParent ?? "radar"}`;
  return (
    <>
      {closeDependencies && (
        <div className="dependency-nav">
          <button
            className="subtle view-back"
            type="button"
            title={dependenciesParent}
            onClick={closeDependencies}
          >
            <span aria-hidden="true">← </span>
            <span className="view-back-label">{back}</span>
          </button>
        </div>
      )}
      <DependencyGraph key={props.goalId} {...props} />
    </>
  );
}

function DependencyGraph({
  goalId,
  projects,
  timezone,
  chainId = null,
  items,
  filtered,
  dependencies,
  selectedId,
  select,
  focusGoal,
  now,
  live,
  showGhosts,
  changeDependency,
  savingDependency,
}: LensProps) {
  const arrow = useId();
  const goalHint = useId();
  const phone = usePhone();
  const projectMap = useMemo(
    () => new Map(projects.map((p) => [p.id, p])),
    [projects],
  );
  const [size, setSize] = useState({ width: 0, height: 0 });
  const viewport = useCallback((element: HTMLDivElement | null) => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setSize({ width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = phone || (size.width > 0 && size.width < TWO_COLUMN_WIDTH);
  const chart = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    id: string;
    pointer: number;
    start: Point;
    moved: boolean;
  }>(null);
  const suppressClick = useRef(false);
  const [preview, setPreview] = useState<Point>();
  const [source, setSource] = useState<string>();
  const [chosenEdge, setChosenEdge] = useState<Dependency>();
  const cancelConnection = useCallback(() => {
    if (gesture.current) suppressClick.current = true;
    gesture.current = null;
    setPreview(undefined);
    setSource(undefined);
  }, []);

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.isComposing) return;
    if (gesture.current) event.stopImmediatePropagation();
    else if (
      (!source && !chosenEdge) ||
      (event.target instanceof Element &&
        event.target.closest("input, textarea, select, dialog"))
    )
      return;
    event.preventDefault();
    cancelConnection();
    setChosenEdge(undefined);
  });
  useEffect(() => {
    // Capture phase, so a drag's Escape reaches no other Escape handling.
    const listener = (event: KeyboardEvent) => onEscape(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, []);
  const visible = useMemo(
    () => visibleDependencies(filtered, showGhosts),
    [filtered, showGhosts],
  );
  const goal = goalId
    ? filtered.get(goalId)
    : chainId
      ? filtered.get(chainId)
      : undefined;
  const graph = useMemo(() => {
    if (!goalId && !chainId) return;
    const scope = goalId
      ? scopeDependencies(goalId, items, visible, dependencies)
      : scopeChain(chainId!, visible, dependencies);
    const counts = blockerCounts(scope.nodes, scope.edges);
    return {
      ...scope,
      ...layoutDependencies(scope.nodes, scope.edges, narrow),
      counts,
      maxCount: Math.max(0, ...counts.values()),
    };
  }, [goalId, chainId, items, visible, dependencies, narrow]);

  if (!goal || !graph) {
    const goals = [...filtered.values()]
      .filter(({ parent_id }) => parent_id === null)
      .sort((a, b) => a.title.localeCompare(b.title));
    if (!goals.length) return <p className="empty">No goals in this view.</p>;
    return (
      <div className="dependency-picker">
        <p>Pick a goal to see its dependencies.</p>
        <ul className="item-list">
          {goals.map(({ id, title }) => (
            <li key={id}>
              <button
                className="item-row"
                type="button"
                onClick={() => {
                  focusGoal(id);
                  // The desktop card sits beside the graph; a phone sheet covers it.
                  select(phone ? null : id);
                }}
              >
                {title}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const { nodes, descendants, edges } = graph;
  const scale = narrow
    ? Math.min(1, (size.width || graph.width) / graph.width)
    : Math.max(
        1,
        Math.min(1.3, size.width / graph.width, size.height / graph.height),
      );
  const port = (point: Point) =>
    narrow
      ? { x: point.x + CARD_WIDTH / 2, y: point.y + CARD_HEIGHT / 2 }
      : { x: point.x + CARD_WIDTH, y: point.y };
  const activeSource =
    live && source && graph.nodes.has(source) ? source : null;
  const origin = activeSource ? graph.positions.get(activeSource) : undefined;
  const selectedEdge = graph.edges.find(
    (edge) =>
      edge.item_id === chosenEdge?.item_id &&
      edge.blocked_by_id === chosenEdge.blocked_by_id,
  );
  const canEdit = live && !savingDependency;
  const title = (id: string) => items.get(id)!.title;
  const edgeLabel = ({ item_id, blocked_by_id }: Dependency) =>
    `${title(blocked_by_id)} blocks ${title(item_id)}`;

  function canConnect(blocker: string, blocked: string) {
    return (
      nodes.has(blocker) &&
      nodes.has(blocked) &&
      blocker !== blocked &&
      (descendants.has(blocker) || descendants.has(blocked)) &&
      !edges.some(
        (edge) => edge.item_id === blocked && edge.blocked_by_id === blocker,
      )
    );
  }

  function activateNode(id: string) {
    setChosenEdge(undefined);
    if (activeSource && canConnect(activeSource, id))
      changeDependency({ item_id: id, blocked_by_id: activeSource }, "add");
    else select(id);
    setSource(undefined);
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (!canEdit || event.button !== 0 || gesture.current) return;
    suppressClick.current = false;
    gesture.current = {
      id,
      pointer: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function dragPoint(event: PointerEvent) {
    const drag = gesture.current;
    if (
      !drag ||
      drag.pointer !== event.pointerId ||
      (!drag.moved &&
        Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) <
          5)
    )
      return;
    drag.moved = true;
    return drag;
  }

  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragPoint(event);
    if (!drag || !chart.current) return;
    const bounds = chart.current.getBoundingClientRect();
    setSource(drag.id);
    setChosenEdge(undefined);
    setPreview({
      x: (event.clientX - bounds.left) / scale,
      y: (event.clientY - bounds.top) / scale,
    });
  }

  function endDrag(event: PointerEvent<HTMLButtonElement>) {
    if (gesture.current?.pointer !== event.pointerId) return;
    const drag = dragPoint(event);
    gesture.current = null;
    setPreview(undefined);
    if (!drag) return;
    suppressClick.current = true;
    const target = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-dependency-node]");
    const blocked = target?.dataset.dependencyNode;
    if (
      blocked &&
      chart.current?.contains(target) &&
      canConnect(drag.id, blocked)
    )
      changeDependency({ item_id: blocked, blocked_by_id: drag.id }, "add");
    setSource(undefined);
  }

  function cancelDrag(event: PointerEvent) {
    if (gesture.current?.pointer !== event.pointerId) return;
    cancelConnection();
  }

  return (
    <div className="dependency-lens">
      <div className="dependency-toolbar">
        <h2>{chainId ? `Chain for ${goal.title}` : goal.title}</h2>
        <button
          type="button"
          className="subtle"
          aria-describedby={goalHint}
          onClick={() => {
            // Clearing the selection too, so the goal list shows, not a chain.
            select(null);
            if (!chainId) focusGoal(null);
          }}
        >
          {chainId ? "Show goals" : "Change goal"}
        </button>
      </div>
      <p className="dependency-help" id={goalHint}>
        Goals are top-level items. Choose one to see how its children depend on
        each other.
      </p>
      {graph.nodes.size ? (
        <>
          <p className="dependency-help" aria-live="polite">
            {!live
              ? "Select an item to see its details."
              : activeSource && !preview
                ? `Choose an item blocked by ${title(activeSource)}.`
                : "Drag the round arrow to the item it blocks, or select the arrow and then the item."}
          </p>
          <div
            ref={viewport}
            className="dependency-viewport"
            data-narrow={narrow}
            role="region"
            aria-label={
              chainId
                ? `Dependency chain for ${goal.title}`
                : `Dependency graph for ${goal.title}`
            }
            tabIndex={0}
          >
            <div
              className="dependency-chart"
              ref={chart}
              style={{ width: graph.width, height: graph.height, zoom: scale }}
            >
              <svg
                className="dependency-edges"
                width={graph.width}
                height={graph.height}
              >
                <defs>
                  <marker
                    id={arrow}
                    markerWidth="8"
                    markerHeight="8"
                    viewBox="0 0 8 8"
                    refX="8"
                    refY="4"
                    orient="auto"
                  >
                    <path d="M 0 0 L 8 4 L 0 8 Z" fill="context-stroke" />
                  </marker>
                </defs>
                {graph.routes.map(({ edge, waypoints }, index) => {
                  const start = waypoints[0];
                  const end = waypoints[waypoints.length - 1];
                  const d = narrow
                    ? verticalPath(start, end, index)
                    : dependencyPath([
                        { x: start.x + CARD_WIDTH, y: start.y },
                        ...waypoints.slice(1, -1).flatMap(({ x, y }) => [
                          { x, y },
                          { x: x + CARD_WIDTH, y },
                        ]),
                        end,
                      ]);
                  const choose = () => {
                    setSource(undefined);
                    setChosenEdge(edge);
                  };
                  return (
                    <g
                      key={JSON.stringify([edge.item_id, edge.blocked_by_id])}
                      role="button"
                      tabIndex={0}
                      aria-label={edgeLabel(edge)}
                      aria-pressed={edge === selectedEdge}
                      className="dependency-edge"
                      data-done={
                        items.get(edge.blocked_by_id)?.status === "done"
                      }
                      onClick={choose}
                      onKeyDown={(event) => {
                        if (event.key !== "Enter" && event.key !== " ") return;
                        event.preventDefault();
                        choose();
                      }}
                    >
                      <path className="dependency-edge-hit" d={d} />
                      <path
                        className="dependency-edge-line"
                        d={d}
                        markerEnd={`url(#${arrow})`}
                      />
                    </g>
                  );
                })}
                {preview && origin && (
                  <path
                    className="dependency-preview"
                    d={dependencyPath([port(origin), preview])}
                    markerEnd={`url(#${arrow})`}
                    aria-hidden="true"
                  />
                )}
              </svg>
              {[...graph.positions].map(([id, point]) => {
                const item = graph.nodes.get(id)!;
                const project = badgeProject(item.project_id, projectMap);
                const placed = band(item, items, now, timezone);
                const horizon =
                  item.status === "done"
                    ? "Done"
                    : item.status === "cancelled"
                      ? "Won’t do"
                      : placed && placed !== "done-today"
                        ? bandName(placed)
                        : "Unscheduled";
                const other = graph.otherNeeds.get(id);
                const alsoWaits =
                  other && "Also waits on: " + other.map(title).join(", ");
                function inspectPrerequisite(blocker: string) {
                  cancelConnection();
                  setChosenEdge(undefined);
                  select(blocker);
                }
                const count = graph.counts.get(id) ?? 0;
                const keyBlocker = count > 0 && count === graph.maxCount;
                const external =
                  !chainId && id !== goalId && !graph.descendants.has(id);
                const status = itemStatus(item, now, items, dependencies);
                return (
                  <div
                    key={id}
                    className="dependency-node"
                    data-dependency-node={id}
                    data-external={external}
                    data-blocker={keyBlocker}
                    data-project={project?.color}
                    data-origin={id === chainId}
                    data-done={item.status === "done"}
                    data-target={Boolean(
                      activeSource && canConnect(activeSource, id),
                    )}
                    data-connecting={activeSource === id}
                    style={{
                      left: point.x,
                      top: point.y - CARD_HEIGHT / 2,
                      width: CARD_WIDTH,
                      height: CARD_HEIGHT,
                    }}
                  >
                    <button
                      className="dependency-card"
                      type="button"
                      aria-pressed={selectedId === id}
                      aria-description={[
                        project?.name,
                        horizon,
                        id === chainId && "Origin",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      onClick={() => activateNode(id)}
                    >
                      <span className="dependency-title" title={item.title}>
                        {item.title}
                      </span>
                      <span className="dependency-context" aria-hidden="true">
                        {project && (
                          <ProjectBadge
                            project={project}
                            title={project.name}
                          />
                        )}
                        {horizon}
                        {id === chainId && <strong>Origin</strong>}
                      </span>
                      <span className="dependency-meta">
                        <span className="item-status" data-status={status}>
                          {status}
                        </span>
                        {item.agent_name && (
                          <span
                            className="dependency-agent"
                            title={item.agent_name}
                          >
                            {status !== "Live" && isLive(item, now) && (
                              <span
                                className="dependency-live"
                                aria-label="Live"
                              />
                            )}
                            {item.agent_name}
                          </span>
                        )}
                      </span>
                      {(external || keyBlocker) && (
                        <span className="dependency-labels">
                          {external && <span>External</span>}
                          {keyBlocker && (
                            <strong>
                              Blocks {count} {count === 1 ? "item" : "items"}
                            </strong>
                          )}
                        </span>
                      )}
                    </button>
                    {other &&
                      (other.length === 1 ? (
                        <button
                          type="button"
                          className="dependency-more"
                          title={alsoWaits}
                          aria-description={alsoWaits}
                          onClick={() => inspectPrerequisite(other[0])}
                        >
                          +1 more prerequisite
                        </button>
                      ) : (
                        <select
                          className="dependency-more"
                          title={alsoWaits}
                          aria-label={`More prerequisites for ${item.title}`}
                          value=""
                          onChange={(event) =>
                            inspectPrerequisite(event.target.value)
                          }
                        >
                          <option disabled value="">
                            +{other.length} more prerequisites
                          </option>
                          {other.map((blocker) => (
                            <option key={blocker} value={blocker}>
                              {title(blocker)}
                            </option>
                          ))}
                        </select>
                      ))}
                    <button
                      type="button"
                      className="dependency-handle"
                      aria-label={`Connect ${item.title} as a blocker`}
                      aria-pressed={activeSource === id}
                      disabled={!canEdit}
                      onPointerDown={(event) => startDrag(event, id)}
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={cancelDrag}
                      onLostPointerCapture={cancelDrag}
                      onClick={(event) => {
                        // Pointer capture also delivers a click after a drag.
                        if (event.detail !== 0 && suppressClick.current) return;
                        setChosenEdge(undefined);
                        setSource(activeSource === id ? undefined : id);
                      }}
                    >
                      <span aria-hidden="true">{narrow ? "↓" : "→"}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          {selectedEdge && (
            <div className="dependency-actions">
              <span>{edgeLabel(selectedEdge)}</span>
              <button
                type="button"
                className="subtle"
                disabled={!canEdit}
                onClick={() => changeDependency(selectedEdge, "remove")}
              >
                Remove dependency
              </button>
            </div>
          )}
        </>
      ) : (
        <p className="empty">No items in this goal’s current view.</p>
      )}
    </div>
  );
}
