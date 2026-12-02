import { zoomIdentity, type ZoomTransform } from "d3-zoom";
import { nestProblem, nestTarget } from "./radar-nesting";
import { shapeContains, shapeReach } from "./radar-shapes";
import {
  INBOX_PROJECT_ID,
  MAX_PROJECT_LOGO_LENGTH,
  PROJECT_COLORS,
  itemShape,
  projectIdentity,
  readTags,
} from "@heedwork/core";
import {
  useCallback,
  useId,
  useImperativeHandle,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import {
  bandsFor,
  effectiveSchedule,
  isOrderConflict,
  isWaiting,
  radarBandsFor,
  readiness,
  rollUpRing,
  type StreamRow,
} from "@heedwork/core";
import type { CanvasItem } from "@heedwork/core";
import type { Dependency, Project, RadarBand } from "@heedwork/core";
import type { LensProps } from "./lenses";
import { DependencyPicker, dependencyPickExclusions } from "./DependencyPicker";
import {
  Outline,
  PROJECT_LOGO_MAX_ASPECT,
  RadarBubble,
  RadarBubbleLabel,
  RadarProjectBadge,
  radarProjectBadgeWidth,
  type Bubble,
} from "./RadarBubble";
import { sizedSvg } from "./project-logo";
import { itemRing } from "./workspace-view";
import {
  bubbleRadius,
  bandBounds,
  cellBounds,
  cellPoint,
  cellPosition,
  CENTER,
  GOAL_CHIP_Y,
  GOAL_RADIUS,
  goalPoint,
  goalPosition,
  HEIGHT,
  layoutGoal,
  layoutRadar,
  labelWidth,
  polar,
  priorityForRadius,
  snapStart,
  RADAR_BANDS,
  RADAR_LABELS,
  RADAR_RADIUS,
  radarBandScale,
  radarBoundaries,
  radarVisibility,
  RADAR_DEPTH,
  radarDrop,
  radarViewport,
  readRadarPosition,
  ringLabel,
  ringLabelClearance,
  scheduleForRing,
  targetCell,
  truncateLabel,
  WIDTH,
  type Cell,
  type Point,
  type Position,
} from "./radar-geometry";
import { useCanvasDrag } from "./use-canvas-drag";
import {
  RADAR_MAX_SCALE,
  useCanvasZoom,
  useRadarZoom,
} from "./use-canvas-zoom";
import {
  radarLabelFont,
  radarNodeTransform,
  radarRimViewport,
  useRadarLabelMeasure,
} from "./radar-labels";
import {
  readRotationSteps,
  recordRotationSample,
  rotationAnimation,
  rotationRelease,
  rotationVelocity,
  saveRotationSteps,
  type RotationSample,
} from "./radar-rotation";
import { ITEM_DOUBLE_TAP_MS, useItemDoubleTap } from "./SelectedItem";
import "./radar.css";

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const translate = ({ x, y }: Point) => `translate(${x},${y})`;

function projectBubble(bubble: Bubble, edges: number[], focus: number): Bubble {
  const { cell, position, scale: baseScale } = bubble.slot!;
  const radial = bandBounds(cell.band, edges);
  const visibility = radarVisibility(RADAR_BANDS.indexOf(cell.band), focus);
  const scale = baseScale * radarBandScale(cell.band, radial, visibility);
  return {
    ...bubble,
    point: cellPoint({ ...cell, radial }, position),
    radius: bubbleRadius(bubble.item.priority) * scale,
    scale,
    visibility,
  };
}

function placeholderMark(radius: number) {
  const arm = radius * 0.4;
  return `M ${-arm} 0 H ${arm} M 0 ${-arm} V ${arm}`;
}

const EMPTY_RADAR_TARGET =
  "text, [data-canvas-drag], [role='button'], .radar-project-badge";
const RADAR_ITEM = "[data-radar-bubble], [data-label-for]";

function rotationTransform({ x, y }: Point) {
  return `translate(${x}px, ${y}px) rotate(var(--radar-rotation)) translate(${-x}px, ${-y}px)`;
}

type RotationDrag = {
  id: number;
  start: Point;
  initial: number;
  angle: number;
  lastAngle: number;
  direction: number;
  moved: boolean;
  samples: RotationSample[];
};

type Gesture = {
  id: string;
  kind: "move" | "resize";
  start: Point;
  origin: Point;
  radius: number;
  /** Whether a touch drives the gesture: no keyboard, so no Escape hint. */
  touch: boolean;
};
type Preview = {
  id: string;
  point: Point;
  priority?: number;
  /** A move with the pointer back inside the bubble's original outline. */
  home?: boolean;
  touch?: boolean;
};
type FinishStatus = "done" | "cancelled";
/**
 * A message under the radar with an optional undo action.
 * A `brief` message clears itself after a moment.
 */
type DropMessage = {
  text: string;
  undo?: () => void;
  brief?: boolean;
  link?: boolean;
};

const FINISH_TARGETS = [
  { status: "done", glyph: "✓", label: "Done" },
  { status: "cancelled", glyph: "⊘", label: "Won't do" },
] as const;
const FINISH_MESSAGE_MS = 8000;
const BRIEF_MESSAGE_MS = 2500;
// The browser recognizes mouse double-clicks using a platform interval that it
// does not expose. Allow up to one second before a single click changes the view.
const RADAR_MOUSE_DOUBLE_CLICK_MS = 1000;
const GOAL_CHIP_HALF_HEIGHT = 18;

const ignore = () => {};
const isOpen = (item: CanvasItem) =>
  item.status !== "done" && item.status !== "cancelled";

/** The value of a drop zone's data attribute under the pointer, if any. */
function dropZoneAt(
  event: PointerEvent,
  attribute: "drop-parent" | "drop-finish",
): string | null {
  // jsdom has no elementsFromPoint.
  const under =
    document.elementsFromPoint?.(event.clientX, event.clientY) ?? [];
  for (const element of under) {
    const zone = element.closest(`[data-${attribute}]`);
    if (zone) return zone.getAttribute(`data-${attribute}`);
  }
  return null;
}

function pathForCell(cell: Cell) {
  const { inner, outer, start, span } = cellBounds(cell);
  // An SVG arc whose start and end coincide is empty.
  const end = start + Math.min(span, 2 * Math.PI - 0.00001);
  const a = polar(start, outer);
  const b = polar(end, outer);
  const c = polar(end, inner);
  const d = polar(start, inner);
  const large = Number(span > Math.PI);
  return `M ${a.x} ${a.y} A ${outer} ${outer} 0 ${large} 1 ${b.x} ${b.y} L ${c.x} ${c.y} A ${inner} ${inner} 0 ${large} 0 ${d.x} ${d.y} Z`;
}

/** The time chip under a point inside an item, above the finish targets. */
function goalDropTarget(point: Point) {
  if (Math.abs(point.y - GOAL_CHIP_Y) > GOAL_CHIP_HALF_HEIGHT + 2)
    return undefined;
  return RADAR_BANDS.find(
    (_, index) => Math.abs(point.x - (175 + index * 150)) <= 67,
  );
}

function RadarField({
  projects,
  selectedProjectId,
  highlight,
  edges,
  focus,
  shownFocus,
  shadeId,
}: {
  projects: readonly Project[];
  selectedProjectId?: string;
  highlight: Cell | null;
  edges: number[];
  focus: number;
  shownFocus: number;
  shadeId: string;
}) {
  const sectors = projects.length || 1;
  return (
    <g aria-hidden="true" className="radar-field">
      {[...RADAR_BANDS].reverse().map((band) => {
        const { outer } = bandBounds(band, edges);
        const index = RADAR_BANDS.indexOf(band);
        return (
          <circle
            key={band}
            cx={CENTER.x}
            cy={CENTER.y}
            r={outer}
            className="radar-band"
            data-band={band}
            data-focused={index === focus}
            opacity={0.55 + 0.45 * radarVisibility(index, shownFocus)}
          />
        );
      })}
      {projects.map((project, sector) => {
        const { start } = cellBounds({ band: "backlog", sector, sectors });
        const edge = polar(start, RADAR_RADIUS);
        return (
          <g key={project.id}>
            {selectedProjectId === project.id && (
              <path
                className="chat-project-sector"
                data-project={projectIdentity(project)?.color}
                d={pathForCell({
                  band: "backlog",
                  sector,
                  sectors,
                  radial: { inner: 0, outer: RADAR_RADIUS },
                })}
              />
            )}
            {sectors > 1 && (
              <line
                x1={CENTER.x}
                y1={CENTER.y}
                x2={edge.x}
                y2={edge.y}
                className="radar-sector-line"
              />
            )}
          </g>
        );
      })}
      <circle
        className="radar-sphere-shade"
        cx={CENTER.x}
        cy={CENTER.y}
        r={RADAR_RADIUS}
        fill={`url(#${shadeId})`}
      />
      {highlight && (
        <path d={pathForCell(highlight)} className="radar-drop-cell" />
      )}
    </g>
  );
}

type ProjectPatch = Partial<
  Pick<Project, "name" | "color" | "logo" | "hidden">
>;
type UpdateProject = (id: string, patch: ProjectPatch) => Promise<void>;
type ProjectPopover = { anchor: Element; projectId?: string };

function RadarPopover({
  anchor,
  close,
  children,
}: {
  anchor: Element;
  close: (restoreFocus?: boolean) => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closePopover = useEffectEvent(close);
  useLayoutEffect(() => {
    const element = panel.current!;
    element.showPopover?.();
    const margin = 8;
    const clamp = (value: number, limit: number, size: number) =>
      Math.max(margin, Math.min(value, limit - size - margin));
    function place() {
      const rect = anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0;
      const top = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      element.style.maxWidth = `${width - 2 * margin}px`;
      element.style.maxHeight = `${height - 2 * margin}px`;
      const { offsetWidth, offsetHeight } = element;
      const below = rect.bottom + margin;
      const above = rect.top - margin - offsetHeight;
      const y =
        below + offsetHeight <= top + height - margin || above < top + margin
          ? below
          : above;
      element.style.left = `${
        left +
        clamp(
          (rect.left + rect.right - offsetWidth) / 2 - left,
          width,
          offsetWidth,
        )
      }px`;
      element.style.top = `${top + clamp(y - top, height, offsetHeight)}px`;
    }
    function dismiss(event: globalThis.PointerEvent) {
      if (
        event.target instanceof Node &&
        !element.contains(event.target) &&
        !anchor.contains(event.target)
      )
        closePopover();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closePopover(true);
    }
    place();
    const first = element.querySelector<HTMLElement>("input, button");
    first?.focus({ preventScroll: true });
    if (first instanceof HTMLInputElement) first.select();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(place);
    observer?.observe(element);
    observer?.observe(anchor);
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
      element.hidePopover?.();
    };
  }, [anchor]);

  return (
    <div
      ref={panel}
      className="radar-popover"
      popover={
        typeof HTMLElement.prototype.showPopover === "function"
          ? "manual"
          : undefined
      }
    >
      {children}
    </div>
  );
}

const PROJECT_LOGO_HEIGHT = 48;

async function resizeProjectLogo(file: File) {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
  const image = new Image();
  image.src =
    file.type === "image/svg+xml"
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sizedSvg(await file.text()))}`
      : await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as string);
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
  await image.decode();
  // An SVG with no size at all still reports none; treat it as square.
  const width = image.naturalWidth || PROJECT_LOGO_HEIGHT;
  const height = image.naturalHeight || PROJECT_LOGO_HEIGHT;
  // Keep the logo's shape (wordmarks are wide), up to 3:1, instead of
  // cropping its centre; badges size themselves from the stored image.
  const scale = Math.min(
    PROJECT_LOGO_HEIGHT / height,
    (PROJECT_LOGO_HEIGHT * PROJECT_LOGO_MAX_ASPECT) / width,
  );
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image resizing is unavailable.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let painted = false;
  for (let index = 3; index < pixels.length && !painted; index += 4)
    painted = pixels[index] > 0;
  if (!painted)
    throw new Error("That image came out empty. Try a PNG or JPEG.");
  const logo = canvas.toDataURL("image/webp", 0.85);
  if (logo.length > MAX_PROJECT_LOGO_LENGTH)
    throw new Error("Logo exceeds 16 KB.");
  return logo;
}

function RadarProjectEditor({
  project,
  update,
  close,
}: {
  project: Project;
  update: UpdateProject;
  close: (restoreFocus?: boolean) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const initialName = useRef(project.name).current;
  return (
    <>
      <input
        className="radar-project-name-input"
        aria-label="Project name"
        defaultValue={initialName}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          event.stopPropagation();
          const name = event.currentTarget.value.trim();
          if (name && name !== initialName) void update(project.id, { name });
          close(true);
        }}
      />
      <div
        className="radar-project-colours"
        role="group"
        aria-label="Project colour"
      >
        {PROJECT_COLORS.map((color) => (
          <button
            key={color}
            className="radar-colour-swatch"
            data-project={color}
            type="button"
            aria-label={color}
            title={color}
            aria-pressed={project.color === color}
            onClick={() => void update(project.id, { color })}
          />
        ))}
        <button
          className="subtle"
          type="button"
          aria-pressed={project.color === null}
          onClick={() => void update(project.id, { color: null })}
        >
          Auto
        </button>
      </div>
      <div className="radar-project-actions">
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={async (event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!file) return;
            setError("");
            setUploading(true);
            try {
              await update(project.id, { logo: await resizeProjectLogo(file) });
            } catch (error) {
              setError(
                error instanceof Error
                  ? error.message
                  : "Could not read the image.",
              );
            } finally {
              setUploading(false);
            }
          }}
        />
        <button
          className="subtle"
          type="button"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          {uploading ? "Uploading…" : "Upload logo"}
        </button>
        {project.logo && (
          <button
            className="subtle"
            type="button"
            disabled={uploading}
            onClick={() => void update(project.id, { logo: null })}
          >
            Remove logo
          </button>
        )}
        <button
          className="subtle"
          type="button"
          onClick={() => {
            void update(project.id, { hidden: 1 });
            close();
          }}
        >
          Hide from radar
        </button>
      </div>
      {error && (
        <p className="radar-project-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function RadarProjectLabels({
  ref,
  initialAngle,
  projects,
  viewport,
  zoom,
  editingId,
  openEditor,
}: {
  ref: Ref<(angle: number) => void>;
  initialAngle: number;
  projects: readonly Project[];
  viewport: ReturnType<typeof radarViewport>;
  zoom: ZoomTransform;
  editingId?: string;
  openEditor?: (anchor: Element, id: string) => void;
}) {
  const labelId = useId();
  const [rotation, setRotation] = useState(initialAngle);
  useImperativeHandle(ref, () => setRotation, []);
  const scale = viewport.scale * zoom.k;
  const [x, y] = zoom.invert([viewport.x, viewport.y]);
  const font = 15 / scale;
  const labelRadius = RADAR_RADIUS + 16 / scale;
  const { x: cx, y: cy } = CENTER;
  const pixelScale = scale * window.devicePixelRatio;
  const at = (angle: number): Point => ({
    x:
      x +
      Math.round((cx + labelRadius * Math.cos(angle) - x) * pixelScale) /
        pixelScale,
    y:
      y +
      Math.round((cy + labelRadius * Math.sin(angle) - y) * pixelScale) /
        pixelScale,
  });
  const sectors = projects.length;

  return (
    <g
      className="radar-project-labels"
      transform={zoom.k > 1 ? String(zoom) : undefined}
    >
      {projects.map((project, sector) => {
        if (sectors === 1 && project.id === INBOX_PROJECT_ID) return null;
        const { start, span } = cellBounds({
          band: "backlog",
          sector,
          sectors,
        });
        const middle =
          (sectors === 1 ? start : start + span / 2) +
          ((rotation % 360) * Math.PI) / 180;
        const halfArc = Math.min(span * 0.45, Math.PI / 3);
        // Reverse the path below the centre so the letters stay upright.
        const reverse = Math.sin(middle) > 0;
        const from = at(middle + (reverse ? halfArc : -halfArc));
        const to = at(middle + (reverse ? -halfArc : halfArc));
        const id = `${labelId}-${sector}`;
        const canEdit = openEditor && project.id !== INBOX_PROJECT_ID;
        const identity = projectIdentity(project);
        const badge = identity && { ...identity, logo: project.logo };
        const arcLength = 2 * halfArc * labelRadius;
        const badgeWidth = badge ? radarProjectBadgeWidth(badge, scale) : 0;
        const badgeGap = badge ? 5 / scale : 0;
        const label = truncateLabel(
          project.name,
          arcLength - badgeWidth - badgeGap - 4 / scale,
          font,
        );
        const labelStart =
          (arcLength + badgeWidth + badgeGap - labelWidth(label, font)) / 2;
        // Centre the badge on the arc just before the name.
        const direction = reverse ? -1 : 1;
        const badgeAngle =
          middle +
          (direction * (labelStart - badgeGap - (arcLength + badgeWidth) / 2)) /
            labelRadius;
        const badgePoint = at(badgeAngle);
        const badgeRotation = (badgeAngle * 180) / Math.PI + direction * 90;
        return (
          <g key={project.id}>
            <path
              id={id}
              d={`M ${from.x} ${from.y} A ${labelRadius} ${labelRadius} 0 0 ${Number(!reverse)} ${to.x} ${to.y}`}
              fill="none"
            />
            {badge && (
              <g
                transform={`${translate(badgePoint)} rotate(${badgeRotation})`}
              >
                <RadarProjectBadge
                  project={badge}
                  y={-font / 3}
                  scale={scale}
                  alignLogoEnd
                />
              </g>
            )}
            <text
              textAnchor="start"
              fontSize={font}
              className="radar-project-label"
              role={canEdit ? "button" : undefined}
              tabIndex={canEdit ? 0 : undefined}
              aria-label={canEdit ? `Edit ${project.name}` : undefined}
              aria-expanded={canEdit ? editingId === project.id : undefined}
              data-canvas-drag={canEdit || undefined}
              data-canvas-no-double-zoom
              onClick={
                canEdit
                  ? (event) => {
                      event.stopPropagation();
                      openEditor(event.currentTarget, project.id);
                    }
                  : undefined
              }
              onKeyDown={
                canEdit
                  ? (event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        openEditor(event.currentTarget, project.id);
                      }
                    }
                  : undefined
              }
            >
              <textPath href={`#${id}`} startOffset={labelStart}>
                {label}
              </textPath>
              <title>{project.name}</title>
            </text>
          </g>
        );
      })}
    </g>
  );
}

/**
 * A curved arrow from a prerequisite to the item waiting on it, ending on
 * both outlines (plus a gap) as they are drawn. Bubbles close together bend
 * the curve further out, so its control point clears both outlines.
 */
export function dependencyArrow(
  source: { point: Point; reach: (angle: number) => number },
  target: { point: Point; reach: (angle: number) => number },
  gap: number,
) {
  const dx = target.point.x - source.point.x;
  const dy = target.point.y - source.point.y;
  const length = Math.hypot(dx, dy);
  if (!length) return undefined;
  const half = length / 2;
  // Bend to the left of travel, so arrows both ways between two items part.
  let bend = Math.min(length * 0.2, 90);
  for (let attempt = 0; attempt < 8; attempt++) {
    const control = {
      x: (source.point.x + target.point.x) / 2 + (dy / length) * bend,
      y: (source.point.y + target.point.y) / 2 - (dx / length) * bend,
    };
    // How far an end sits from its centre, and whether the control clears it.
    const toward = ({ point, reach }: typeof source, extra: number) => {
      const angle = Math.atan2(control.y - point.y, control.x - point.x);
      const offset = reach(angle) + extra;
      const at =
        offset < Math.hypot(control.x - point.x, control.y - point.y)
          ? {
              x: point.x + Math.cos(angle) * offset,
              y: point.y + Math.sin(angle) * offset,
            }
          : undefined;
      return { offset, point: at };
    };
    const start = toward(source, gap);
    const end = toward(target, gap * 2);
    if (start.point && end.point)
      return `M ${start.point.x} ${start.point.y} Q ${control.x} ${control.y} ${end.point.x} ${end.point.y}`;
    // Move the control out until it lies beyond the larger clearance; the
    // reach changes with the angle, so check again.
    const clearance = Math.max(start.offset, end.offset) + gap + 1;
    bend = Math.max(
      bend + 1,
      Math.sqrt(Math.max(0, clearance * clearance - half * half)),
    );
  }
  return undefined;
}

export function isRadarRowVisible(item: CanvasItem, showGhosts: boolean) {
  return showGhosts || item.status !== "done";
}

export function radarTree(
  tree: readonly StreamRow<CanvasItem>[],
  showGhosts: boolean,
) {
  const rows = new Map<string, StreamRow<CanvasItem>>();
  const parents = new Map<string, string | null>();
  function visit(
    children: readonly StreamRow<CanvasItem>[],
    parent: string | null,
  ): StreamRow<CanvasItem>[] {
    return children.flatMap(({ item, children }) => {
      if (!isRadarRowVisible(item, showGhosts)) return visit(children, parent);
      parents.set(item.id, parent);
      const row = { item, children: visit(children, item.id) };
      rows.set(item.id, row);
      return [row];
    });
  }
  return { roots: visit(tree, null), rows, parents };
}

/** The rows from the top level to the view of item `id`; empty without one. */
export function radarPath(
  { rows, parents }: Pick<ReturnType<typeof radarTree>, "rows" | "parents">,
  id: string | null,
) {
  const path: StreamRow<CanvasItem>[] = [];
  let current = id === null ? undefined : rows.get(id);
  if (!current?.children.length) return path;
  while (current) {
    path.unshift(current);
    const parent = parents.get(current.item.id);
    current = parent ? rows.get(parent) : undefined;
  }
  return path;
}

type RadarLensProps = Omit<LensProps, "select"> & {
  // The host can report whether a selection still owns deferred navigation.
  select: (id: string | null) => void | (() => boolean);
};

export function RadarLens({
  tree,
  projects: allProjects,
  items,
  dependencies,
  dependencyPick,
  endDependencyPick,
  save,
  selectedId,
  selectedProjectId,
  goalId,
  now,
  timezone,
  live,
  showGhosts,
  select,
  editTitle,
  radarZoom,
  focusGoal,
  openDependencies,
  moveRadar,
  reschedule,
  setPriority,
  reparent,
  finish,
  undoFinish,
  finishTargetsShown,
  tagShapes,
  startItem,
  startingItem,
}: RadarLensProps) {
  // Keep the project tint even when the bubble has no badge.
  const identities = useMemo(
    () =>
      new Map(
        allProjects
          .filter(({ id }) => id !== INBOX_PROJECT_ID)
          .map((project) => [
            project.id,
            { ...projectIdentity(project)!, logo: project.logo },
          ]),
      ),
    [allProjects],
  );
  const [projectPopover, setProjectPopover] = useState<ProjectPopover | null>(
    null,
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  // The finish target under the pointer while moving a bubble.
  const [finishTarget, setFinishTarget] = useState<FinishStatus | null>(null);
  // A breadcrumb under the pointer while dragging inside an item: an item ID,
  // or "" for the top level.
  const [crumbTarget, setCrumbTarget] = useState<string | null>(null);
  const [dropMessage, setDropMessage] = useState<DropMessage | null>(null);
  const clearPreview = useCallback(() => {
    setPreview(null);
    setFocusPaused(false);
    setFinishTarget(null);
    setCrumbTarget(null);
  }, []);
  const cancelled = useCallback(
    () => setDropMessage({ text: "Move cancelled.", brief: true }),
    [],
  );
  const drag = useCanvasDrag<Gesture>(clearPreview, cancelled);
  const { cancel: cancelGesture, start: startDrag } = drag;
  const pickSource = dependencyPick && items.get(dependencyPick.sourceId);
  const picking = Boolean(pickSource);
  useLayoutEffect(() => {
    if (picking) cancelGesture();
  }, [picking, cancelGesture]);
  const excluded = useMemo(
    () =>
      dependencyPick && dependencyPickExclusions(dependencyPick, dependencies),
    [dependencyPick, dependencies],
  );

  function saveDependency(edge: Dependency, action: "add" | "remove") {
    void save(
      { type: "SET_DEPENDENCY", input: { ...edge, action } },
      { callerReportsError: true },
    ).catch((error: Error) =>
      setDropMessage({ text: error.message, link: true }),
    );
  }

  function pickDependency(item: CanvasItem) {
    if (!dependencyPick || !isOpen(item) || excluded?.has(item.id)) return;
    const { sourceId, direction } = dependencyPick;
    const edge =
      direction === "needs"
        ? { item_id: sourceId, blocked_by_id: item.id }
        : { item_id: item.id, blocked_by_id: sourceId };
    saveDependency(edge, "add");
    setDropMessage({
      text: "Linked ·",
      link: true,
      undo: () => saveDependency(edge, "remove"),
    });
  }
  const [tooltip, setTooltip] = useState<{ id: string; text: string } | null>(
    null,
  );
  const showTooltip = useCallback((id: string, text: string | null) => {
    setTooltip((current) =>
      text ? { id, text } : current?.id === id ? null : current,
    );
  }, []);
  const [zoom, setZoom] = useState(zoomIdentity);
  const [focus, setFocus] = useState(0);
  const [layoutFocus, setLayoutFocus] = useState(0);
  const [focusPaused, setFocusPaused] = useState(false);
  const shownFocus = useRef(0);
  const shadeId = useId();
  const chart = useRef<HTMLDivElement>(null);
  const scene = useRef<SVGGElement>(null);
  const ringLabels = useRef<SVGGElement>(null);
  const bandControls = useRef<HTMLDivElement>(null);
  const rotateProjectLabels = useRef<(angle: number) => void>(null);
  const rotateArrows = useRef<() => void>(null);
  const rotation = useRef(0);
  const rotating = useRef<RotationDrag | null>(null);
  const rotationFrame = useRef<number | null>(null);
  const rotationSteps = useRef<number | null>(null);
  const rotationTarget = useRef<number | null>(null);
  const suppressRotationClick = useRef(false);
  const goalTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const doubleTap = useItemDoubleTap();
  useLayoutEffect(() => {
    return () => {
      if (rotationFrame.current !== null)
        cancelAnimationFrame(rotationFrame.current);
      clearTimeout(goalTimer.current);
    };
  }, []);
  const [{ width, height }, setSize] = useState({
    width: WIDTH,
    height: HEIGHT,
  });
  useLayoutEffect(() => {
    if (!chart.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });
    observer.observe(chart.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!dropMessage?.undo && !dropMessage?.brief) return;
    const timer = setTimeout(
      () => setDropMessage(null),
      dropMessage.undo ? FINISH_MESSAGE_MS : BRIEF_MESSAGE_MS,
    );
    return () => clearTimeout(timer);
  }, [dropMessage]);
  // The zoom transform at the start of a gesture, for the drag layer.
  const [dragTransform, setDragTransform] = useState<string>();
  // The empty spot clicked to start a new item, and the prefix it gave.
  const [start, setStart] = useState<{
    point: Point;
    text: string;
    goalId: string | null;
    slot?: { cell: Cell; position: Position };
  } | null>(null);
  const arrowId = useId();
  const projects = useMemo(
    () => allProjects.filter(({ hidden }) => hidden === 0),
    [allProjects],
  );
  const sectorAngle = 360 / Math.max(1, projects.length);
  const hiddenProjects = allProjects.filter(({ hidden }) => hidden === 1);
  const editedProject = projects.find(
    ({ id }) => id === projectPopover?.projectId,
  );
  const projectIds = useMemo(() => projects.map(({ id }) => id), [projects]);
  const { roots, rows, parents } = useMemo(
    () => radarTree(tree, showGhosts),
    [tree, showGhosts],
  );
  const requestedGoal = goalId ? rows.get(goalId) : undefined;
  const goal = requestedGoal?.children.length ? requestedGoal : undefined;
  useEffect(() => {
    if (!projectPopover) return;
    if (
      projectPopover.projectId
        ? !editedProject || goal || !live
        : hiddenProjects.length === 0
    )
      setProjectPopover(null);
  }, [projectPopover, editedProject, goal, live, hiddenProjects.length]);
  const edges = useMemo(() => radarBoundaries(layoutFocus), [layoutFocus]);
  const entries = goal?.children ?? roots;
  const hasRimLabels =
    !goal &&
    (projects.length > 1 ||
      (projects[0] && projects[0].id !== INBOX_PROJECT_ID));
  const viewport = hasRimLabels
    ? radarRimViewport(width, height)
    : radarViewport(width, height, Boolean(goal));
  const labelScale = viewport.scale * zoom.k;
  const layoutKey = goal ? `radar-goal:${goal.item.id}` : "radar";
  const bandById = useMemo(
    () =>
      radarBandsFor(
        [...rows.values()].map(({ item }) => item),
        items,
        now,
        timezone,
      ),
    [rows, items, now, timezone],
  );
  const timeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }),
    [timezone],
  );

  const setup = useMemo(
    () =>
      entries
        .flatMap(({ item }) => {
          const sector = projectIds.indexOf(item.project_id);
          if (sector === -1) return [];
          return [
            {
              item,
              id: item.id,
              priority: item.priority,
              position: readRadarPosition(item.layout_pos, item.id, layoutKey),
              cell: {
                band: bandById.get(item.id)!,
                sector,
                sectors: projects.length,
              },
            },
          ];
        })
        .sort((a, b) => a.id.localeCompare(b.id)),
    [entries, projectIds, layoutKey, bandById, projects.length],
  );
  const showProjectBadges =
    goal && new Set(setup.map(({ item }) => item.project_id)).size > 1;
  const signature = useMemo(
    () =>
      JSON.stringify([
        layoutKey,
        projectIds,
        goal
          ? setup.map(({ id }) => id)
          : [
              viewport.scale,
              setup.map(({ id, cell, priority, position }) => [
                id,
                cell.band,
                cell.sector,
                priority,
                position,
              ]),
            ],
      ]),
    [layoutKey, projectIds, goal, setup, viewport.scale],
  );
  const buildLayout = () => ({
    signature,
    radar: goal ? undefined : layoutRadar(setup, viewport.scale),
    packed: goal ? layoutGoal(setup) : undefined,
  });
  const [layout, setLayout] = useState(buildLayout);
  if (layout.signature !== signature) setLayout(buildLayout());

  const visibleBands = layout.radar?.visibleBands ?? [];
  const allItems = useMemo(() => [...items.values()], [items]);
  // Ready items, as a stable key so the set only changes when they do.
  const readyKey = useMemo(
    () =>
      allItems
        .filter((item) => readiness(item, items, dependencies, now))
        .map(({ id }) => id)
        .sort()
        .join("\n"),
    [allItems, items, dependencies, now],
  );
  const readyIds = useMemo(
    () => new Set(readyKey ? readyKey.split("\n") : []),
    [readyKey],
  );
  // Items that became ready while the page is open pulse once. The first
  // live view (and each resync) only sets the baseline.
  const seenReady = useRef<ReadonlySet<string> | null>(null);
  const [freshReady, setFreshReady] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  useEffect(() => {
    if (!live) {
      seenReady.current = null;
      return;
    }
    const previous = seenReady.current;
    seenReady.current = readyIds;
    if (!previous) return;
    const added = [...readyIds].filter((id) => !previous.has(id));
    if (!added.length) return;
    setFreshReady(new Set(added));
    const timer = setTimeout(() => setFreshReady(new Set()), 1600);
    return () => clearTimeout(timer);
  }, [live, readyIds]);
  // Bands across the whole workspace, so arrows to items off screen can still
  // tell an order conflict.
  const streamBands = useMemo(
    () => bandsFor(allItems, items, now, timezone),
    [allItems, items, now, timezone],
  );
  const bubbles = useMemo(() => {
    return setup.flatMap(({ item, cell, position }) => {
      const packed = layout.packed?.get(item.id);
      const plotted = layout.radar?.placements.get(item.id);
      if (!packed && !plotted) return [];
      const slot = plotted && {
        cell,
        position: plotted.position,
        scale: plotted.scale,
      };
      const scale = (packed ?? plotted)!.scale;
      const radius = bubbleRadius(item.priority) * scale;
      const point =
        packed && position
          ? goalPoint(position, radius)
          : (packed?.point ?? CENTER);
      const ring = itemRing(item, now);
      const rollup =
        item.progress.total > 0
          ? rollUpRing(item, allItems, dependencies, now)
          : null;
      const bubble: Bubble = {
        item,
        point,
        radius,
        scale,
        ring,
        rollup,
        opensGoal: Boolean(rows.get(item.id)?.children.length),
        waiting: isWaiting(item, items, dependencies),
        ready: readyIds.has(item.id),
      };
      return [
        slot ? projectBubble({ ...bubble, slot }, edges, layoutFocus) : bubble,
      ];
    });
  }, [
    setup,
    layout,
    edges,
    layoutFocus,
    now,
    items,
    dependencies,
    rows,
    allItems,
    readyIds,
  ]);
  const drawOrder = useMemo(
    () =>
      [...bubbles].sort(
        (a, b) =>
          Number(a.item.id === selectedId) - Number(b.item.id === selectedId),
      ),
    [bubbles, selectedId],
  );
  const displayed = drawOrder.map((bubble) => {
    if (preview?.id !== bubble.item.id) return bubble;
    return {
      ...bubble,
      point: preview.point,
      radius:
        preview.priority === undefined
          ? bubble.radius
          : bubbleRadius(preview.priority) * bubble.scale,
    };
  });
  const isPickDisabled = (item: CanvasItem) =>
    Boolean(pickSource && (!isOpen(item) || excluded?.has(item.id)));
  const topLabelId = preview?.id ?? tooltip?.id ?? selectedId;
  const labelOrder = [
    ...displayed.filter(({ item }) => item.id !== topLabelId),
    ...displayed.filter(({ item }) => item.id === topLabelId),
  ];
  const bubbleById = new Map(
    displayed.map((bubble) => [bubble.item.id, bubble]),
  );
  /** The bubble that stands for an item: its own, or its nearest shown ancestor. */
  function shownBubble(id: string, exact: boolean) {
    for (let current: string | null = id; current;) {
      const bubble = bubbleById.get(current);
      if (bubble) return bubble;
      if (exact) return undefined;
      current = items.get(current)?.parent_id ?? null;
    }
  }
  // Arrows only for the selected item: from what it needs, to what it unblocks.
  // Edges whose ends fold into the same shown bubbles share one arrow, which
  // is a conflict when any of the edges it stands for is.
  const arrows = (() => {
    if (!selectedId) return [];
    const selectedBubble = shownBubble(selectedId, false);
    if (!selectedBubble) return [];
    const drawn = new Map<
      string,
      { source: Bubble; target: Bubble; conflict: boolean }
    >();
    for (const { item_id, blocked_by_id } of dependencies) {
      if (item_id !== selectedId && blocked_by_id !== selectedId) continue;
      const other = item_id === selectedId ? blocked_by_id : item_id;
      const otherItem = items.get(other);
      if (!otherItem) continue;
      // A finished item points nowhere unless its own ghost is shown.
      const finished = !isOpen(otherItem);
      const otherBubble = shownBubble(other, finished);
      if (!otherBubble || otherBubble === selectedBubble) continue;
      const [source, target] =
        item_id === selectedId
          ? [otherBubble, selectedBubble]
          : [selectedBubble, otherBubble];
      const conflict =
        !finished &&
        isOrderConflict(
          streamBands.get(item_id),
          streamBands.get(blocked_by_id),
        );
      const key = `${source.item.id}>${target.item.id}`;
      const existing = drawn.get(key);
      if (existing) existing.conflict ||= conflict;
      else drawn.set(key, { source, target, conflict });
    }
    return [...drawn].map(([key, arrow]) => ({
      key,
      ...arrow,
      selectedBubble,
    }));
  })();

  function arrowPath(source: Bubble, target: Bubble, selected: Bubble) {
    const rotationAngle = goal ? 0 : (rotation.current * Math.PI) / 180;
    const end = (bubble: Bubble) => {
      const shape = itemShape(readTags(bubble.item.tags), tagShapes);
      const extra =
        bubble.item.id === selected.item.id
          ? (bubble.rollup ? 13 : 8) / Math.max(1, labelScale)
          : 0;
      return {
        point: bubble.point,
        reach: (angle: number) =>
          shapeReach(shape, bubble.radius, angle + rotationAngle) + extra,
      };
    };
    return dependencyArrow(end(source), end(target), 3 / labelScale);
  }
  function paintArrows(projected: ReadonlyMap<string, Bubble>) {
    for (const [index, path] of [
      ...(scene.current?.querySelectorAll<SVGPathElement>(
        ".radar-dependency",
      ) ?? []),
    ].entries()) {
      const { source, target, selectedBubble } = arrows[index];
      const d = arrowPath(
        projected.get(source.item.id)!,
        projected.get(target.item.id)!,
        selectedBubble,
      );
      if (d) path.setAttribute("d", d);
      else path.removeAttribute("d");
    }
  }

  useLayoutEffect(() => {
    rotateArrows.current = () => {
      if (goal || !arrows.length) return;
      const value = shownFocus.current;
      if (value === layoutFocus) {
        paintArrows(bubbleById);
        return;
      }
      const frameEdges = radarBoundaries(value);
      paintArrows(
        new Map(
          displayed.map((bubble) => [
            bubble.item.id,
            bubble.slot ? projectBubble(bubble, frameEdges, value) : bubble,
          ]),
        ),
      );
    };
  });

  const path = radarPath({ rows, parents }, goalId);
  const parentView = path.at(-2)?.item;

  const { svg, layer, zoomBy, resetZoom, isMagnified, magnify } = useCanvasZoom(
    viewport.width,
    viewport.height,
    goal?.item.id ?? null,
    drag.dragging,
    {
      x: viewport.x,
      y: viewport.y,
      panOnly: !goal,
      doubleTapZoom: false,
      onZoom: setZoom,
    },
  );

  function focusedBandAnchor(frameEdges: number[]): Point {
    const [x, y] = zoom.invert([CENTER.x, CENTER.y]);
    const { inner, outer } = bandBounds(RADAR_BANDS[focus], frameEdges);
    const radius = Math.hypot(x - CENTER.x, y - CENTER.y);
    if (radius >= inner && radius <= outer) return CENTER;
    // Aim for the side of the band closest to the middle of the viewport.
    const angle = radius
      ? Math.atan2(y - CENTER.y, x - CENTER.x)
      : -Math.PI / 2;
    const point = polar(angle, (inner + outer) / 2);
    return {
      x: Math.max(
        viewport.x,
        Math.min(viewport.x + viewport.width, zoom.applyX(point.x)),
      ),
      y: Math.max(
        viewport.y,
        Math.min(viewport.y + viewport.height, zoom.applyY(point.y)),
      ),
    };
  }

  function stepZoom(direction: -1 | 1, client?: Point) {
    if (drag.dragging()) return;
    if (goal) {
      if (direction < 0) goBack(parentView?.id ?? null);
      else zoomBy(1.35);
      return;
    }
    const frameEdges = radarBoundaries(shownFocus.current);
    const anchor = client
      ? pointIn(svg.current, { clientX: client.x, clientY: client.y })
      : focusedBandAnchor(frameEdges);
    if (direction < 0) {
      if (isMagnified()) magnify(anchor);
      else if (focus > 0) setFocus(focus - 1);
      return;
    }
    if (client) {
      const [x, y] = zoom.invert([anchor.x, anchor.y]);
      const cell = targetCell({ x, y }, 1, frameEdges);
      if (!cell) return;
      if (RADAR_BANDS[focus] !== cell.band) {
        focusBand(cell.band);
        return;
      }
    }
    endRotation(true);
    magnify(anchor, 1.5);
  }
  useRadarZoom(svg, Boolean(goal), drag.dragging, stepZoom);

  const applyZoom = useEffectEvent((band: RadarBand | null) => {
    resetZoom();
    setFocus(band === null ? 0 : RADAR_BANDS.indexOf(band));
  });
  useEffect(() => {
    if (radarZoom) applyZoom(radarZoom.band);
  }, [radarZoom]);

  const updateProject: UpdateProject = async (id, input) => {
    await save(
      { type: "UPDATE_PROJECT", project_id: id, input },
      { callerReportsError: true },
    ).catch((error: Error) =>
      setDropMessage({ text: error.message, brief: true }),
    );
  };

  function closeProjectPopover(restoreFocus = false) {
    const anchor = projectPopover?.anchor;
    if (
      restoreFocus &&
      (anchor instanceof HTMLElement || anchor instanceof SVGElement)
    )
      anchor.focus({ preventScroll: true });
    setProjectPopover(null);
  }

  function pointIn(
    element: SVGGraphicsElement | null,
    event: Pick<MouseEvent, "clientX" | "clientY">,
  ): Point {
    const matrix = element?.getScreenCTM?.();
    return matrix
      ? new DOMPoint(event.clientX, event.clientY).matrixTransform(
          matrix.inverse(),
        )
      : { x: event.clientX, y: event.clientY };
  }

  function scenePoint(event: MouseEvent): Point {
    return pointIn(scene.current, event);
  }

  function pointerAngle(event: PointerEvent<SVGSVGElement>) {
    const point = pointIn(layer.current, event);
    return Math.atan2(point.y - CENTER.y, point.x - CENTER.x);
  }

  function paintRotation(angle: number) {
    rotation.current = angle;
    chart.current?.style.setProperty("--radar-rotation", `${angle % 360}deg`);
    rotateProjectLabels.current?.(angle);
    rotateArrows.current?.();
  }

  function stopRotationAnimation() {
    if (rotationFrame.current !== null)
      cancelAnimationFrame(rotationFrame.current);
    rotationFrame.current = null;
    rotationTarget.current = null;
  }

  function restRotation(
    steps: number,
    coastDistance = 0,
    speed = 0,
    to = steps * sectorAngle,
  ) {
    stopRotationAnimation();
    const from = rotation.current;
    const target = steps * sectorAngle;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function finish() {
      stopRotationAnimation();
      rotationSteps.current = steps;
      saveRotationSteps(steps);
      paintRotation(target);
    }
    if (from === to || motion?.matches) {
      finish();
      return;
    }
    const animation = rotationAnimation(
      from,
      to,
      sectorAngle,
      coastDistance,
      speed,
    );
    const started = performance.now();
    rotationTarget.current = steps;
    function frame(time: number) {
      const elapsed = Math.max(0, time - started);
      if (elapsed >= animation.duration || motion?.matches) finish();
      else {
        paintRotation(animation.angleAt(elapsed));
        rotationFrame.current = requestAnimationFrame(frame);
      }
    }
    rotationFrame.current = requestAnimationFrame(frame);
  }

  function isOverviewItemDecoration(target: EventTarget) {
    return (
      !goal &&
      (target as Element).closest(
        ".radar-bubble :is(text, .radar-child-count, .radar-time-badge, .radar-waiting-mark)",
      )
    );
  }

  function startRotation(event: PointerEvent<SVGSVGElement>) {
    if (
      goal ||
      isMagnified() ||
      picking ||
      !event.isPrimary ||
      event.button !== 0 ||
      (event.target as Element).closest(EMPTY_RADAR_TARGET)
    )
      return;
    stopRotationAnimation();
    rotating.current = {
      id: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      initial: rotation.current,
      angle: rotation.current,
      lastAngle: pointerAngle(event),
      direction: 0,
      moved: false,
      samples: [{ angle: rotation.current, time: event.timeStamp }],
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function moveRotation(event: PointerEvent<SVGSVGElement>) {
    const current = rotating.current;
    if (current?.id !== event.pointerId) return;
    if (!current.moved) {
      if (distance(current.start, { x: event.clientX, y: event.clientY }) < 4)
        return;
      current.moved = true;
      chart.current!.dataset.rotating = "true";
    }
    const angle = pointerAngle(event);
    const delta = angle - current.lastAngle;
    // Unwrap across atan2's ±π boundary so the angle follows the pointer.
    const turn = (Math.atan2(Math.sin(delta), Math.cos(delta)) * 180) / Math.PI;
    current.angle += turn;
    if (turn) current.direction = Math.sign(turn);
    current.lastAngle = angle;
    recordRotationSample(current.samples, current.angle, event.timeStamp);
    if (rotationFrame.current === null) {
      rotationFrame.current = requestAnimationFrame(() => {
        rotationFrame.current = null;
        paintRotation(current.angle);
      });
    }
  }

  function endRotation(cancel: boolean) {
    const current = rotating.current;
    if (!current) return;
    rotating.current = null;
    suppressRotationClick.current ||= current.moved;
    stopRotationAnimation();
    if (chart.current) delete chart.current.dataset.rotating;
    if (svg.current?.hasPointerCapture?.(current.id))
      svg.current.releasePointerCapture(current.id);
    if (cancel) {
      paintRotation(current.initial);
      return;
    }
    if (!current.moved || !current.direction) {
      const steps = Math.round(current.initial / sectorAngle);
      if (current.initial !== steps * sectorAngle) restRotation(steps);
      return;
    }
    paintRotation(current.angle);
    const velocity = rotationVelocity(current.samples);
    const { steps, coastDistance, speed } = rotationRelease(
      current.initial,
      current.angle,
      sectorAngle,
      Math.sign(velocity) || current.direction,
      velocity,
    );
    restRotation(steps, coastDistance, speed);
  }

  const alignRotation = useEffectEvent(() => {
    const target = rotationTarget.current;
    const steps =
      target ??
      rotationSteps.current ??
      (projects.length ? readRotationSteps(sectorAngle) : null);
    endRotation(true);
    stopRotationAnimation();
    rotationSteps.current = steps;
    paintRotation((steps ?? 0) * sectorAngle);
    if (target !== null) saveRotationSteps(target);
  });
  useLayoutEffect(() => {
    alignRotation();
  }, [projects.length, sectorAngle]);

  const cancelRotation = useEffectEvent(() => endRotation(true));
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !rotating.current?.moved) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelRotation();
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, []);
  useLayoutEffect(() => {
    if (goal || picking) cancelRotation();
  }, [goal, picking]);

  const onGesture = useCallback(
    (
      event: PointerEvent<SVGElement>,
      bubble: Bubble,
      kind: Gesture["kind"],
    ) => {
      if (event.button !== 0 || !event.isPrimary) return;
      if (bubble.slot) {
        const focus = shownFocus.current;
        bubble = projectBubble(bubble, radarBoundaries(focus), focus);
        setLayoutFocus(focus);
        setFocusPaused(true);
      }
      setDropMessage(null);
      setFinishTarget(null);
      setDragTransform(layer.current?.getAttribute("transform") ?? undefined);
      // Capture on the canvas: the dragged bubble is re-ordered to the top.
      startDrag(
        event,
        {
          id: bubble.item.id,
          kind,
          start: scenePoint(event),
          origin: bubble.point,
          radius: bubble.radius,
          touch: event.pointerType === "touch",
        },
        svg.current ?? undefined,
      );
    },
    [startDrag, layer, svg],
  );

  function dragPreview(event: PointerEvent<SVGSVGElement>, active?: Gesture) {
    if (!active) return;
    const bubble = bubbles.find(({ item }) => item.id === active.id);
    if (!bubble) return;
    const cursor = scenePoint(event);
    const angle = goal ? 0 : (rotation.current * Math.PI) / 180;
    const dx = cursor.x - bubble.point.x;
    const dy = cursor.y - bubble.point.y;
    const point = {
      x: active.origin.x + cursor.x - active.start.x,
      y: active.origin.y + cursor.y - active.start.y,
    };
    if (active.kind === "move")
      return {
        bubble,
        next: {
          id: active.id,
          point,
          // Released inside its original outline, a move is cancelled. The
          // test uses the outline as drawn: the bubble's shape, centre, and size.
          home: shapeContains(
            itemShape(readTags(bubble.item.tags), tagShapes),
            bubble.radius,
            dx * Math.cos(angle) - dy * Math.sin(angle),
            dx * Math.sin(angle) + dy * Math.cos(angle),
          ),
          touch: active.touch,
        },
      };
    const radius =
      active.radius +
      distance(cursor, active.origin) -
      distance(active.start, active.origin);
    return {
      bubble,
      next: {
        id: active.id,
        point: active.origin,
        priority: priorityForRadius(radius / bubble.scale),
        touch: active.touch,
      },
    };
  }

  function canApplySchedule(
    item: CanvasItem,
    target: RadarBand,
    date: string | null | undefined,
    dropTime: number,
  ) {
    if (date === undefined) return true;

    const proposed = { ...item, scheduled_on: date };
    const open = item.status !== "done" && item.status !== "cancelled";
    if (
      open &&
      radarBandsFor([proposed], items, dropTime, timezone).get(item.id) ===
        target
    )
      return true;

    let reason;
    if (!open) reason = "it is no longer open";
    else if (item.status === "active") reason = "it is active";
    else if (date === null && effectiveSchedule(proposed, items) !== null)
      reason = "it would inherit a schedule from an ancestor";
    else if (target === "backlog") reason = "it still has a time set";
    else reason = "its time keeps it in Today";
    setDropMessage({
      text: `${item.title} can’t move to ${RADAR_LABELS[target]} because ${reason}.`,
    });
    return false;
  }

  /** The text-line prefix that starts a new item at a point, if any. */
  function startPrefix(point: Point, bounds = edges) {
    if (goal) {
      if (distance(point, CENTER) > GOAL_RADIUS) return null;
      const band = bandById.get(goal.item.id) ?? "backlog";
      return {
        text: `${goal.item.title} › ${RADAR_LABELS[band].toLowerCase()}: `,
        parentId: goal.item.id,
        projectId: goal.item.project_id,
        cell: null,
      };
    }
    const cell = targetCell(point, projects.length, bounds);
    const project = cell && projects[cell.sector];
    if (!cell || !project) return null;
    return {
      text: `${project.name} ${RADAR_LABELS[cell.band].toLowerCase()}: `,
      parentId: undefined,
      projectId: project.id,
      cell,
    };
  }

  /** Clicking empty sector and ring space starts a new item there. */
  function startAt(event: MouseEvent<SVGSVGElement>) {
    if (!startItem || !live || event.detail > 1 || drag.dragging()) return;
    if ((event.target as Element).closest(EMPTY_RADAR_TARGET)) return;
    const point = scenePoint(event);
    const prefix = startPrefix(point, radarBoundaries(shownFocus.current));
    if (prefix && startItem(prefix.text, prefix.parentId)) {
      const { cell } = prefix;
      setStart({
        point,
        text: prefix.text,
        goalId: goal?.item.id ?? null,
        slot: cell ? { cell, position: cellPosition(cell, point) } : undefined,
      });
    }
  }

  /**
   * The placeholder bubble for the item being started, while the text line
   * still holds its prefix and the clicked spot still gives that prefix.
   */
  function startBubble(bounds = edges) {
    if (!startingItem || !start || preview) return null;
    if ((goal?.item.id ?? null) !== start.goalId) return null;
    const { slot } = start;
    const project = slot
      ? projects[slot.cell.sector]
      : goal && allProjects.find(({ id }) => id === goal.item.project_id);
    if (
      slot &&
      (!project ||
        start.text !==
          `${project.name} ${RADAR_LABELS[slot.cell.band].toLowerCase()}: `)
    )
      return null;
    if (!slot && startPrefix(start.point)?.text !== start.text) return null;
    const cell = slot
      ? {
          ...slot.cell,
          sectors: projects.length,
          radial: bandBounds(slot.cell.band, bounds),
        }
      : null;
    const point = slot && cell ? cellPoint(cell, slot.position) : start.point;
    return {
      ...snapStart(point, cell),
      color: project && identities.get(project.id)?.color,
    };
  }
  const placeholder = startBubble();

  // SVG elements stay mounted during the turn. Project the packed slots into
  // each frame without rerendering bubbles or remeasuring their labels.
  const paintedFocus = useRef(false);
  const paintFocus = useEffectEvent((value: number) => {
    if (goal) return;
    const element = scene.current!;
    const turning = value !== layoutFocus;
    const repaint = turning || paintedFocus.current;
    paintedFocus.current = turning;
    const frameEdges = turning ? radarBoundaries(value) : edges;
    const frameBubbles = turning
      ? displayed.map((bubble) =>
          bubble.slot ? projectBubble(bubble, frameEdges, value) : bubble,
        )
      : displayed;

    // Retain the zoom fallback when the packed slots crowd a band label.
    // Use slot geometry before rotation so turning alone cannot hide a label.
    const toolbar = bandControls.current!;
    const slotBubbles = turning ? frameBubbles : bubbles;
    const labelByBand = new Map(
      Array.from(ringLabels.current!.querySelectorAll("text"), (label) => [
        label.dataset.band,
        label,
      ]),
    );
    const active = document.activeElement;
    let hasFallback = false;
    let focusReplacement: SVGTextElement | HTMLButtonElement | undefined;
    for (const button of toolbar.querySelectorAll<HTMLButtonElement>(
      "button",
    )) {
      const band = button.dataset.band as RadarBand;
      const label = labelByBand.get(band);
      const bounds = ringLabel(band, frameEdges);
      const clear =
        label !== undefined &&
        slotBubbles.every(
          ({ point, radius }) =>
            ringLabelClearance(point, viewport.scale, bounds) >= radius,
        );
      hasFallback ||= !clear;
      button.hidden = clear;
      if (!label) continue;

      label.style.display = clear ? "" : "none";
      if (!clear && active === label) focusReplacement = button;
      if (clear && active === button) focusReplacement = label;
      if (repaint) {
        const visibility = radarVisibility(RADAR_BANDS.indexOf(band), value);
        label.style.translate = turning
          ? `0 ${bounds.point.y - ringLabel(band, edges).point.y}px`
          : "";
        label.style.opacity = turning ? String(visibility) : "";
        label.style.fontSize = turning
          ? `${(8 + 2 * visibility) / labelScale}px`
          : "";
      }
    }
    toolbar.hidden = !hasFallback;
    focusReplacement?.focus({ preventScroll: true });

    if (!repaint) return;
    const projected = new Map(
      frameBubbles.map((bubble) => [bubble.item.id, bubble]),
    );

    for (const ring of element.querySelectorAll<SVGCircleElement>(
      ".radar-band",
    )) {
      const index = RADAR_BANDS.indexOf(ring.dataset.band as RadarBand);
      ring.style.setProperty("r", turning ? `${frameEdges[index + 1]}px` : "");
      ring.style.opacity = turning
        ? String(0.55 + 0.45 * radarVisibility(index, value))
        : "";
    }
    for (const body of element.querySelectorAll<SVGGElement>(
      "[data-radar-bubble]",
    )) {
      const bubble = projected.get(body.dataset.radarBubble!)!;
      const node = body.parentElement as unknown as SVGGElement;
      const baseline = bubbleById.get(bubble.item.id)!;
      const scale = turning ? bubble.radius / baseline.radius : 1;
      node.style.transform = radarNodeTransform(bubble.point, scale);
      node.style.opacity = turning ? String(bubble.visibility) : "";
    }
    for (const label of element.querySelectorAll<SVGGElement>(
      "[data-label-for]",
    )) {
      const { point, visibility, radius } = projected.get(
        label.dataset.labelFor!,
      )!;
      label.style.transform = radarNodeTransform(point);
      label.style.opacity = turning ? String(visibility) : "";
      const box = label.querySelector<HTMLElement>(".radar-label-box")!;
      box.style.setProperty(
        "--radar-turn-label-size",
        turning ? `${radarLabelFont(radius * labelScale)}px` : "",
      );
    }
    paintArrows(projected);
    const marker = element.querySelector<SVGGElement>(".radar-start-bubble");
    const framePlaceholder = marker && startBubble(frameEdges);
    if (marker && framePlaceholder && placeholder) {
      const { x, y } = framePlaceholder.point;
      const scale = framePlaceholder.radius / placeholder.radius;
      marker.style.transform = turning
        ? `translate(${x}px,${y}px) scale(${scale})`
        : "";
    }
  });

  useLayoutEffect(() => {
    if (goal) paintedFocus.current = false;
    else paintFocus(shownFocus.current);
  });

  const inGoal = Boolean(goal);
  useLayoutEffect(() => {
    if (focusPaused && !inGoal) return;
    const from = shownFocus.current;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function settle() {
      shownFocus.current = focus;
      paintFocus(focus);
      setLayoutFocus(focus);
    }
    if (inGoal || !motion || motion.matches || from === focus) {
      settle();
      return;
    }
    const started = performance.now();
    let frame = requestAnimationFrame(turn);
    function turn(now: number) {
      const progress = Math.max(0, Math.min(1, (now - started) / 320));
      if (progress === 1 || motion?.matches) {
        settle();
        return;
      }
      shownFocus.current = from + (focus - from) * (1 - (1 - progress) ** 3);
      paintFocus(shownFocus.current);
      frame = requestAnimationFrame(turn);
    }
    return () => cancelAnimationFrame(frame);
  }, [focus, focusPaused, inGoal]);

  /** The breadcrumb under the pointer, as a parent ID ("" for the top level). */
  function crumbAt(event: PointerEvent): string | null {
    return goal ? dropZoneAt(event, "drop-parent") : null;
  }

  /** Whether an item can be finished from the Done or Won't do targets. */
  function canFinish(id: string) {
    const item = items.get(id);
    return Boolean(!pickSource && live && finish && item && isOpen(item));
  }

  /** The finish target under the pointer for a bubble being moved. */
  function finishAt(event: PointerEvent, id: string): FinishStatus | null {
    if (!canFinish(id)) return null;
    const status = dropZoneAt(event, "drop-finish");
    return status === "done" || status === "cancelled" ? status : null;
  }

  function finishItem(item: CanvasItem, status: FinishStatus) {
    finish!(item.id, status);
    if (selectedId === item.id) select(null);
    const open = item.progress.total - item.progress.done;
    const children =
      open > 0
        ? ` ${open} ${open === 1 ? "sub-item is" : "sub-items are"} still open.`
        : "";
    setDropMessage({
      text: `Marked ${item.title} ${status === "done" ? "done" : "won't do"}.${children}`,
      undo: undoFinish && (() => undoFinish(item.id)),
    });
  }

  /** Moves an item under a new parent (null: top level) if the tree allows it. */
  function nestUnder(item: CanvasItem, parentId: string | null) {
    if (!reparent || parentId === item.parent_id) return false;
    const problem = nestProblem(item, parentId, items);
    if (problem) {
      setDropMessage({
        text: `${item.title} can’t move there because ${problem}.`,
      });
      return true;
    }
    reparent(item.id, parentId);
    const parent = parentId === null ? undefined : items.get(parentId);
    setDropMessage({
      text: parent
        ? `Moved ${item.title} into ${parent.title}.`
        : `Moved ${item.title} to the top level.`,
    });
    return true;
  }

  function release(event: PointerEvent<SVGSVGElement>) {
    const result = dragPreview(event, drag.finish(event));
    setCrumbTarget(null);
    setFinishTarget(null);
    if (!result || !live) return;
    const { next, bubble } = result;
    const { item } = bubble;
    // A finish target wins over every other reading of the drop.
    const finishing =
      next.priority === undefined ? finishAt(event, item.id) : null;
    if (finishing) {
      finishItem(item, finishing);
      return;
    }
    // Dropped back on its origin: nothing moves.
    if (next.home) return;
    const dropTime = Math.max(now, Date.now());
    const crumb = next.priority === undefined ? crumbAt(event) : null;
    const target =
      next.priority === undefined
        ? nestTarget(next.point, displayed, item.id)
        : undefined;
    if (next.priority !== undefined) {
      if (item.priority !== next.priority) setPriority(item.id, next.priority);
    } else if (crumb !== null) {
      nestUnder(item, crumb || null);
    } else if (target && nestUnder(item, target.item.id)) {
      return;
    } else if (goal) {
      const target = goalDropTarget(next.point);
      const currentBand = bandById.get(item.id);
      if (target && target !== currentBand) {
        const date = scheduleForRing(target, dropTime, timezone);
        if (canApplySchedule(item, target, date, dropTime))
          reschedule(item.id, date);
      } else if (distance(next.point, CENTER) <= GOAL_RADIUS) {
        moveRadar(
          item.id,
          {
            position: goalPosition(next.point, bubble.radius),
            scheduled_on: undefined,
            project: undefined,
          },
          layoutKey,
        );
      } else {
        // Dropped outside the item's circle: up one level.
        nestUnder(item, goal.item.parent_id);
      }
    } else {
      const cell = targetCell(next.point, projects.length, edges);
      const drop = radarDrop(
        next.point,
        projectIds,
        {
          band: bandById.get(item.id)!,
          project: item.project_id,
          topLevel: item.parent_id === null,
        },
        dropTime,
        timezone,
        cell,
      );
      if (!drop) return;
      const { band: target, ...placement } = drop;
      if (canApplySchedule(item, target, placement.scheduled_on, dropTime))
        moveRadar(item.id, placement);
    }
  }

  const navigate = useCallback(
    (id: string | null) => {
      focusGoal(id);
      setTooltip(null);
      setDropMessage(null);
      cancelGesture();
    },
    [focusGoal, cancelGesture],
  );

  // The browser's back button and Escape change the view from outside.
  useLayoutEffect(() => {
    setTooltip(null);
    clearTimeout(goalTimer.current);
    cancelGesture();
  }, [goalId, cancelGesture]);

  function openBubbleDetails(bubble: Bubble, event?: MouseEvent<SVGElement>) {
    clearTimeout(goalTimer.current);
    const isCurrentSelection = select(bubble.item.id);
    if (!bubble.opensGoal) return;
    if (editTitle && event && event.detail > 0) {
      const touch =
        "pointerType" in event.nativeEvent &&
        event.nativeEvent.pointerType === "touch";
      // Keep the bubble in place long enough to receive the second click.
      goalTimer.current = setTimeout(
        () => {
          if (!isCurrentSelection || isCurrentSelection())
            navigate(bubble.item.id);
        },
        touch ? ITEM_DOUBLE_TAP_MS : RADAR_MOUSE_DOUBLE_CLICK_MS,
      );
    } else navigate(bubble.item.id);
  }

  function itemAt(target: EventTarget) {
    const element = (target as Element).closest(RADAR_ITEM);
    const id =
      element?.getAttribute("data-radar-bubble") ??
      element?.getAttribute("data-label-for");
    return id ? bubbleById.get(id) : undefined;
  }

  function editBubble(bubble: Bubble) {
    clearTimeout(goalTimer.current);
    setTooltip(null);
    editTitle?.(bubble.item.id);
  }

  /** Restore Today, the original rotation, and an empty selection. */
  function resetView() {
    clearTimeout(goalTimer.current);
    endRotation(true);
    // Take the shortest path to the zero orientation across full turns.
    restRotation(0, 0, 0, 360 * Math.round(rotation.current / 360));
    cancelGesture();
    setFocus(0);
    resetZoom();
    if (goal) navigate(null);
    select(null);
  }
  const resetViewEvent = useEffectEvent(resetView);
  const stepZoomEvent = useEffectEvent(stepZoom);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        !["0", "Home", "+", "=", "-", "−"].includes(event.key) ||
        event.defaultPrevented ||
        event.repeat ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        (event.target instanceof Element &&
          event.target.closest(
            "input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog",
          ))
      )
        return;
      event.preventDefault();
      if (event.key === "0" || event.key === "Home") resetViewEvent();
      else stepZoomEvent(event.key === "-" || event.key === "−" ? -1 : 1);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function goBack(id: string | null) {
    const index =
      id === null ? -1 : path.findIndex(({ item }) => item.id === id);
    select(path[index + 1]?.item.id ?? null);
    navigate(id);
  }

  const moving = preview && preview.priority === undefined;
  // The pointer is back over the moved bubble's original outline.
  const home = Boolean(moving && preview.home);
  const origin = moving
    ? bubbles.find(({ item }) => item.id === preview.id)
    : undefined;
  // The targets finish the bubble being moved or, at rest, the selected item;
  // a priority resize offers neither.
  const finishId = moving ? preview.id : preview ? null : selectedId;
  const finishSubject =
    finishId !== null && canFinish(finishId) ? items.get(finishId) : undefined;
  const showFinish = Boolean(moving && finishSubject);
  const finishing = showFinish ? finishTarget : null;
  const reportFinishTargets = useEffectEvent((shown: boolean) =>
    finishTargetsShown?.(shown),
  );
  // Hide the inspector and question cards before the targets are painted.
  useLayoutEffect(() => {
    if (!showFinish) return;
    reportFinishTargets(true);
    return () => reportFinishTargets(false);
  }, [showFinish]);
  function finishTargets(subject: CanvasItem) {
    return (
      <div
        className="radar-finish"
        data-goal={Boolean(goal)}
        data-resting={!showFinish}
      >
        {FINISH_TARGETS.map(({ status, glyph, label }) => (
          <button
            key={status}
            type="button"
            className="radar-finish-target"
            data-drop-finish={status}
            data-target={finishing === status}
            aria-label={`Mark ${subject.title} ${status === "done" ? "done" : "won't do"}`}
            onClick={(event) => {
              event.stopPropagation();
              // A drop finishes on release; this is the tap.
              if (!preview) finishItem(subject, status);
            }}
          >
            <span className="radar-finish-glyph" aria-hidden="true">
              {glyph}
            </span>
            {label}
          </button>
        ))}
      </div>
    );
  }
  const nestCandidate =
    moving && reparent && crumbTarget === null && !finishing && !home
      ? nestTarget(preview.point, displayed, preview.id)
      : undefined;
  const nestBlocked =
    nestCandidate &&
    (() => {
      const dragged = items.get(preview!.id);
      return dragged
        ? nestProblem(dragged, nestCandidate.item.id, items) !== null
        : true;
    })();
  const liftsOut =
    Boolean(goal && moving && reparent && crumbTarget === null) &&
    !finishing &&
    !home &&
    !nestCandidate &&
    distance(preview!.point, CENTER) > GOAL_RADIUS &&
    !goalDropTarget(preview!.point);
  let highlight: Cell | null = null;
  if (!goal && moving && !nestCandidate && !finishing && !home) {
    const cell = targetCell(preview.point, projects.length, edges);
    const item = bubbleById.get(preview.id)?.item;
    if (
      cell &&
      item &&
      (item.parent_id === null || item.project_id === projectIds[cell.sector])
    )
      highlight = cell;
  }

  const measureLabel = useRadarLabelMeasure();

  function focusBand(band: RadarBand) {
    if (drag.dragging()) return;
    setFocus(RADAR_BANDS.indexOf(band));
    setTooltip(null);
    setDropMessage(null);
  }

  const toast = dropMessage && (
    <div
      className="radar-toast"
      data-link={dropMessage.link || undefined}
      role="status"
    >
      <span>{dropMessage.text}</span>
      {dropMessage.undo && (
        <button
          type="button"
          className="subtle radar-undo"
          onClick={() => {
            dropMessage.undo?.();
            setDropMessage(null);
          }}
        >
          Undo
        </button>
      )}
    </div>
  );

  return (
    <div className="radar">
      {dependencyPick && pickSource && endDependencyPick && (
        <DependencyPicker
          key={`${dependencyPick.sourceId}:${dependencyPick.direction}`}
          direction={dependencyPick.direction}
          title={pickSource.title}
          targets={allItems.filter(
            (item) => isOpen(item) && !excluded?.has(item.id),
          )}
          projects={allProjects}
          bands={streamBands}
          pick={pickDependency}
          done={endDependencyPick}
        />
      )}
      {dropMessage?.link && toast}
      {goal && (
        <nav className="radar-breadcrumb" aria-label="Goal breadcrumb">
          <button
            className="subtle view-back"
            type="button"
            aria-label={`Back to ${parentView?.title ?? "All projects"}`}
            title={parentView?.title}
            data-drop-parent={parentView?.id ?? ""}
            data-drop-target={crumbTarget === (parentView?.id ?? "")}
            onClick={() => goBack(parentView?.id ?? null)}
          >
            <span aria-hidden="true">←</span>
            <span className="view-back-label">
              {parentView?.title ?? "All projects"}
            </span>
          </button>
          <span aria-current="page" title={goal.item.title}>
            {goal.item.title}
          </span>
          {parentView && (
            <span className="radar-ancestors">
              <button
                className="subtle"
                type="button"
                data-drop-parent=""
                data-drop-target={crumbTarget === ""}
                onClick={() => goBack(null)}
              >
                All projects
              </button>
              {path.slice(0, -2).map(({ item }) => (
                <button
                  key={item.id}
                  className="subtle"
                  type="button"
                  title={item.title}
                  data-drop-parent={item.id}
                  data-drop-target={crumbTarget === item.id}
                  onClick={() => goBack(item.id)}
                >
                  {item.title}
                </button>
              ))}
            </span>
          )}
        </nav>
      )}
      <div className="radar-toolbar">
        {!goal && (
          <div
            ref={bandControls}
            className="radar-band-controls"
            role="group"
            aria-label="Time bands"
          >
            {RADAR_BANDS.map((band) => (
              <button
                key={band}
                className="subtle"
                type="button"
                data-band={band}
                aria-pressed={RADAR_BANDS[focus] === band}
                onClick={() => focusBand(band)}
              >
                {RADAR_LABELS[band]}
              </button>
            ))}
          </div>
        )}
        <div
          className="radar-zoom-controls"
          aria-label="Radar zoom"
          role="group"
        >
          {goal && openDependencies && (
            <button className="subtle" type="button" onClick={openDependencies}>
              Dependencies
            </button>
          )}
          <button
            className="subtle"
            type="button"
            aria-label="Zoom out"
            aria-keyshortcuts="- −"
            disabled={!goal && focus === 0 && zoom.k === 1}
            onClick={() => stepZoom(-1)}
          >
            −
          </button>
          <button
            className="subtle"
            type="button"
            aria-label="Reset view"
            aria-keyshortcuts="0 Home"
            title="Reset view (0)"
            onClick={resetView}
          >
            Reset
          </button>
          <button
            className="subtle"
            type="button"
            aria-label="Zoom in"
            aria-keyshortcuts="+ ="
            disabled={!goal && zoom.k >= RADAR_MAX_SCALE}
            onClick={() => stepZoom(1)}
          >
            +
          </button>
          {hiddenProjects.length > 0 && (
            <button
              type="button"
              className="subtle"
              aria-expanded={Boolean(
                projectPopover && !projectPopover.projectId,
              )}
              onClick={(event) =>
                setProjectPopover(
                  projectPopover && !projectPopover.projectId
                    ? null
                    : { anchor: event.currentTarget },
                )
              }
            >
              {hiddenProjects.length} hidden
            </button>
          )}
        </div>
      </div>
      <div
        ref={chart}
        className="radar-chart"
        data-overview={!goal || undefined}
        data-magnified={(!goal && zoom.k > 1) || undefined}
        data-dragging={Boolean(preview)}
        // Overlays over the chart's foot (inspector, question cards) sit above
        // the finish targets and the drop message while either is shown.
        data-bottom-row={Boolean(finishSubject || dropMessage) || undefined}
      >
        <svg
          ref={svg}
          className="radar-svg"
          viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
          aria-label={
            goal
              ? `Items in ${goal.item.title}`
              : "Attention field. Items by time ring and project."
          }
          {...drag.handlers}
          onPointerDownCapture={(event) => {
            drag.handlers.onPointerDownCapture(event);
            clearTimeout(goalTimer.current);
            if (event.isPrimary) suppressRotationClick.current = false;
            else if (event.pointerType === "touch") {
              endRotation(true);
              suppressRotationClick.current = true;
            }
            if (isOverviewItemDecoration(event.target)) {
              // Keep a release over empty space from becoming a canvas click.
              if (event.isPrimary && event.button === 0)
                (event.target as Element).setPointerCapture?.(event.pointerId);
              event.stopPropagation();
            }
          }}
          onPointerDown={startRotation}
          onPointerMove={(event) => {
            moveRotation(event);
            const result = dragPreview(event, drag.movement(event));
            if (result) {
              setPreview(result.next);
              if (result.next.priority === undefined) {
                const over = finishAt(event, result.next.id);
                setFinishTarget(over);
                setCrumbTarget(over ? null : crumbAt(event));
              }
            }
          }}
          onPointerUp={(event) => {
            if (rotating.current?.id === event.pointerId) {
              moveRotation(event);
              endRotation(false);
            }
            release(event);
          }}
          onPointerCancel={(event) => {
            drag.handlers.onPointerCancel(event);
            if (rotating.current?.id === event.pointerId) endRotation(true);
          }}
          onLostPointerCapture={(event) => {
            drag.handlers.onLostPointerCapture(event);
            if (rotating.current?.id === event.pointerId) endRotation(true);
          }}
          onClickCapture={(event) => {
            drag.handlers.onClickCapture(event);
            if (suppressRotationClick.current && event.detail !== 0) {
              suppressRotationClick.current = false;
              event.stopPropagation();
            }
            if (isOverviewItemDecoration(event.target)) event.stopPropagation();
            if (event.isPropagationStopped() || picking || !editTitle) return;
            const bubble = itemAt(event.target);
            if (bubble && doubleTap(event, bubble.item.id)) {
              event.stopPropagation();
              editBubble(bubble);
            }
          }}
          onDoubleClick={(event) => {
            if (isOverviewItemDecoration(event.target)) return;
            const bubble = itemAt(event.target);
            if (!bubble || picking || !editTitle) return;
            event.stopPropagation();
            if (
              !("pointerType" in event.nativeEvent) ||
              event.nativeEvent.pointerType !== "touch"
            )
              editBubble(bubble);
          }}
          onClick={(event) => {
            const bubble = itemAt(event.target);
            if (bubble) {
              if (pickSource) pickDependency(bubble.item);
              else openBubbleDetails(bubble, event);
              return;
            }
            if (pickSource) {
              endDependencyPick?.();
              return;
            }
            // With an item selected, the first click only deselects it.
            if (selectedId === null) startAt(event);
            select(null);
          }}
        >
          <defs>
            <radialGradient id={shadeId} cx="44%" cy="40%" r="68%">
              <stop
                offset="0%"
                className="radar-gloss-stop"
                stopOpacity={RADAR_DEPTH}
              />
              <stop offset="60%" className="radar-shade-stop" stopOpacity={0} />
              <stop
                offset="100%"
                className="radar-shade-stop"
                stopOpacity={Math.min(1, RADAR_DEPTH * 1.6)}
              />
            </radialGradient>
            {[false, true].map((conflict) => (
              <marker
                key={String(conflict)}
                id={conflict ? `${arrowId}-conflict` : arrowId}
                markerWidth="4"
                markerHeight="4"
                refX="6"
                refY="3.5"
                orient="auto"
                viewBox="0 0 7 7"
                className="radar-arrow"
                data-conflict={conflict || undefined}
              >
                <path d="M 0 0 L 7 3.5 L 0 7 Z" />
              </marker>
            ))}
          </defs>
          <g ref={layer}>
            <g
              ref={scene}
              className="radar-scene"
              data-goal={Boolean(goal) || undefined}
              style={
                goal ? undefined : { transform: rotationTransform(CENTER) }
              }
            >
              {goal ? (
                <g aria-hidden="true">
                  <circle
                    cx={CENTER.x}
                    cy={CENTER.y}
                    r={GOAL_RADIUS}
                    className="radar-goal-field"
                    data-lift={liftsOut}
                  />
                  {moving &&
                    RADAR_BANDS.map((band, index) => (
                      <g
                        key={band}
                        transform={translate({
                          x: 175 + index * 150,
                          y: GOAL_CHIP_Y,
                        })}
                        className="radar-goal-drop"
                        data-target={
                          !finishing &&
                          !home &&
                          goalDropTarget(preview.point) === band
                        }
                      >
                        <rect
                          x={-67}
                          y={-GOAL_CHIP_HALF_HEIGHT}
                          width={134}
                          height={GOAL_CHIP_HALF_HEIGHT * 2}
                          rx={9}
                        />
                        <text textAnchor="middle" dy="0.35em">
                          {RADAR_LABELS[band]}
                        </text>
                      </g>
                    ))}
                </g>
              ) : (
                <RadarField
                  projects={projects}
                  selectedProjectId={editedProject?.id ?? selectedProjectId}
                  highlight={highlight}
                  edges={edges}
                  focus={focus}
                  shownFocus={layoutFocus}
                  shadeId={shadeId}
                />
              )}
              {arrows.length > 0 && (
                <g
                  className="radar-dependencies"
                  aria-label={`Dependencies of ${items.get(selectedId!)?.title ?? "the selected item"}`}
                  role="img"
                >
                  {arrows.map(
                    ({ key, conflict, source, target, selectedBubble }) => (
                      <path
                        key={key}
                        className="radar-dependency"
                        data-conflict={conflict || undefined}
                        data-from={source.item.id}
                        data-to={target.item.id}
                        d={
                          arrowPath(source, target, selectedBubble) ?? undefined
                        }
                        strokeWidth={1.8 / labelScale}
                        strokeDasharray={
                          conflict
                            ? `${5 / labelScale} ${4 / labelScale}`
                            : undefined
                        }
                        markerEnd={`url(#${conflict ? `${arrowId}-conflict` : arrowId})`}
                      >
                        <title>
                          {`${source.item.title} first, then ${target.item.title}${conflict ? " (scheduled earlier than what it waits on)" : ""}`}
                        </title>
                      </path>
                    ),
                  )}
                </g>
              )}
              {placeholder && (
                <g
                  aria-hidden="true"
                  className="radar-start-bubble"
                  data-project={placeholder.color}
                  transform={translate(placeholder.point)}
                >
                  <g className="radar-upright">
                    <circle r={placeholder.radius} />
                    <path d={placeholderMark(placeholder.radius)} />
                  </g>
                </g>
              )}
              {nestCandidate && (
                <circle
                  aria-hidden="true"
                  className="radar-nest-target"
                  data-blocked={nestBlocked}
                  cx={nestCandidate.point.x}
                  cy={nestCandidate.point.y}
                  r={nestCandidate.radius + 6 / labelScale}
                />
              )}
              {(preview
                ? // The bubble being dragged stays on top of the one it is dropped on.
                  [
                    ...displayed.filter(({ item }) => item.id !== preview.id),
                    ...displayed.filter(({ item }) => item.id === preview.id),
                  ]
                : displayed
              ).map((bubble) => (
                <RadarBubble
                  key={bubble.item.id}
                  bubble={bubble}
                  project={identities.get(bubble.item.project_id)}
                  showProjectBadge={showProjectBadges}
                  shape={itemShape(readTags(bubble.item.tags), tagShapes)}
                  selected={selectedId === bubble.item.id}
                  live={live && !pickSource}
                  disabled={isPickDisabled(bubble.item)}
                  now={now}
                  labelScale={labelScale}
                  timeFormatter={timeFormatter}
                  onActivate={
                    pickSource
                      ? ({ item }) => pickDependency(item)
                      : openBubbleDetails
                  }
                  onGesture={onGesture}
                  onPriority={setPriority}
                  onTooltip={showTooltip}
                  pulse={freshReady.has(bubble.item.id)}
                  finishing={
                    bubble.item.id === preview?.id
                      ? (finishing ?? undefined)
                      : undefined
                  }
                />
              ))}
              {origin && (
                // Where the moved bubble came from: dropping it back cancels.
                <g
                  aria-hidden="true"
                  className="radar-origin"
                  data-target={home && !finishing}
                  transform={translate(origin.point)}
                >
                  <Outline
                    className="radar-upright"
                    shape={itemShape(readTags(origin.item.tags), tagShapes)}
                    r={origin.radius}
                  />
                </g>
              )}
              {labelOrder.map((bubble) =>
                finishing && bubble.item.id === preview?.id ? null : (
                  <RadarBubbleLabel
                    key={bubble.item.id}
                    bubble={bubble}
                    scale={labelScale}
                    shape={itemShape(readTags(bubble.item.tags), tagShapes)}
                    measure={measureLabel}
                    onPointerDown={
                      live && !picking && bubble.item.status !== "done"
                        ? (event) => onGesture(event, bubble, "move")
                        : undefined
                    }
                    disabled={
                      bubble.item.id !== selectedId &&
                      isPickDisabled(bubble.item)
                    }
                  />
                ),
              )}
            </g>
            {!goal && (
              <g ref={ringLabels}>
                {visibleBands.map((band) => {
                  const { point, text } = ringLabel(band, edges);
                  const index = RADAR_BANDS.indexOf(band);
                  const visibility = radarVisibility(index, layoutFocus);
                  return (
                    <text
                      key={band}
                      x={point.x}
                      y={point.y}
                      dy="0.35em"
                      fontSize={(8 + 2 * visibility) / labelScale}
                      opacity={visibility}
                      data-band={band}
                      className="radar-band-label"
                      textAnchor="middle"
                      role="button"
                      tabIndex={0}
                      aria-label={RADAR_LABELS[band]}
                      aria-pressed={RADAR_BANDS[focus] === band}
                      onClick={(event) => {
                        event.stopPropagation();
                        focusBand(band);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          focusBand(band);
                        }
                      }}
                    >
                      {text}
                    </text>
                  );
                })}
              </g>
            )}
          </g>
          {!goal && (
            <RadarProjectLabels
              ref={rotateProjectLabels}
              initialAngle={rotation.current}
              projects={projects}
              viewport={viewport}
              zoom={zoom}
              editingId={editedProject?.id}
              openEditor={
                live
                  ? (anchor, projectId) =>
                      setProjectPopover({ anchor, projectId })
                  : undefined
              }
            />
          )}
        </svg>
        {projectPopover &&
          (editedProject && !goal ? (
            <RadarPopover
              anchor={projectPopover.anchor}
              close={closeProjectPopover}
            >
              <RadarProjectEditor
                key={editedProject.id}
                project={editedProject}
                update={updateProject}
                close={closeProjectPopover}
              />
            </RadarPopover>
          ) : !projectPopover.projectId && hiddenProjects.length > 0 ? (
            <RadarPopover
              anchor={projectPopover.anchor}
              close={closeProjectPopover}
            >
              <ul className="radar-hidden-projects">
                {hiddenProjects.map((project) => (
                  <li key={project.id}>
                    <span>{project.name}</span>
                    <button
                      className="subtle"
                      type="button"
                      aria-label={`Show ${project.name}`}
                      disabled={!live}
                      onClick={() => {
                        void updateProject(project.id, { hidden: 0 });
                        if (hiddenProjects.length === 1) closeProjectPopover();
                      }}
                    >
                      Show
                    </button>
                  </li>
                ))}
              </ul>
            </RadarPopover>
          ) : null)}
        {showFinish && finishTargets(finishSubject!)}
        {preview && !preview.touch && (
          <p
            className="radar-drag-hint"
            data-above-finish={showFinish}
            aria-hidden="true"
          >
            Esc to cancel
          </p>
        )}
        {finishing && bubbleById.get(preview!.id) && (
          // Keeps the finishing bubble visible above the finish targets.
          <div className="radar-drag-layer" aria-hidden="true" inert>
            <svg
              className="radar-svg"
              viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
            >
              <g transform={dragTransform}>
                <g
                  style={
                    goal ? undefined : { transform: rotationTransform(CENTER) }
                  }
                >
                  <RadarBubble
                    bubble={bubbleById.get(preview!.id)!}
                    project={identities.get(
                      bubbleById.get(preview!.id)!.item.project_id,
                    )}
                    shape={itemShape(
                      readTags(bubbleById.get(preview!.id)!.item.tags),
                      tagShapes,
                    )}
                    selected={false}
                    live={false}
                    now={now}
                    labelScale={labelScale}
                    timeFormatter={timeFormatter}
                    onActivate={ignore}
                    onGesture={ignore}
                    onPriority={ignore}
                    onTooltip={ignore}
                    finishing={finishing}
                  />
                </g>
              </g>
            </svg>
          </div>
        )}
        {toast && !dropMessage?.link && toast}
        <div className="sr-only" aria-live="polite">
          {!goal && `${RADAR_LABELS[RADAR_BANDS[focus]]} in focus.`}
        </div>
        {!dropMessage && tooltip && !preview && !picking && (
          <p className="radar-tooltip">{tooltip.text}</p>
        )}
      </div>
      {live && finish && (
        // The resting buttons take their own row under the chart, so they
        // never cover bubbles. The row keeps its place during a drag, when
        // the larger drop targets overlay the chart instead.
        <div
          className="radar-finish-slot"
          data-shown={
            (selectedId !== null && canFinish(selectedId)) || undefined
          }
        >
          {finishSubject && !showFinish && finishTargets(finishSubject)}
        </div>
      )}
    </div>
  );
}
