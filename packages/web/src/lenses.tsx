import type { ComponentType } from "react";
import type { TagShapes } from "@heedwork/core";
import type { StreamRow } from "@heedwork/core";
import type { CanvasItem, RadarBand } from "@heedwork/core";
import type { Dependency, Project } from "@heedwork/core";
import { itemStatus } from "./workspace-view";
import { DependenciesLens } from "./DependenciesLens";
import { BoardLens } from "./BoardLens";
import type { StreamMove } from "./stream-move";
import { RadarLens } from "./RadarLens";
import { TreemapLens } from "./TreemapLens";
import type { SaveMutation } from "./workspace-controls";
import type { RadarPlacement } from "./radar-geometry";
import type { Toasts } from "./toasts";
import type { DependencyPick } from "./DependencyPicker";

export interface RadarZoomRequest {
  band: RadarBand | null;
  projectId?: string;
}

export interface LensProps {
  /** Re-measure before paint when leaving the phone List tab. */
  radarHidden?: boolean;
  tree: readonly StreamRow<CanvasItem>[];
  projects: readonly Project[];
  /** A phone Area filter narrows the graph, never picker choices or colours. */
  projectDirectory?: readonly Project[];
  items: ReadonlyMap<string, CanvasItem>;
  dependencies: readonly Dependency[];
  filtered: ReadonlyMap<string, CanvasItem>;
  changeDependency: (edge: Dependency, action: "add" | "remove") => void;
  savingDependency: boolean;
  dependencyPick?: DependencyPick;
  endDependencyPick?: () => void;
  selectedId: string | null;
  selectedProjectId?: string;
  save: SaveMutation;
  /** A band to focus, or with a project the cell to fit in the view. */
  radarZoom?: RadarZoomRequest;
  /** Consumes a request, so a later mount does not apply it again. Stable. */
  radarZoomApplied?: (request: RadarZoomRequest) => void;
  now: number;
  timezone: string;
  live: boolean;
  showGhosts: boolean;
  /**
   * Visible projects with no item drawn in the radar overview: they get no
   * slice and no rim label, and the header's "N hidden" lists them.
   */
  emptyProjectIds?: ReadonlySet<string>;
  goalId: string | null;
  /** Outside a goal, the item whose chain the Dependencies lens shows. */
  chainId?: string | null;
  focusGoal: (id: string | null) => void;
  openDependencies?: () => void;
  /** The item view the dependency graph closes to; the radar without one. */
  dependenciesParent?: string;
  closeDependencies?: () => void;
  select: (id: string | null) => void;
  editTitle?: (id: string) => void;
  move: (mutation: StreamMove) => boolean;
  reschedule: (
    id: string,
    /** Undefined preserves the schedule on a project-only move. */
    date: string | null | undefined,
    ring?: {
      band: RadarBand;
      /** A card deferral may move an overdue time with the schedule. */
      shiftedTime?: string;
      position?: RadarPlacement["position"];
      project?: string;
    },
  ) => void;
  moveProject: (id: string, projectId: string) => void;
  setPriority: (id: string, priority: number) => void;
  setPosition: (id: string, position: Record<string, number>) => void;
  moveRadar: (id: string, drop: RadarPlacement, layoutKey?: string) => void;
  /** Bubble shapes by item tag. */
  tagShapes?: TagShapes;
  /** Moves an item under another item, or to the top level with null. */
  reparent?: (id: string, parentId: string | null) => void;
  /** Marks an item done or cancelled (radar finish targets). */
  finish?: (id: string, status: "done" | "cancelled") => void;
  /** Reverts the user's own recent finish without counting it as a reopen. */
  undoFinish?: (id: string) => void;
  /** Reports whether the radar finish targets are shown for a drag. */
  finishTargetsShown?: (shown: boolean) => void;
  /**
   * Starts a new item by putting a prefix such as "Acme backlog: " in the
   * text line; parentId makes it a child. Returns whether the line took it.
   */
  startItem?: (prefix: string, parentId?: string) => boolean;
  /**
   * Whether the text line still starts with the last startItem prefix, with
   * or without a title typed after it.
   */
  startingItem?: boolean;
  /** Shows confirmations in the shared toast region above the text line. */
  toasts: Toasts;
  /** Items the radar draws at half strength, such as those a review skips. */
  dimmedIds?: ReadonlySet<string>;
  /** An item the radar rings as if selected, such as the one under review. */
  highlightedId?: string | null;
  /** Named by the visible command reply, not a selection. */
  replyIds?: ReadonlySet<string>;
  /** Top of Up next, in the same order as the day stream. */
  upNextIds?: ReadonlySet<string>;
  /**
   * A quiet line the radar shows inside Today while a new workspace has no
   * items and no agent (see "First run" in the architecture spec).
   */
  emptyHint?: string;
  /**
   * No snapshot has arrived yet: the radar's rings pulse softly, and the
   * first snapshot after it plays the radar's cold start.
   */
  loading?: boolean;
  /**
   * While loading, what the radar says in its centre if the load is slow
   * (it shows after about 2.5 s), such as "Connecting to workspace…".
   */
  loadingStatus?: string;
}

export interface Lens {
  id: string;
  label: string;
  component: ComponentType<LensProps>;
}

function ListRows({
  tree,
  ...rowProps
}: Pick<
  LensProps,
  "tree" | "items" | "dependencies" | "selectedId" | "now" | "select"
>) {
  const { items, dependencies, selectedId, now, select } = rowProps;
  return (
    <ul className="item-list">
      {tree.map(({ item, children }) => {
        const status = itemStatus(item, now, items, dependencies);
        return (
          <li key={item.id}>
            <button
              type="button"
              className="item-row"
              aria-pressed={selectedId === item.id}
              onClick={() => select(item.id)}
            >
              <span className="item-title">{item.title}</span>
              <span className="item-status" data-status={status}>
                {status}
              </span>
            </button>
            {children.length > 0 && <ListRows tree={children} {...rowProps} />}
          </li>
        );
      })}
    </ul>
  );
}

function ListLens({
  tree,
  projects,
  items,
  dependencies,
  selectedId,
  now,
  select,
}: LensProps) {
  if (!tree.length) return <p className="empty">No items in this view.</p>;
  return projects.map(({ id, name }) => {
    const rows = tree.filter(({ item }) => item.project_id === id);
    if (!rows.length) return null;
    return (
      <section className="project-group" key={id}>
        <h3>{name}</h3>
        <ListRows
          tree={rows}
          items={items}
          dependencies={dependencies}
          selectedId={selectedId}
          now={now}
          select={select}
        />
      </section>
    );
  });
}

export const lensRegistry: readonly [Lens, ...Lens[]] = [
  { id: "radar", label: "Radar", component: RadarLens },
  { id: "board", label: "Board", component: BoardLens },
  { id: "treemap", label: "Treemap", component: TreemapLens },
  { id: "list", label: "List", component: ListLens },
  { id: "dependencies", label: "Dependencies", component: DependenciesLens },
];

export function resolveLens(
  registry: readonly [Lens, ...Lens[]],
  id: string | null,
) {
  return registry.find((lens) => lens.id === id) ?? registry[0];
}
