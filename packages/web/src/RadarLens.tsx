import { splitGroups } from "./areas";
import { AreaPicker } from "./AreaPicker";
import { FullScreenButton } from "./FullScreenButton";
import { consumeDismissal } from "./popover";
import { zoomIdentity, type ZoomTransform } from "d3-zoom";
import { nestProblem, nestTarget } from "./radar-nesting";
import { shapeContains, shapeReach } from "./radar-shapes";
import {
  INBOX_PROJECT_ID,
  MAX_PROJECT_LOGO_LENGTH,
  normalizeProjectColor,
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
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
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
import type {
  Dependency,
  Project,
  ProjectColor,
  RadarBand,
} from "@heedwork/core";
import type { LensProps } from "./lenses";
import { DependencyPicker, dependencyPickExclusions } from "./DependencyPicker";
import {
  Outline,
  PROJECT_LOGO_MAX_ASPECT,
  RadarBubble,
  RadarResize,
  RadarBubbleLabel,
  RadarItemLabel,
  checkPath,
  RadarProjectBadge,
  StateGlyph,
  WaitingGlyph,
  rollUpBadge,
  stateBadge,
  type Bubble,
  type PlacedLabel,
  type StateBadge,
} from "./RadarBubble";
import { rectGap, type Rect } from "./radar-packing";
import { opaqueBounds, sizedSvg } from "./project-logo";
import { listTitle, itemRing, ringLabels as ringNames } from "./workspace-view";
import {
  badgeCircle,
  bubbleRadius,
  bandBounds,
  RADAR_LABEL_FONT,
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
  labelBox,
  labelReach,
  outerLabelFits,
  labelSide,
  labelSideInLayout,
  labelWidth,
  polar,
  priorityForRadius,
  snapStart,
  tierRadii,
  bandRankedTiers,
  drawnSizeCount,
  hasFullLabels,
  RADAR_BANDS,
  RADAR_LABELS,
  RADAR_RADIUS,
  radarBandScale,
  radarBoundaries,
  RADAR_FULL_BAND_ITEMS,
  todayDiscFloor,
  usedBandFloor,
  radarVisibility,
  RADAR_DEPTH,
  radarDrop,
  radarViewport,
  readRadarPosition,
  ringLabel,
  ringLabelClearance,
  ringLabelRect,
  RADAR_CLEARANCE,
  RING_PILL_HEIGHT,
  scheduleForRing,
  sliceMiddle,
  sliceWeight,
  EMPTY_SLICE_WEIGHT,
  overviewSliceNeed,
  reservedSliceWeights,
  sectorAt,
  targetCell,
  WIDTH,
  type Cell,
  type Point,
  type Position,
} from "./radar-geometry";
import { CANVAS_HOLD_MS, useCanvasDrag } from "./use-canvas-drag";
import {
  dropAnnouncement,
  dropHighlightBounds,
  dropTargetText,
  MIN_DROP_HIGHLIGHT_PX,
  spreadLabels,
} from "./radar-drop-target";
import { useCanvasZoom, useRadarZoom } from "./use-canvas-zoom";
import {
  cellKey,
  cellLevelScale,
  CHILD_LABEL_WIDTH,
  childOrbit,
  childScale,
  fitCell,
  fitToday,
  layoutCell,
  placeLabels,
  RADAR_BUBBLE_GROWTH,
  RADAR_MAX_SCALE,
  RADAR_TITLE_SCALE,
  rotatePoint,
  visibleCell,
  type CellLayout,
  type Extent,
  type LabelRequest,
} from "./radar-zoom";
import {
  fitRadarLabel,
  itemLabelText,
  highlightedLabelText,
  itemLabelVariants,
  RADAR_LINE,
  radarLabelFont,
  radarNodeTransform,
  clipRimName,
  fitRimNames,
  radarRimViewport,
  wideRadarViewport,
  radarTimeBadge,
  RIM_LABEL,
  rimBadgeWidth,
  pinRimLabels,
  RIM_PIN_PAD,
  rimLabelPlace,
  phoneRadarViewport,
  PHONE_RIM,
  phoneLabelTitle,
  phoneTodayLabels,
  useRadarLabelMeasure,
  wrapRadarLabel,
} from "./radar-labels";
import {
  readRotationSteps,
  recordRotationSample,
  rotationAnimation,
  rotationGrid,
  rotationRelease,
  rotationVelocity,
  saveRotationSteps,
  type RotationSample,
} from "./radar-rotation";
import {
  previewProjectOrder,
  RIM_DRAG_THRESHOLD,
  rimDropSector,
  rimMove,
  rimPosition,
  rimStep,
  rotationStepsAfterReorder,
} from "./radar-project-order";
import {
  bubbleToken,
  bubbleTokenMinFont,
  bubbleTokenRadius,
  fitBubbleToken,
  radarSubLine,
  type BubbleToken,
} from "./radar-token";
import { ITEM_DOUBLE_TAP_MS, useItemDoubleTap } from "./SelectedItem";
import {
  holdsLayout,
  packingCell,
  seedFromPacking,
  type ChartSize,
} from "./radar-layout-hold";
import "./radar.css";
import { useProjectColors } from "./ProjectBadge";
import {
  PHONE_BADGE_RADIUS,
  PHONE_EDGES,
  phoneLayout,
  phoneSelection,
  phoneTodayTag,
} from "./radar-phone";
import { usePhone } from "./phone-layout";
import {
  COLD_START_CLEAR_MS,
  COLD_START_LOADING_BANDS,
  coldStartRingsFrom,
  coldStartSettles,
  nextColdStartPhase,
  type ColdStartPhase,
} from "./radar-cold-start";

/**
 * Stand-ins for the project tags while the workspace loads: one at each of
 * twelve, three, six and nine o'clock, about as wide as a badge, a name and
 * a count. The loading globe fits them, so it keeps about the size it has
 * once the real tags arrive (which reach at least this far in most
 * workspaces), rather than shrinking when they do.
 */
const LOADING_RIM_LABELS = Array.from({ length: 4 }, (_, index) => ({
  angle: -Math.PI / 2 + (index * Math.PI) / 2,
  width: 130,
}));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);
const translate = ({ x, y }: Point) => `translate(${x},${y})`;

function projectBubble(bubble: Bubble, edges: number[], focus: number): Bubble {
  const { cell, position, scale: baseScale } = bubble.slot!;
  const radial = bandBounds(cell.band, edges);
  const visibility = radarVisibility(RADAR_BANDS.indexOf(cell.band), focus);
  const size = bubbleRadius(bubble.item.priority);
  const radius =
    bubble.slot!.radius ??
    Math.min(
      bubble.slot!.limit ?? Infinity,
      size *
        baseScale *
        radarBandScale(radial, bubble.slot!.base ?? bandBounds(cell.band)),
    );
  return {
    ...bubble,
    point: cellPoint({ ...cell, radial }, position),
    radius,
    scale: radius / size,
    visibility,
  };
}

const TITLE_FONT = 11;
const TITLE_WIDTH = 132;
const DETAIL_FONT = 10;
const DETAIL_LINE = 12;
/** Space under a bubble's outline before its details, in CSS pixels. */
const DETAIL_GAP = 9;
/** The magnification from which the edges fade over their full width. */
const EDGE_FADE_SCALE = 1.5;
const MAX_GESTURE_LABELS = 80;
const EMPTY_DOUBLE_TAP_MS = 350;
const EMPTY_DOUBLE_TAP_REACH = 40;

/**
 * Undoes a zoom that the layout has not followed yet, so bubbles and text keep
 * their size while the scene scales. Set on each node: a custom property on the
 * chart would restyle everything in it on every frame.
 */
function paintGestureScale(chart: HTMLElement | null, scale: number) {
  if (!chart) return;
  const zooming = Math.abs(scale - 1) > 1e-6;
  if (!zooming && !chart.hasAttribute("data-zooming")) return;
  chart.toggleAttribute("data-zooming", zooming);
  const value = zooming ? String(scale) : "";
  for (const node of chart.querySelectorAll<SVGElement>(
    ".radar-node > *, .radar-resize-anchor > *, .radar-bubble-label > *, .radar-band-label",
  ))
    node.style.setProperty("scale", value);
}

/** Fades the globe out at the canvas's edges as it magnifies past 1×. */
function paintEdgeFade(svg: SVGSVGElement | null, k: number) {
  if (!svg) return;
  const fade = Math.max(0, Math.min(1, (k - 1) / (EDGE_FADE_SCALE - 1)));
  svg.toggleAttribute("data-edge-fade", fade > 0);
  if (fade) svg.style.setProperty("--radar-edge-fade", String(fade));
  else svg.style.removeProperty("--radar-edge-fade");
}

/** What is drawn around a bubble at 1× chrome size, in CSS pixels. */
function bubbleExtent(radius: number, below = 0): Extent {
  const side = radius + DETAIL_GAP;
  return { left: side, right: side, top: side, bottom: side + below };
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
  cross?: CrossDrop;
  id: string;
  point: Point;
  priority?: number;
  /** A move with the pointer back inside the bubble's original outline. */
  home?: boolean;
  touch?: boolean;
  /**
   * The pointer in the chart's CSS pixels and the chart's width, for the drop
   * target's pill.
   */
  client?: Point & { width: number };
};
type FinishStatus = "done" | "cancelled";
const FINISH_TARGETS = [
  { status: "done", glyph: "✓", label: "Done" },
  { status: "cancelled", glyph: "⊘", label: "Won't do" },
] as const;
// The browser recognizes mouse double-clicks using a platform interval that it
// does not expose. Allow up to one second before a single click changes the view.
const RADAR_MOUSE_DOUBLE_CLICK_MS = 1000;
const GOAL_CHIP_HALF_HEIGHT = 18;

const ignore = () => {};
const KEY_NAMES: Record<StateBadge, string> = {
  needs: "needs you",
  working: "agent working",
  blocked: "blocked",
};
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
  colors,
  weights,
  selectedProjectId,
  liftedProjectId,
  highlight,
  dropRing,
  minThickness,
  edges,
  focus,
  shownFocus,
  shadeId,
  ringsFrom,
}: {
  projects: readonly Project[];
  /** Displayed project colours from `resolveProjectColors`. */
  colors: ReadonlyMap<string, ProjectColor>;
  /** Each slice's share of the turn. */
  weights: readonly number[];
  selectedProjectId?: string;
  /** The project whose rim label is being dragged. */
  liftedProjectId?: string;
  /** The cell a moved bubble would land in, in its own sector. */
  highlight: Cell | null;
  /**
   * The ring a moved bubble would land in, tinted all the way round; neutral
   * when it is the item's own ring, so the drop changes no date.
   */
  dropRing?: { band: RadarBand; neutral: boolean; color?: string };
  /** The least thickness, in scene units, a drop highlight is drawn with. */
  minThickness: number;
  edges: number[];
  focus: number;
  shownFocus: number;
  shadeId: string;
  /**
   * The cold start's reveal: each band's outer radius at the start of its
   * ease to `r` (see `coldStartRingsFrom`).
   */
  ringsFrom?: readonly number[];
}) {
  const sectors = projects.length || 1;
  const slice = (sector: number) =>
    pathForCell({
      band: "backlog",
      sector,
      sectors,
      weights,
      radial: { inner: 0, outer: RADAR_RADIUS },
    });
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
            data-ring-from={ringsFrom ? "" : undefined}
            style={
              ringsFrom
                ? ({ "--ring-from": `${ringsFrom[index]}px` } as CSSProperties)
                : undefined
            }
          />
        );
      })}
      {projects.map((project, sector) => {
        const { start } = cellBounds({
          band: "backlog",
          sector,
          sectors,
          weights,
        });
        const edge = polar(start, RADAR_RADIUS);
        const color = projectIdentity(project, colors)?.color;
        return (
          <g key={project.id}>
            {/* Tinted while its label or the slice is hovered. */}
            <path
              className="radar-slice"
              data-sector={sector}
              data-project={color}
              d={slice(sector)}
            />
            {selectedProjectId === project.id && (
              <path
                className="chat-project-sector"
                data-project={color}
                d={slice(sector)}
              />
            )}
            {liftedProjectId === project.id && (
              <path
                className="radar-sector-lifted"
                data-project={color}
                d={slice(sector)}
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
      {dropRing &&
        (() => {
          const { inner, outer } = dropHighlightBounds(
            bandBounds(dropRing.band, edges),
            minThickness,
          );
          // The whole ring: an annulus, or Today's disc.
          const circle = (r: number) =>
            `M ${CENTER.x - r} ${CENTER.y} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0 Z`;
          return (
            <path
              className="radar-drop-ring"
              data-band={dropRing.band}
              data-neutral={dropRing.neutral || undefined}
              data-project={dropRing.neutral ? undefined : dropRing.color}
              fillRule="evenodd"
              d={
                inner > 0 ? `${circle(outer)} ${circle(inner)}` : circle(outer)
              }
            />
          );
        })()}
      {highlight && (
        <path
          d={pathForCell({
            ...highlight,
            radial: dropHighlightBounds(
              highlight.radial ?? bandBounds(highlight.band, edges),
              minThickness,
            ),
          })}
          className="radar-drop-cell"
          data-neutral={dropRing?.neutral || undefined}
          data-project={dropRing?.neutral ? undefined : dropRing?.color}
        />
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
      ) {
        consumeDismissal(event);
        closePopover();
      }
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
    window.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      observer?.disconnect();
      window.removeEventListener("pointerdown", dismiss, true);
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

function cropCanvas(
  canvas: HTMLCanvasElement,
  {
    x,
    y,
    width,
    height,
  }: { x: number; y: number; width: number; height: number },
) {
  const cut = document.createElement("canvas");
  cut.width = width;
  cut.height = height;
  cut
    .getContext("2d")
    ?.drawImage(canvas, x, y, width, height, 0, 0, width, height);
  return cut;
}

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
  // Store it without transparent margins, which would sit before the name.
  const bounds = opaqueBounds(pixels, canvas.width, canvas.height);
  const source =
    bounds && (bounds.width < canvas.width || bounds.height < canvas.height)
      ? cropCanvas(canvas, bounds)
      : canvas;
  const logo = source.toDataURL("image/webp", 0.85);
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
          const field = event.currentTarget;
          const name = field.value.trim();
          if (name && name !== initialName) void update(project.id, { name });
          // Leave the field even if the label to return to has gone.
          field.blur();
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
            aria-pressed={normalizeProjectColor(project.color) === color}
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

type RadarRim = {
  rotate: (angle: number) => void;
  zoom: (zoom: ZoomTransform) => void;
  /** The screen angle a dragged label follows, or null when none is dragged. */
  dragAt: (angle: number | null) => void;
};

/** Reordering projects from their rim labels, while it is available. */
type RimReorder = {
  start: (event: PointerEvent<Element>, id: string) => void;
  move: (event: PointerEvent<Element>) => void;
  end: (event: PointerEvent<Element>, cancel: boolean) => void;
  step: (id: string, step: -1 | 1) => void;
  /** True once for the click that ends a label drag. */
  consumeClick: () => boolean;
};

const RIM_SHIFT_MS = 200;

/** A project's label outside the circle: [badge] Name · count. */
export type RimLabel = {
  name: string;
  count: number;
  badge: { code: string; color?: ProjectColor; logo?: string | null };
  badgeWidth: number;
  /** The whole label, in CSS pixels. */
  width: number;
  /**
   * A phone's compact badge (see `PHONE_RIM`): the chip over its count, just
   * outside the rim, with no name or leader. Its box's height in pixels.
   */
  compactHeight?: number;
};

const angleDelta = (angle: number) =>
  Math.atan2(Math.sin(angle), Math.cos(angle));

function RadarProjectLabels({
  ref,
  initialAngle,
  initialZoom,
  projects,
  weights,
  labels,
  domOrder,
  viewport,
  editingId,
  openEditor,
  liftedId,
  reorder,
  hover,
  overlay,
  ringCounts,
}: {
  ref: Ref<RadarRim>;
  initialAngle: number;
  initialZoom: ZoomTransform;
  /** Projects in sector order, including a drag's preview. */
  projects: readonly Project[];
  /** Each slice's share of the turn, in sector order. */
  weights: readonly number[];
  labels: ReadonlyMap<string, RimLabel>;
  /**
   * The saved order. Labels keep it in the DOM during a drag, so the pressed
   * label keeps its pointer capture, and tab order follows the saved order.
   */
  domOrder: readonly string[];
  viewport: ReturnType<typeof radarViewport>;
  editingId?: string;
  openEditor?: (anchor: Element, id: string) => void;
  liftedId?: string;
  reorder?: RimReorder;
  /** Tints a slice while its label is hovered. */
  hover?: (sector: number | null) => void;
  /** An unmasked layer over the drawing, for tags pinned inside the view. */
  overlay?: SVGSVGElement | null;
  /**
   * Zoomed to a ring, each project's count in that ring, which the tags show
   * instead of the project's total; a project with none there has no tag.
   */
  ringCounts?: ReadonlyMap<string, number>;
}) {
  const [rotation, setRotation] = useState(initialAngle);
  const [zoom, setZoom] = useState(initialZoom);
  const [dragAngle, setDragAngle] = useState<number | null>(null);
  useImperativeHandle(
    ref,
    () => ({ rotate: setRotation, zoom: setZoom, dragAt: setDragAngle }),
    [],
  );
  const scale = viewport.scale * zoom.k;
  const sectors = projects.length;
  const sectorOf = new Map(projects.map(({ id }, sector) => [id, sector]));
  const middles = new Map(
    projects.map(({ id }, sector) => [
      id,
      sliceMiddle(sector, sectors, weights),
    ]),
  );
  const domIndex = new Map(domOrder.map((id, index) => [id, index]));
  const rendered = [...projects].sort(
    (a, b) =>
      (domIndex.get(a.id) ?? Infinity) - (domIndex.get(b.id) ?? Infinity),
  );

  // While a label is dragged, the others ease into their new slices.
  const shown = useRef(new Map<string, number>());
  const shifts = useRef(
    new Map<string, { from: number; started: number; offset: number }>(),
  );
  const frame = useRef(0);
  const [, setTick] = useState(0);
  useLayoutEffect(() => {
    const previous = shown.current;
    shown.current = middles;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!liftedId || motion?.matches) return;
    const started = performance.now();
    for (const [id, middle] of middles) {
      const before = previous.get(id);
      if (id === liftedId || before === undefined) continue;
      const from =
        angleDelta(before - middle) + (shifts.current.get(id)?.offset ?? 0);
      if (Math.abs(from) < 1e-6) continue;
      shifts.current.set(id, { from, started, offset: from });
    }
    if (!shifts.current.size || frame.current) return;
    const step = (time: number) => {
      for (const [id, shift] of shifts.current) {
        const t = Math.min(1, Math.max(0, time - shift.started) / RIM_SHIFT_MS);
        if (t >= 1) shifts.current.delete(id);
        else shift.offset = shift.from * (1 - t) ** 3;
      }
      setTick((tick) => tick + 1);
      frame.current = shifts.current.size ? requestAnimationFrame(step) : 0;
    };
    frame.current = requestAnimationFrame(step);
  });
  useLayoutEffect(() => {
    if (liftedId) return;
    // A drop or cancel lands every label at once.
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    shifts.current.clear();
  }, [liftedId]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const angleOf = (id: string) =>
    liftedId === id && dragAngle !== null
      ? dragAngle
      : middles.get(id)! +
        (shifts.current.get(id)?.offset ?? 0) +
        ((rotation % 360) * Math.PI) / 180;
  /** A tag's count: in the ring zoomed to, else the project's total. */
  const countOf = (id: string) =>
    ringCounts ? (ringCounts.get(id) ?? 0) : labels.get(id)!.count;
  // Zoomed to a ring, a project with nothing in it has no tag: a "· 0" tag
  // only crowds the view's edge. Zoomed out, every project's tag returns.
  const drawn = rendered.filter(
    (project) =>
      labels.has(project.id) &&
      !(sectors === 1 && project.id === INBOX_PROJECT_ID) &&
      !(ringCounts && countOf(project.id) === 0 && liftedId !== project.id),
  );
  /** A tag's width with the count it shows, in CSS pixels. */
  const widthOf = (id: string) => {
    const label = labels.get(id)!;
    if (label.compactHeight !== undefined) return label.badgeWidth;
    const digits = (count: number) => String(count).length;
    return (
      label.width +
      (digits(countOf(id)) - digits(label.count)) * RIM_LABEL.countFont * 0.6
    );
  };
  // Magnified, a label that would leave the view is pinned inside its edge,
  // along its slice's direction, so every slice keeps a whole, readable tag.
  const pins = pinRimLabels(
    drawn.map(({ id }) => ({
      id,
      angle: angleOf(id),
      width: widthOf(id),
    })),
    zoom,
    viewport,
    viewport.scale,
  );

  /**
   * A phone's compact badge, at its slice's middle and
   * centred between Today and the outer rim.
   */
  const compactPlace = (angle: number, width: number) => ({
    x: CENTER.x + Math.cos(angle) * PHONE_BADGE_RADIUS - width / (2 * scale),
    y: CENTER.y + Math.sin(angle) * PHONE_BADGE_RADIUS,
    leader: [] as Point[],
  });
  const tag = (project: Project) => {
    const sector = sectorOf.get(project.id)!;
    const label = labels.get(project.id)!;
    const lifted = liftedId === project.id;
    const middle = angleOf(project.id);
    const pin = pins.get(project.id);
    // A pinned tag has no leader: its opaque tag already sits at its wedge,
    // and a line from the slice read as a stray floating dash.
    const count = countOf(project.id);
    const width = widthOf(project.id);
    const compact = label.compactHeight;
    const place = pin
      ? {
          x: (pin.x - zoom.x) / zoom.k,
          y: (pin.y - zoom.y) / zoom.k,
          leader: [] as Point[],
        }
      : compact !== undefined
        ? compactPlace(middle, width)
        : rimLabelPlace(middle, label.width, scale);
    const canEdit = openEditor && project.id !== INBOX_PROJECT_ID;
    const movable = reorder && project.id !== INBOX_PROJECT_ID;
    const px = 1 / scale;
    const open = (element: Element) => {
      if (canEdit) openEditor(element, project.id);
    };
    const pointer = movable
      ? {
          onPointerDown: (event: PointerEvent<Element>) =>
            reorder.start(event, project.id),
          onPointerMove: reorder.move,
          onPointerUp: (event: PointerEvent<Element>) =>
            reorder.end(event, false),
          onPointerCancel: (event: PointerEvent<Element>) =>
            reorder.end(event, true),
          onLostPointerCapture: (event: PointerEvent<Element>) =>
            reorder.end(event, true),
        }
      : undefined;
    return (
      <g
        key={project.id}
        className="radar-project-rim"
        data-sector={sector}
        data-project={label.badge.color}
        data-lifted={lifted || undefined}
        data-pinned={pin ? true : undefined}
        onPointerEnter={() => hover?.(sector)}
        onPointerLeave={() => hover?.(null)}
      >
        {place.leader.length > 0 && (
          <polyline
            className="radar-project-leader"
            points={place.leader.map(({ x, y }) => `${x},${y}`).join(" ")}
          />
        )}
        <g transform={translate({ x: place.x, y: place.y })}>
          {pin && (
            // An opaque backdrop in the panel's colour: no ring line runs
            // through a pinned tag.
            <rect
              className="radar-project-backdrop"
              x={-RIM_PIN_PAD * px}
              y={-((compact ?? RIM_LABEL.badgeHeight) / 2 + RIM_PIN_PAD) * px}
              width={(width + 2 * RIM_PIN_PAD) * px}
              height={
                ((compact ?? RIM_LABEL.badgeHeight) + 2 * RIM_PIN_PAD) * px
              }
              rx={6 * px}
            />
          )}
          <g
            transform={translate(
              compact !== undefined
                ? {
                    x: (width / 2) * px,
                    y: ((RIM_LABEL.badgeHeight - compact) / 2) * px,
                  }
                : { x: (label.badgeWidth / 2) * px, y: 0 },
            )}
            data-canvas-drag={movable || undefined}
            data-canvas-no-double-zoom={movable || undefined}
            {...pointer}
            onClick={
              movable
                ? (event) => {
                    event.stopPropagation();
                    if (!reorder.consumeClick())
                      open(
                        event.currentTarget.parentElement!.querySelector(
                          "text",
                        )!,
                      );
                  }
                : undefined
            }
          >
            <RadarProjectBadge project={label.badge} scale={scale} rim />
          </g>
          <text
            x={
              compact !== undefined
                ? (width / 2) * px
                : (label.badgeWidth + RIM_LABEL.spacing) * px
            }
            y={
              compact !== undefined
                ? ((compact - PHONE_RIM.countHeight) / 2) * px
                : undefined
            }
            dy="0.35em"
            fontSize={
              (compact !== undefined ? PHONE_RIM.countFont : RIM_LABEL.font) *
              px
            }
            textAnchor={compact !== undefined ? "middle" : undefined}
            data-compact={compact !== undefined || undefined}
            className="radar-project-label"
            fillOpacity={compact !== undefined ? 0 : undefined}
            role={canEdit ? "button" : undefined}
            tabIndex={canEdit ? 0 : undefined}
            aria-label={canEdit ? `Edit ${project.name}` : undefined}
            aria-description={
              movable
                ? "Drag or press Alt+Left or Alt+Right arrow to reorder."
                : undefined
            }
            aria-expanded={canEdit ? editingId === project.id : undefined}
            data-project-label={project.id}
            data-canvas-drag={canEdit || movable || undefined}
            data-canvas-no-double-zoom
            {...pointer}
            onClick={
              canEdit || movable
                ? (event) => {
                    event.stopPropagation();
                    if (movable && reorder.consumeClick()) return;
                    open(event.currentTarget);
                  }
                : undefined
            }
            onKeyDown={
              canEdit || movable
                ? (event) => {
                    if (
                      movable &&
                      event.altKey &&
                      !event.ctrlKey &&
                      !event.metaKey &&
                      !event.shiftKey &&
                      (event.key === "ArrowLeft" || event.key === "ArrowRight")
                    ) {
                      event.preventDefault();
                      reorder.step(
                        project.id,
                        event.key === "ArrowLeft" ? -1 : 1,
                      );
                      return;
                    }
                    if (
                      canEdit &&
                      (event.key === "Enter" || event.key === " ")
                    ) {
                      event.preventDefault();
                      open(event.currentTarget);
                    }
                  }
                : undefined
            }
          >
            {compact !== undefined ? (
              <tspan className="radar-project-count">{count}</tspan>
            ) : (
              <>
                <tspan className="radar-project-name">{label.name}</tspan>
                <tspan
                  className="radar-project-count"
                  dx={RIM_LABEL.spacing * px}
                  fontSize={RIM_LABEL.countFont * px}
                >
                  {`· ${count}`}
                </tspan>
              </>
            )}
            <title>{project.name}</title>
          </text>
        </g>
      </g>
    );
  };
  const transform = zoom.k > 1 ? String(zoom) : undefined;
  // Pinned tags go on the overlay, clear of the globe's magnified edge fade,
  // so a tag pinned near the edge is never faded.
  // Once any tag is pinned, every tag goes there, so one left in place near
  // the edge is not faded either.
  const onOverlay = overlay && pins.size > 0 ? drawn : [];
  return (
    <>
      <g className="radar-project-labels" transform={transform}>
        {drawn.filter((project) => !onOverlay.includes(project)).map(tag)}
      </g>
      {overlay &&
        onOverlay.length > 0 &&
        createPortal(
          <g className="radar-project-labels" data-pinned transform={transform}>
            {onOverlay.map(tag)}
          </g>,
          overlay,
        )}
    </>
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

/** Splits a hint into two lines at the space nearest its middle. */
export function splitHint(text: string): string[] {
  const middle = text.length / 2;
  let best = -1;
  for (let index = 0; index < text.length; index++)
    if (
      text[index] === " " &&
      (best < 0 || Math.abs(index - middle) < Math.abs(best - middle))
    )
      best = index;
  return best < 0 ? [text] : [text.slice(0, best), text.slice(best + 1)];
}

type CrossDrop = {
  drop: NonNullable<ReturnType<typeof radarDrop>>;
  name: string;
  left: number;
  top: number;
};
type DropRegistry = Map<
  HTMLElement,
  (
    event: PointerEvent<SVGSVGElement>,
    item: CanvasItem,
    band: RadarBand,
  ) => CrossDrop | undefined
>;

export function RadarLens(props: RadarLensProps) {
  const [width, setWidth] = useState(() => window.innerWidth);
  const wide = width >= 1800;
  const [paneStates, setPaneStates] = useState<
    Record<string, { band: string; today: boolean }>
  >({});
  const [sharedAction, setSharedAction] = useState<{
    name: string;
    id: number;
  } | null>(null);
  const [split, setSplit] = useState(() => {
    try {
      return localStorage.getItem("heed.split") === "true";
    } catch {
      return false;
    }
  });
  const [lens, setLens] = useState<string | null>(null);
  const [targets] = useState<DropRegistry>(() => new Map());
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const enabled =
    wide &&
    !props.loading &&
    !props.goalId &&
    !props.dependencyPick &&
    !props.emptyHint;
  const { projects, filtered, items, now, timezone } = props;
  const groups = useMemo(
    () =>
      enabled && split
        ? splitGroups({
            projects,
            filtered,
            items,
            now,
            timezone,
            maxGroups: width >= 2560 ? 4 : 2,
          })
        : [],
    [enabled, split, projects, filtered, items, now, timezone, width],
  );
  useEffect(() => {
    if (groups.length < 2) return;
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
      const name = ["0", "Home"].includes(event.key)
        ? "Reset"
        : ["-", "−"].includes(event.key)
          ? "−"
          : "+";
      setSharedAction((a) => ({ name, id: (a?.id ?? 0) + 1 }));
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [groups.length]);
  const requestedProject = props.radarZoom?.projectId;
  const requestedGroup =
    requestedProject &&
    groups.find((group) => group.projectIds.has(requestedProject));
  const focused = groups.length > 1 && groups.find((g) => g.key === lens);
  useEffect(() => {
    if (focused && requestedGroup && requestedGroup.key !== focused.key)
      setLens(requestedGroup.key);
  }, [focused, requestedGroup]);
  useEffect(() => {
    if (!focused) return;
    function leave(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        (event.target instanceof Element &&
          event.target.closest(
            "input,textarea,select,dialog,[contenteditable=true],[role=dialog]",
          ))
      )
        return;
      event.preventDefault();
      setLens(null);
    }
    window.addEventListener("keydown", leave);
    return () => window.removeEventListener("keydown", leave);
  }, [focused]);
  const toggle = enabled && (
    <>
      {split && groups.length < 2 && (
        <span className="split-hint">
          {props.projects.some((p) => p.area)
            ? "Split needs at least 2 active groups"
            : "Split needs at least 2 projects"}
        </span>
      )}
      <div className="radar-zoom-controls split-toggle">
        <button
          type="button"
          className="radar-today-toggle"
          aria-pressed={split}
          onClick={() => {
            setLens(null);
            setSplit(!split);
            try {
              localStorage.setItem("heed.split", String(!split));
            } catch {
              /* Storage is optional. */
            }
          }}
        >
          Split
        </button>
      </div>
    </>
  );
  if (groups.length < 2) return <RadarPane {...props} toggle={toggle} />;
  const shown = focused ? [focused] : groups;
  return (
    <div className="split-host">
      <div className="split-grid" data-count={shown.length}>
        {shown.map((group) => (
          <section
            key={group.key}
            className="split-panel"
            aria-label={group.name}
            style={
              { "--split-scale": focused ? 1 : group.scale } as CSSProperties
            }
          >
            <header>
              <button
                type="button"
                className="subtle"
                aria-pressed={Boolean(focused)}
                onClick={() => setLens(focused ? null : group.key)}
              >
                {focused ? "← " : ""}
                {group.name}
              </button>
              <span>
                {group.needs > 0 && " · " + group.needs + " need you"} ·{" "}
                {group.today} today
              </span>
            </header>
            {group.key.startsWith("area:") && (
              <div className="split-project-names">
                {projects
                  .filter((p) => group.projectIds.has(p.id))
                  .map((p) => p.name)
                  .join(" · ")}
              </div>
            )}
            <RadarPane
              {...props}
              tree={props.tree.filter((row) =>
                group.projectIds.has(row.item.project_id),
              )}
              groupIds={group.projectIds}
              radarZoom={
                requestedGroup && requestedGroup.key !== group.key
                  ? undefined
                  : props.radarZoom
              }
              targets={focused ? undefined : targets}
              sharedAction={sharedAction}
              onSplitState={(state) =>
                setPaneStates((old) =>
                  old[group.key]?.band === state.band &&
                  old[group.key]?.today === state.today
                    ? old
                    : { ...old, [group.key]: state },
                )
              }
            />
          </section>
        ))}
      </div>
      <div className="split-controls">
        <div
          className="radar-zoom-controls"
          role="group"
          aria-label="All radars"
        >
          {["Today", "This week", "Later", "Backlog", "−", "Reset", "+"].map(
            (name) => (
              <button
                type="button"
                key={name}
                aria-pressed={
                  ["Today", "This week", "Later", "Backlog"].includes(name)
                    ? shown.every((g) =>
                        name === "Today"
                          ? paneStates[g.key]?.today
                          : paneStates[g.key]?.band ===
                            {
                              "This week": "this-week",
                              Later: "later",
                              Backlog: "backlog",
                            }[name],
                      )
                      ? true
                      : shown.some((g) =>
                            name === "Today"
                              ? paneStates[g.key]?.today
                              : paneStates[g.key]?.band ===
                                {
                                  "This week": "this-week",
                                  Later: "later",
                                  Backlog: "backlog",
                                }[name],
                          )
                        ? "mixed"
                        : false
                    : undefined
                }
                aria-label={
                  name === "−"
                    ? "Zoom all radars out"
                    : name === "+"
                      ? "Zoom all radars in"
                      : name === "Reset"
                        ? "Reset all radars"
                        : name
                }
                onClick={() =>
                  setSharedAction((a) => ({
                    name:
                      name === "Today"
                        ? shown.every((g) => paneStates[g.key]?.today)
                          ? "Today off"
                          : "Today on"
                        : name,
                    id: (a?.id ?? 0) + 1,
                  }))
                }
              >
                {name}
              </button>
            ),
          )}
        </div>
        {toggle}
        {document.fullscreenEnabled && <FullScreenButton />}
      </div>
    </div>
  );
}

function RadarPane({
  sharedAction,
  onSplitState,
  toggle,
  groupIds,
  targets,
  radarHidden,
  tree,
  projects: allProjects,
  projectDirectory = allProjects,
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
  emptyProjectIds,
  select,
  editTitle,
  radarZoom,
  radarZoomApplied,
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
  toasts,
  dimmedIds,
  highlightedId = null,
  replyIds,
  upNextIds,
  emptyHint,
  loading = false,
  loadingStatus,
}: RadarLensProps & {
  toggle?: ReactNode;
  onSplitState?: (state: { band: string; today: boolean }) => void;
  sharedAction?: { name: string; id: number } | null;
  groupIds?: ReadonlySet<string>;
  targets?: DropRegistry;
}) {
  // Auto and earlier-palette colours resolve against every project.
  const projectColors = useProjectColors(projectDirectory);
  // A phone draws compact project badges, and a bubble drags only after a
  // long-press (see `phoneLayout` and `useCanvasDrag`).
  const phone = usePhone();
  // Keep the project tint even when the bubble has no badge.
  const identities = useMemo(
    () =>
      new Map(
        allProjects
          .filter(({ id }) => id !== INBOX_PROJECT_ID)
          .map((project) => [
            project.id,
            { ...projectIdentity(project, projectColors)!, logo: project.logo },
          ]),
      ),
    [allProjects, projectColors],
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
  const clearPreview = useCallback(() => {
    setPreview(null);
    setFocusPaused(false);
    setFinishTarget(null);
    setCrumbTarget(null);
  }, []);
  const cancelled = useCallback(
    () => toasts.show({ text: "Move cancelled.", brief: true }),
    [toasts],
  );
  const drag = useCanvasDrag<Gesture>(clearPreview, cancelled, { phone });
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

  function saveDependency(
    edge: Dependency,
    action: "add" | "remove",
    onError?: () => void,
  ) {
    void save(
      { type: "SET_DEPENDENCY", input: { ...edge, action } },
      { callerReportsError: true },
    ).catch((error: Error) => {
      onError?.();
      toasts.show({ text: error.message });
    });
  }

  function pickDependency(item: CanvasItem) {
    if (!dependencyPick || !isOpen(item) || excluded?.has(item.id)) return;
    const { sourceId, direction } = dependencyPick;
    const edge =
      direction === "needs"
        ? { item_id: sourceId, blocked_by_id: item.id }
        : { item_id: item.id, blocked_by_id: sourceId };
    const linked = toasts.show({
      text: "Linked ·",
      key: "linked",
      undo: () => saveDependency(edge, "remove"),
    });
    saveDependency(edge, "add", () => toasts.dismiss(linked));
  }
  const [tooltip, setTooltip] = useState<{ id: string; text: string } | null>(
    null,
  );
  const showTooltip = useCallback((id: string, text: string | null) => {
    setTooltip((current) =>
      text ? { id, text } : current?.id === id ? null : current,
    );
  }, []);
  // The zoom and rotation the bubbles are laid out for. During a gesture only
  // the layer's transform changes; this follows when the gesture settles.
  const [view, setView] = useState<{
    zoom: ZoomTransform;
    rotation: number;
    anchor: Point | null;
  }>({ zoom: zoomIdentity, rotation: 0, anchor: null });
  const { zoom } = view;
  const liveScale = useRef(1);
  const liveZoom = useRef<() => ZoomTransform>(() => zoomIdentity);
  // Where on screen the last zoom was aimed; null for the middle of the view.
  const zoomAnchor = useRef<Point | null>(null);
  // The cell zoomed to by double-click or command, refitted on resize until
  // the person zooms or pans.
  const [cellTarget, setCellTarget] = useState<{
    project: string;
    band: RadarBand;
    near?: Point;
    /** Counts requests, so asking again fits again. */
    request: number;
  } | null>(null);
  const [focus, setFocus] = useState(0);
  const [layoutFocus, setLayoutFocus] = useState(0);
  const [focusPaused, setFocusPaused] = useState(false);
  const shownFocus = useRef(0);
  const shadeId = useId();
  // The key toggle belongs to narrow desktop containers.
  const keyId = useId();
  const [keyOpen, setKeyOpen] = useState(false);
  const chart = useRef<HTMLDivElement>(null);
  const scene = useRef<SVGGElement>(null);
  const ringLabels = useRef<SVGGElement>(null);
  const bandHint = useRef<HTMLDivElement>(null);
  const bandControls = useRef<HTMLDivElement>(null);
  const rim = useRef<RadarRim>(null);
  const [rimOverlay, setRimOverlay] = useState<SVGSVGElement | null>(null);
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
  const [{ width, height, measured: sized, scale: displayScale }, setSize] =
    useState({
      scale: 1,
      width: WIDTH,
      height: HEIGHT,
      // Until the chart is measured, the default size is only a guess.
      measured: false,
    });
  useLayoutEffect(() => {
    const element = chart.current;
    if (!element) return;
    // Measured before the first paint, so the rings are never drawn at the
    // default size first and then grow once the observer reports.
    const style = getComputedStyle(element);
    const measured = {
      width:
        element.clientWidth -
        (parseFloat(style.paddingLeft) || 0) -
        (parseFloat(style.paddingRight) || 0),
      height:
        element.clientHeight -
        (parseFloat(style.paddingTop) || 0) -
        (parseFloat(style.paddingBottom) || 0),
    };
    // Express the chart in logical pixels: SVG scales text, bubbles, badges
    // and their reserved clearances together, including hit targets.
    function measure({ width, height }: ChartSize) {
      if (width <= 0 || height <= 0) return;
      const scale = Math.min(
        1.2,
        1 + Math.max(0, window.innerWidth - 1600) / 4800,
      );
      setSize({
        width: width / scale,
        height: height / scale,
        scale,
        measured: true,
      });
    }
    measure(measured);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      measure(entry.contentRect);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [radarHidden]);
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
  // An empty project takes no slice: the others share the circle, and the
  // rotation snaps to their boundaries.
  const savedProjects = useMemo(
    () =>
      allProjects.filter(
        ({ id, hidden }) =>
          hidden === 0 &&
          !emptyProjectIds?.has(id) &&
          (!groupIds || groupIds.has(id)),
      ),
    [allProjects, emptyProjectIds, groupIds],
  );
  const savedIds = useMemo(
    () => savedProjects.map(({ id }) => id),
    [savedProjects],
  );
  // A project whose rim label is being dragged, and the sector it would take.
  const [rimDrag, setRimDrag] = useState<{
    id: string;
    sector: number;
  } | null>(null);
  const rimPress = useRef<{
    id: string;
    pointerId: number;
    x: number;
    y: number;
    touch: boolean;
    active: boolean;
    sector: number;
    element: Element;
    hold?: ReturnType<typeof setTimeout>;
  } | null>(null);
  const rimClick = useRef(false);
  // The order a drag showed before it was saved, so saving it turns nothing.
  const droppedOrder = useRef<readonly string[] | null>(null);
  const refocusLabel = useRef<string | null>(null);
  const [rimAnnouncement, setRimAnnouncement] = useState("");
  // Sectors follow a drag's preview, so bubbles move with their sectors.
  const projects = useMemo(
    () =>
      rimDrag
        ? previewProjectOrder(savedProjects, rimDrag.id, rimDrag.sector)
        : savedProjects,
    [savedProjects, rimDrag],
  );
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
  const inGoal = Boolean(goal);
  const entries = goal?.children ?? roots;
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
  const measureLabel = useRadarLabelMeasure();

  /**
   * The band in focus once a turn settles. Its labels take Today's full
   * treatment, and every other band's the compact one.
   */
  const focusedBand = RADAR_BANDS[layoutFocus];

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
  /**
   * What a full label shows under the title: ready, progress and time, less
   * the token drawn inside the bubble (see `bubbleToken`).
   */
  const subLine = useCallback(
    (item: CanvasItem, inside = false) =>
      radarSubLine(item, timeFormatter, {
        ready: readyIds.has(item.id),
        inside,
      }),
    [timeFormatter, readyIds],
  );
  // Fix the title budget on first measurement, not during a resize: a new
  // set of variants would invalidate a live packing and move its bubbles.
  const [budget, setBudget] = useState<number>();
  if (sized && budget === undefined) setBudget(displayScale);
  // Each item with its labels measured, in its cell; the slices' weights
  // come after, since they make room for these labels (see `sliceNeeds`).
  const labelled = useMemo(
    () =>
      entries
        .flatMap(({ item }) => {
          const sector = projectIds.indexOf(item.project_id);
          if (sector === -1) return [];
          const band = bandById.get(item.id)!;
          const measure = measureLabel ?? labelWidth;
          // On sparse phones offer the whole title before shorter cuts.
          const compact = phone && entries.length > 6;
          const title = compact
            ? phoneLabelTitle(listTitle(item))
            : listTitle(item);
          // The focused band's and Today's labels are full, the others'
          // compact (see `hasFullLabels`).
          const full = hasFullLabels(band, focusedBand);
          const rollup =
            item.progress.total > 0 ? rollUpBadge(item, allItems, now) : null;
          const state = stateBadge(item, itemRing(item, now), rollup, now);
          // A token inside the bubble leaves the sub-line. Where the packer
          // makes the bubble too small to hold it, the token comes back to
          // the sub-line, so the packer sizes that label with the line too.
          const token = goal || phone ? null : bubbleToken(item, timeFormatter);
          const variants = (sub?: string) =>
            phone && band === "today"
              ? phoneTodayLabels(
                  listTitle(item),
                  sub,
                  measure,
                  budget,
                  !compact,
                )
              : itemLabelVariants(
                  title,
                  full ? "today" : "outer",
                  sub,
                  measure,
                  budget,
                );
          const texts = goal
            ? undefined
            : phone && state === "needs"
              ? {
                  ...phoneTodayLabels(
                    listTitle(item),
                    undefined,
                    measure,
                    budget,
                  ),
                  full: itemLabelText(
                    measure(listTitle(item).split(/\s+/)[0], 12) > 114
                      ? phoneLabelTitle(listTitle(item))
                      : listTitle(item),
                    "today",
                    undefined,
                    measure,
                    1,
                    118,
                  ),
                }
              : variants(full ? subLine(item, token !== null) : undefined);
          // Compact outer labels have no sub-line, so a token outside an
          // outer bubble leaves them as they are.
          const fallbackSub = full && token ? subLine(item, false) : undefined;
          const fallback =
            full && texts && token && fallbackSub !== subLine(item, true)
              ? variants(fallbackSub)
              : texts;
          const sizes = (variants: typeof texts) =>
            variants &&
            Object.fromEntries(
              Object.entries(variants).map(([variant, text]) => [
                variant,
                { width: text.width, height: text.height },
              ]),
            );
          return [
            {
              item,
              id: item.id,
              priority: item.priority,
              position: readRadarPosition(item.layout_pos, item.id, layoutKey),
              cell: { band, sector },
              texts,
              fallback,
              // A variant too short to read is left out (see
              // `itemLabelVariants`). A dot with no label that fits keeps
              // its dot, named by its accessible name and tooltip, and never
              // counts in "+N".
              label: sizes(texts),
              ...(token &&
                fallback !== texts && {
                  token: {
                    radius: bubbleTokenRadius(
                      token.text,
                      itemShape(readTags(item.tags), tagShapes),
                      state !== null,
                    ),
                    label: sizes(fallback),
                  },
                }),
              badge: state !== null,
              // Whose labels a crowded slice keeps first.
              attention:
                state === "needs"
                  ? 3
                  : !phone && upNextIds?.has(item.id)
                    ? 2
                    : state === "working"
                      ? 1
                      : 0,
            },
          ];
        })
        .sort((a, b) => a.id.localeCompare(b.id)),
    [
      entries,
      projectIds,
      layoutKey,
      bandById,
      goal,
      focusedBand,
      measureLabel,
      subLine,
      allItems,
      dependencies,
      now,
      timeFormatter,
      tagShapes,
      phone,
      budget,
      upNextIds,
    ],
  );
  // The size the overview is packed at. A resize within `holdsLayout` (a
  // reply opening under the radar, say) only scales the drawing, so no bubble
  // changes place; the overview is packed at the chart's own size again when
  // what it shows changes or the chart changes size by more than that.
  const membership = useMemo(
    () => JSON.stringify(labelled.map(({ id }) => id)),
    [labelled],
  );
  const [fit, setFit] = useState({ width, height, sized, membership });
  if (
    fit.membership !== membership ||
    fit.sized !== sized ||
    !holdsLayout(fit, { width, height })
  )
    setFit({ width, height, sized, membership });
  const fitSize = useMemo(
    () => ({ width: fit.width, height: fit.height }),
    [fit.width, fit.height],
  );
  const chartSize = useMemo(() => ({ width, height }), [width, height]);
  // The overview's shape: bands without items shrink to a strip, nearly empty
  // ones part way (see `radarBandShares`), and each project's slice widens
  // with its Today load. One digit a band: its items, up to a full band.
  const usedKey = useMemo(() => {
    const used = RADAR_BANDS.map(() => 0);
    for (const { item } of roots) {
      const band = bandById.get(item.id);
      if (band && projectIds.includes(item.project_id))
        used[RADAR_BANDS.indexOf(band)]++;
    }
    return used.map((count) => Math.min(count, RADAR_FULL_BAND_ITEMS)).join("");
  }, [roots, bandById, projectIds]);
  const usedBands = useMemo(() => [...usedKey].map(Number), [usedKey]);
  // Each project's Today load, or "e" when it has no items in the overview.
  const loadKey = (order: readonly Project[]) =>
    order
      .map(({ id }) => {
        const own = roots.filter(({ item }) => item.project_id === id);
        return own.length
          ? own.filter(({ item }) => bandById.get(item.id) === "today").length
          : "e";
      })
      .join(",");
  const weightsFrom = (key: string) =>
    key
      ? key
          .split(",")
          .map((count) =>
            count === "e" ? EMPTY_SLICE_WEIGHT : sliceWeight(Number(count)),
          )
      : [];
  const weightsKey = loadKey(projects);
  const savedWeightsKey = loadKey(savedProjects);
  // The slices' weights by load alone, before any slice reserves room for its
  // Today labels (see `sliceNeeds`).
  const loadWeights = useMemo(() => weightsFrom(weightsKey), [weightsKey]);
  const savedLoadWeights = useMemo(
    () => weightsFrom(savedWeightsKey),
    [savedWeightsKey],
  );
  // The resting angle, which labels and the frame are laid out for.
  const [restAngle, setRestAngle] = useState(0);

  const projectCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { item } of roots)
      counts.set(item.project_id, (counts.get(item.project_id) ?? 0) + 1);
    return counts;
  }, [roots]);
  const hasRimLabels =
    !goal &&
    (projects.length > 1 ||
      (projects[0] && projects[0].id !== INBOX_PROJECT_ID));
  /** The project labels on the rim, for slices of these weights. */
  const rimLabelsFor = useCallback(
    (sliceWeights: readonly number[], size: ChartSize) => {
      const measure = measureLabel ?? labelWidth;
      const turn = (restAngle * Math.PI) / 180;
      const parts = savedProjects.map((project, sector) => {
        const identity = projectIdentity(project, projectColors);
        const badge =
          project.id === INBOX_PROJECT_ID || !identity
            ? { code: "IN" }
            : {
                code: identity.code,
                color: identity.color,
                logo: project.logo,
              };
        const badgeWidth = rimBadgeWidth(badge.code, badge.logo);
        const count = projectCounts.get(project.id) ?? 0;
        const countWidth = `· ${count}`.length * RIM_LABEL.countFont * 0.6;
        return {
          project,
          badge,
          badgeWidth,
          count,
          countWidth,
          angle: sliceMiddle(sector, savedProjects.length, sliceWeights) + turn,
          fixed: badgeWidth + 2 * RIM_LABEL.spacing + countWidth,
        };
      });
      // Only drawn labels take room; a lone Inbox has none.
      const drawn = parts.filter(
        ({ project }) =>
          !(savedProjects.length === 1 && project.id === INBOX_PROJECT_ID),
      );
      const names =
        hasRimLabels && !phone
          ? fitRimNames(
              size.width,
              size.height,
              drawn.map(({ angle, fixed, project }) => ({
                angle,
                fixed,
                name: project.name,
              })),
              measure,
            )
          : [];
      const fitted = new Map(
        drawn.map(({ project }, index) => [project.id, names[index]]),
      );
      return new Map(
        parts.map(
          ({
            project,
            badge,
            badgeWidth,
            count,
            countWidth,
          }): [string, RimLabel] => {
            // Phone badges are centred on the same rim, without counts.
            if (phone || groupIds) {
              return [
                project.id,
                {
                  name: "",
                  count,
                  badge,
                  badgeWidth,
                  width: badgeWidth,
                  compactHeight: RIM_LABEL.badgeHeight,
                },
              ];
            }
            const name =
              fitted.get(project.id) ??
              clipRimName(project.name, RIM_LABEL.nameWidth, measure);
            return [
              project.id,
              {
                name,
                count,
                badge,
                badgeWidth,
                width: Math.ceil(
                  badgeWidth +
                    RIM_LABEL.spacing +
                    measure(name, RIM_LABEL.font) +
                    RIM_LABEL.spacing +
                    countWidth,
                ),
              },
            ];
          },
        ),
      );
    },
    [
      savedProjects,
      projectColors,
      projectCounts,
      measureLabel,
      restAngle,
      hasRimLabels,
      phone,
      groupIds,
    ],
  );
  /** The view that fits the globe and these rim labels on its slices. */
  const viewportFor = useCallback(
    (
      sliceWeights: readonly number[],
      labels: Map<string, RimLabel>,
      { width, height }: ChartSize,
    ) => {
      const turn = (restAngle * Math.PI) / 180;
      const drawnAngles = savedProjects.flatMap(({ id }, sector) => {
        const label = labels.get(id);
        if (!label || (savedProjects.length === 1 && id === INBOX_PROJECT_ID))
          return [];
        return [
          {
            label,
            angle:
              sliceMiddle(sector, savedProjects.length, sliceWeights) + turn,
          },
        ];
      });
      // Phone badges sit inside the outer ring; reserve only an edge inset.
      if (phone && !inGoal) return phoneRadarViewport(width, height);
      if (groupIds && !inGoal) {
        const scale =
          Math.max(1, Math.min(width, height) - 32) / (2 * RADAR_RADIUS);
        return {
          scale,
          x: CENTER.x - width / (2 * scale),
          y: CENTER.y - height / (2 * scale),
          width: width / scale,
          height: height / scale,
        };
      }
      const wide = !inGoal && wideRadarViewport(width, height);
      if (wide) return wide;
      // Loading, the globe is drawn at the size it will most likely have
      // once project tags arrive, so it does not shrink when they do.
      if (!hasRimLabels)
        return loading && !inGoal
          ? radarRimViewport(width, height, LOADING_RIM_LABELS)
          : radarViewport(width, height, inGoal);
      return radarRimViewport(
        width,
        height,
        drawnAngles.map(({ angle, label }) => ({ angle, width: label.width })),
      );
    },
    [hasRimLabels, loading, inGoal, restAngle, savedProjects, phone, groupIds],
  );
  // The view by load alone tells how large Today is on screen, and so how
  // much of the circle each slice needs for its Today bubbles and labels.
  // Both at the size the overview is packed at (see `fit`).
  const loadRimLabels = useMemo(
    () => rimLabelsFor(savedLoadWeights, fitSize),
    [rimLabelsFor, savedLoadWeights, fitSize],
  );
  const loadViewport = useMemo(
    () => viewportFor(savedLoadWeights, loadRimLabels, fitSize),
    [viewportFor, savedLoadWeights, loadRimLabels, fitSize],
  );
  /**
   * The angle each project's slice needs (see `overviewSliceNeed`), on the
   * view by load alone, the Today pill in the slice at twelve o'clock.
   */
  const sliceNeeds = useMemo(() => {
    const needs = new Map<string, { one: number; all: number }>();
    if (goal) return needs;
    const scale = loadViewport.scale;
    const screenRadius = RADAR_RADIUS * scale;
    const bounds = phone
      ? PHONE_EDGES
      : radarBoundaries(
          0,
          usedBands,
          usedBandFloor(screenRadius),
          todayDiscFloor(screenRadius),
        );
    const tiers = bandRankedTiers(labelled);
    const turn = (restAngle * Math.PI) / 180;
    const top =
      savedProjects[
        sectorAt(-Math.PI / 2 - turn, savedProjects.length, savedLoadWeights)
          .sector
      ]?.id;
    for (const project of savedProjects) {
      const own = labelled.filter(({ item }) => item.project_id === project.id);
      if (own.length)
        needs.set(
          project.id,
          overviewSliceNeed(own, tiers, scale, bounds, project.id === top),
        );
    }
    return needs;
  }, [
    goal,
    phone,
    loadViewport,
    usedBands,
    labelled,
    restAngle,
    savedProjects,
    savedLoadWeights,
  ]);
  /** The slices' weights in an order (see `reservedSliceWeights`). */
  const reserve = useCallback(
    (order: readonly Project[], loads: readonly number[]) =>
      reservedSliceWeights(
        loads,
        order.map(({ id }) => sliceNeeds.get(id) ?? { one: 0, all: 0 }),
      ),
    [sliceNeeds],
  );
  const freshWeights = useMemo(
    () => reserve(projects, loadWeights),
    [reserve, projects, loadWeights],
  );
  const freshSavedWeights = useMemo(
    () => reserve(savedProjects, savedLoadWeights),
    [reserve, savedProjects, savedLoadWeights],
  );
  // Moving an existing item must not rotate every slice or change the
  // radius of every other ring. Size the shared grid on entry, membership
  // changes and navigation; reuse it for edits inside the same overview.
  const gridKey = JSON.stringify([
    layoutKey,
    projectIds,
    savedIds,
    membership,
    fitSize,
    restAngle,
    focusedBand,
    phone,
    Boolean(measureLabel),
  ]);
  const freshGrid = {
    key: gridKey,
    weights: freshWeights,
    savedWeights: freshSavedWeights,
    bands: usedBands,
  };
  const [frameGrid, setFrameGrid] = useState(freshGrid);
  if (frameGrid.key !== gridKey) setFrameGrid(freshGrid);
  const { weights, savedWeights, bands } =
    frameGrid.key === gridKey ? frameGrid : freshGrid;
  // The rim labels and view as drawn, at the chart's own size.
  const sameSize = fitSize.width === width && fitSize.height === height;
  const rimLabels = useMemo(
    () =>
      savedWeights === savedLoadWeights && sameSize
        ? loadRimLabels
        : rimLabelsFor(savedWeights, chartSize),
    [
      savedWeights,
      savedLoadWeights,
      sameSize,
      loadRimLabels,
      rimLabelsFor,
      chartSize,
    ],
  );
  const viewport = useMemo(
    () =>
      savedWeights === savedLoadWeights && sameSize
        ? loadViewport
        : viewportFor(savedWeights, rimLabels, chartSize),
    [
      savedWeights,
      savedLoadWeights,
      sameSize,
      loadViewport,
      viewportFor,
      rimLabels,
      chartSize,
    ],
  );
  /**
   * The overview's scale at the size it is packed at: the drawing's own,
   * unless a resize within `holdsLayout` only scales the drawing.
   */
  const layoutScale = useMemo(
    () =>
      sameSize
        ? viewport.scale
        : viewportFor(
            savedWeights,
            rimLabelsFor(savedWeights, fitSize),
            fitSize,
          ).scale,
    [sameSize, viewport, viewportFor, savedWeights, rimLabelsFor, fitSize],
  );
  // Rotation steps rest on the saved order's slices, so a label drag's
  // preview never turns the globe.
  const grid = useMemo(() => rotationGrid(savedWeights), [savedWeights]);
  /** A cell of the overview's slices. */
  const sliceCell = useCallback(
    (cell: Omit<Cell, "sectors" | "weights">): Cell => ({
      ...cell,
      sectors: projects.length,
      weights,
    }),
    [projects.length, weights],
  );
  const cellAt = (point: Point, bounds: readonly number[]) =>
    targetCell(point, projects.length, bounds, weights);
  const setup = useMemo(
    () => labelled.map((entry) => ({ ...entry, cell: sliceCell(entry.cell) })),
    [labelled, sliceCell],
  );
  // Labels and bubble chrome are sized at the scale the overview was packed
  // at, so a resize within `holdsLayout` scales the whole picture, labels
  // included, and nothing it packed apart can touch.
  const labelScale = layoutScale * zoom.k;
  /** The radar's radius on screen at 1×, which the bubble tiers scale with. */
  const radarPx = RADAR_RADIUS * layoutScale;
  // A band with items keeps room on screen for its bubbles and labels.
  const bandFloor = usedBandFloor(radarPx);
  // A Today disc squeezed by another focus keeps room beside its tag.
  const todayFloor = todayDiscFloor(radarPx);
  // Loading, the rings take the shape a typical workspace has (Today full,
  // a few items further out), so they move only a little on the reveal.
  const shapeBands = loading && !goal ? COLD_START_LOADING_BANDS : bands;
  const boundsFor = useCallback(
    (value: number) =>
      phone && !goal && value === 0
        ? PHONE_EDGES
        : radarBoundaries(value, shapeBands, bandFloor, todayFloor),
    [phone, goal, shapeBands, bandFloor, todayFloor],
  );
  const baseEdges = useMemo(() => boundsFor(0), [boundsFor]);
  const edges = useMemo(() => boundsFor(layoutFocus), [boundsFor, layoutFocus]);

  const showProjectBadges =
    goal && new Set(setup.map(({ item }) => item.project_id)).size > 1;
  // One stable key per sector: no dependency on another project's ordering,
  // membership within a ring, or persisted drag coordinates.
  const sectorKeys = useMemo(() => {
    const keys = projectIds.map(() => [] as unknown[]);
    for (const {
      id,
      cell,
      priority,
      position,
      label,
      token,
      badge,
      attention,
    } of setup) {
      keys[cell.sector]?.push([
        id,
        cell.band,
        priority,
        position,
        label,
        token,
        badge,
        attention,
      ]);
    }
    return keys.map((entries) => JSON.stringify(entries));
  }, [projectIds, setup]);
  const signature = useMemo(
    () =>
      JSON.stringify(
        goal
          ? [layoutKey, projectIds, phone, setup.map((entry) => entry.id)]
          : [gridKey, layoutScale, weights, baseEdges, edges, sectorKeys],
      ),
    [
      goal,
      layoutKey,
      projectIds,
      phone,
      setup,
      gridKey,
      layoutScale,
      weights,
      baseEdges,
      edges,
      sectorKeys,
    ],
  );
  // Packed for the settled focus, so the focused band gets the full labels
  // and the room they need, whichever band it is.
  const packing = useMemo(
    () => ({
      edges,
      base: baseEdges,
      rotation: restAngle,
      focus: focusedBand,
      keepBubbles: phone,
    }),
    [edges, baseEdges, restAngle, focusedBand, phone],
  );
  const buildLayout = (previous?: {
    gridKey: string;
    sectorKeys: string[];
    radar?: ReturnType<typeof layoutRadar>;
    scale: number;
    focus: RadarBand;
    rotation: number;
    cells: ReadonlyMap<string, { position: Position; cell: string }>;
  }) => {
    // Packed again at another size, for the same focus and turn: each bubble
    // starts where it was, so none trades places (see `seedFromPacking`).
    const seeded =
      !goal &&
      previous &&
      previous.scale !== layoutScale &&
      previous.focus === focusedBand &&
      previous.rotation === restAngle
        ? seedFromPacking(setup, previous.cells)
        : setup;
    const last = previous?.radar;
    const ids = new Set<string>();
    if (
      !goal &&
      last &&
      previous.gridKey === gridKey &&
      previous.scale === layoutScale
    ) {
      for (const { id, cell } of setup) {
        if (
          previous.sectorKeys[cell.sector] === sectorKeys[cell.sector] &&
          !last.more.has(cell.sector) &&
          last.placements.has(id)
        )
          ids.add(id);
      }
    }
    const radar = goal
      ? undefined
      : phone && focusedBand === "today"
        ? phoneLayout(seeded, layoutScale, restAngle)
        : layoutRadar(seeded, layoutScale, {
            ...packing,
            held: last && ids.size ? { ...last, ids } : undefined,
          });
    return {
      gridKey,
      sectorKeys,
      signature,
      scale: layoutScale,
      focus: focusedBand,
      rotation: restAngle,
      cells: new Map(
        setup.flatMap((entry) => {
          const placed = radar?.placements.get(entry.id);
          return placed
            ? [
                [
                  entry.id,
                  { position: placed.position, cell: packingCell(entry) },
                ] as const,
              ]
            : [];
        }),
      ),
      radar,
      packed: goal ? layoutGoal(setup) : undefined,
    };
  };
  const [layout, setLayout] = useState(() => buildLayout());
  if (layout.signature !== signature) setLayout(buildLayout(layout));

  const visibleBands = layout.radar?.visibleBands ?? [];
  // The size key promises a difference only where one is drawn: bubbles in
  // one band at two sizes because their ranks differ. In the overview only
  // Today and the focused band count, never the outer rings' smaller dots.
  const showSizeKey = useMemo(
    () =>
      drawnSizeCount(
        setup.filter(
          ({ id }) =>
            layout.packed?.has(id) || layout.radar?.placements.has(id),
        ),
        !goal,
        goal ? undefined : (band) => hasFullLabels(band, focusedBand),
      ) >= 2,
    [setup, layout, goal, focusedBand],
  );
  /** Top-level items in each band, for the Time bands controls. */
  const bandCounts = useMemo(() => {
    const counts = new Map<RadarBand, number>(
      RADAR_BANDS.map((band) => [band, 0]),
    );
    for (const { cell } of setup)
      counts.set(cell.band, counts.get(cell.band)! + 1);
    return counts;
  }, [setup]);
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
  // Slots as packed at 1× for the settled focus. Zooming never changes them.
  const packedBubbles = useMemo(() => {
    return setup.flatMap(({ item, cell, position }) => {
      const packed = layout.packed?.get(item.id);
      const plotted = layout.radar?.placements.get(item.id);
      if (!packed && !plotted) return [];
      // The packer sized the bubble for its band at this focus; the slot keeps
      // its size at Today's focus, so a turn shrinks it with its band from
      // there and never grows it past its size at 1×.
      const base = bandBounds(cell.band, baseEdges);
      const slot = plotted && {
        cell,
        position: plotted.position,
        scale:
          plotted.scale / radarBandScale(bandBounds(cell.band, edges), base),
        base,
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
        rollupBadge:
          item.progress.total > 0 ? rollUpBadge(item, allItems, now) : null,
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
    baseEdges,
  ]);
  // The cell in view, and what fits it, at the settled zoom.
  const zoomed = useMemo(() => {
    if (goal || zoom.k <= 1 || !projects.length) return null;
    const target =
      cellTarget &&
      projectIds.includes(cellTarget.project) &&
      `${cellTarget.band}:${projectIds.indexOf(cellTarget.project)}`;
    const cell = visibleCell(
      zoom,
      view.rotation,
      viewport,
      projects.length,
      edges,
      view.anchor,
      target || undefined,
      weights,
    );
    if (!cell) return null;
    const fit = fitCell(cell, view.rotation, viewport).k;
    return { cell, fit, from: cellLevelScale(fit) };
  }, [
    goal,
    zoom,
    view.rotation,
    view.anchor,
    viewport.width,
    viewport.height,
    viewport.scale,
    projects.length,
    projectIds,
    edges,
    cellTarget,
    weights,
  ]);
  const atCell = Boolean(zoomed && zoom.k >= zoomed.from);
  const zoomedKey = atCell ? cellKey(zoomed!.cell) : null;
  const zoomedCell = atCell ? zoomed!.cell : null;
  const cellFrom = atCell ? zoomed!.from : 0;

  /** The full title and details of an item, wrapped to a width. */
  const describe = useCallback(
    (bubble: Bubble, width: number, child = false) => {
      const { item } = bubble;
      const measure = measureLabel ?? labelWidth;
      const font = child ? DETAIL_FONT : TITLE_FONT;
      const title = wrapRadarLabel(item.title, width, font, measure);
      const { stamp } = radarTimeBadge(item, timeFormatter);
      const { done, total } = item.progress;
      const status =
        item.status === "done"
          ? "Done"
          : bubble.ring === "handoff"
            ? "Needs you"
            : bubble.ring
              ? ringNames[bubble.ring]
              : bubble.waiting
                ? "Waiting"
                : bubble.ready
                  ? "Ready"
                  : null;
      const facts = [
        status,
        bubble.ring && bubble.waiting && item.status !== "done" && "Waiting",
        !child && stamp,
        total > 0 && `${done}/${total}`,
        !child && item.agent_name,
      ]
        .filter(Boolean)
        .join(" · ");
      const detail = facts
        ? wrapRadarLabel(facts, width, DETAIL_FONT, measure)
        : undefined;
      return {
        lines: title.lines,
        detail: detail?.lines,
        width: Math.ceil(Math.max(title.width, detail?.width ?? 0)),
        height: Math.ceil(
          title.lines.length * font * RADAR_LINE +
            (detail?.lines.length ?? 0) * DETAIL_LINE,
        ),
        fontSize: font,
      };
    },
    [measureLabel, timeFormatter],
  );

  // Depends on the cell, not on the magnification inside it, so items stay put
  // while zooming further in.
  const cellLayout = useMemo<CellLayout | null>(() => {
    if (!zoomedCell) return null;
    const inCell = new Map(
      packedBubbles
        .filter(({ slot }) => slot && cellKey(slot.cell) === zoomedKey)
        .map((bubble) => [bubble.item.id, bubble]),
    );
    if (!inCell.size) return null;
    const stored = new Map(setup.map(({ id, position }) => [id, position]));
    return layoutCell(
      [...inCell.values()].map(({ item, slot }) => ({
        id: item.id,
        priority: item.priority,
        position: stored.get(item.id) ?? slot!.position,
      })),
      zoomedCell,
      view.rotation,
      viewport.scale,
      cellFrom,
      (id, radius, width) => {
        const text = describe(inCell.get(id)!, width);
        const half = Math.max(radius + DETAIL_GAP, text.width / 2);
        return {
          left: half,
          right: half,
          top: radius + DETAIL_GAP,
          bottom: radius + DETAIL_GAP + text.height,
        };
      },
    );
    // The key and edges stand for the cell, which is new at every settle.
  }, [
    zoomedKey,
    edges,
    cellFrom,
    packedBubbles,
    setup,
    view.rotation,
    viewport.scale,
    describe,
  ]);

  const magnification = goal ? 1 : zoom.k;
  const bubbles = useMemo(() => {
    if (goal || zoom.k === 1) return packedBubbles;
    return packedBubbles.map((bubble) => {
      if (!bubble.slot) return bubble;
      const room = cellLayout?.items.get(bubble.item.id);
      return projectBubble(
        {
          ...bubble,
          slot: {
            ...bubble.slot,
            // Up to 1.4× its size at 1×.
            limit:
              (bubbleRadius(bubble.item.priority) *
                bubble.slot.scale *
                RADAR_BUBBLE_GROWTH) /
              zoom.k,
            ...(room && {
              position: room.position,
              // Below the layout's scale its items shrink to stay apart.
              radius:
                room.radius /
                (viewport.scale * Math.max(zoom.k, cellLayout!.scale)),
            }),
          },
        },
        edges,
        layoutFocus,
      );
    });
  }, [
    goal,
    zoom.k,
    packedBubbles,
    cellLayout,
    edges,
    layoutFocus,
    viewport.scale,
  ]);
  const detailed = Boolean(cellLayout && zoom.k >= cellLayout.scale - 1e-6);

  /** Whether a scene point is on screen at the settled zoom. */
  const inView = useCallback(
    (point: Point) => {
      const turned = rotatePoint(point, view.rotation);
      const x = zoom.applyX(turned.x);
      const y = zoom.applyY(turned.y);
      return (
        x >= viewport.x &&
        x <= viewport.x + viewport.width &&
        y >= viewport.y &&
        y <= viewport.y + viewport.height
      );
    },
    [
      zoom,
      view.rotation,
      viewport.x,
      viewport.y,
      viewport.width,
      viewport.height,
    ],
  );

  // Children around the items of the zoomed cell that are in view and have
  // reached their level.
  const families = useMemo(() => {
    if (!cellLayout || !detailed || !zoomed) return [];
    const floor = Math.max(cellLayout.scale, zoomed.fit * 1.5);
    if (zoom.k < Math.min(RADAR_MAX_SCALE, floor) - 1e-6) return [];
    const pixels = viewport.scale * zoom.k;
    const members = bubbles.flatMap((bubble) => {
      const room = cellLayout.items.get(bubble.item.id);
      if (!room) return [];
      const children = (rows.get(bubble.item.id)?.children ?? []).flatMap(
        ({ item }) => {
          if (!projectIds.includes(item.project_id)) return [];
          const radius = bubbleRadius(item.priority) * viewport.scale * 0.5 + 3;
          const ring = itemRing(item, now);
          const child: Bubble = {
            item,
            point: bubble.point,
            radius: radius / pixels,
            scale: radius / pixels / bubbleRadius(item.priority),
            ring,
            rollup: null,
            opensGoal: Boolean(rows.get(item.id)?.children.length),
            waiting: isWaiting(item, items, dependencies),
            ready: readyIds.has(item.id),
          };
          const label = describe(child, CHILD_LABEL_WIDTH, true);
          const half = Math.max(radius + 6, label.width / 2);
          const extent: Extent = {
            left: half,
            right: half,
            top: radius + 6,
            bottom: radius + 6 + label.height,
          };
          return [{ child, label, radius, extent }];
        },
      );
      const orbit = childOrbit(
        room.extent,
        children.map(({ extent }) => extent),
      );
      return [
        {
          bubble,
          children,
          orbit,
          point: rotatePoint(bubble.point, view.rotation),
        },
      ];
    });
    return members
      .filter(
        (member) =>
          member.children.length > 0 &&
          inView(member.bubble.point) &&
          zoom.k >=
            childScale(
              member.point,
              member.orbit.extent,
              members
                .filter((other) => other !== member)
                .map(({ point, orbit }) => ({ point, extent: orbit.extent })),
              viewport.scale,
              floor,
            ) -
              1e-6,
      )
      .map(({ bubble, children, orbit, point }) => ({
        parent: bubble,
        children: children.map(({ child, label, radius }, index) => {
          const offset = orbit.offsets[index];
          const placed: PlacedLabel = {
            ...label,
            x: -label.width / 2,
            y: radius + 6,
          };
          return {
            bubble: {
              ...child,
              point: rotatePoint(
                {
                  x: point.x + offset.x / pixels,
                  y: point.y + offset.y / pixels,
                },
                -view.rotation,
              ),
            },
            placed,
          };
        }),
      }));
  }, [
    cellLayout,
    detailed,
    zoomed,
    zoom.k,
    viewport.scale,
    bubbles,
    rows,
    projectIds,
    now,
    items,
    dependencies,
    readyIds,
    describe,
    view.rotation,
    inView,
  ]);
  // A dragged parent leaves its children behind, so they wait for the drop.
  const childBubbles = families
    .filter(({ parent }) => parent.item.id !== preview?.id)
    .flatMap(({ children }) => children);

  // Labels that a zoom gesture leaves out until it settles: those off screen,
  // and all of them when there are too many to paint on every frame.
  const gestureLabels = useMemo(() => {
    const visible = new Set(
      bubbles
        .filter(({ point }) => goal || inView(point))
        .map(({ item }) => item.id),
    );
    return visible.size > MAX_GESTURE_LABELS
      ? { shows: () => false }
      : { shows: (id: string) => visible.has(id) };
  }, [bubbles, goal, inView]);

  // From 2× every label shows its whole title, where it overlaps the least.
  const placedLabels = useMemo(() => {
    const result = new Map<string, PlacedLabel | null>();
    if (goal || zoom.k < RADAR_TITLE_SCALE) return result;
    const pixels = viewport.scale * zoom.k;
    const requests: LabelRequest[] = [];
    const texts = new Map<string, Omit<PlacedLabel, "x" | "y">>();
    for (const bubble of bubbles) {
      const { item } = bubble;
      const room = detailed ? cellLayout!.items.get(item.id) : undefined;
      const turned = rotatePoint(bubble.point, view.rotation);
      const point = { x: turned.x * pixels, y: turned.y * pixels };
      const radius = bubble.radius * pixels;
      const shape = itemShape(readTags(item.tags), tagShapes);
      const fit = room
        ? undefined
        : fitRadarLabel(
            item.title,
            shape,
            radius,
            measureLabel ?? labelWidth,
            TITLE_FONT,
          );
      const text = room
        ? describe(bubble, cellLayout!.width)
        : fit
          ? {
              lines: fit.lines,
              width: Math.ceil(fit.width),
              height: Math.ceil(fit.lines.length * fit.fontSize * RADAR_LINE),
              fontSize: fit.fontSize,
            }
          : (() => {
              const wrapped = wrapRadarLabel(
                item.title,
                TITLE_WIDTH,
                TITLE_FONT,
                measureLabel,
              );
              return {
                lines: wrapped.lines,
                width: Math.ceil(wrapped.width),
                height: Math.ceil(wrapped.height),
                fontSize: TITLE_FONT,
              };
            })();
      const inside = Boolean(fit);
      texts.set(item.id, { ...text, inside });
      // Badges hang under the bubble until the details replace them.
      const badges = room
        ? 0
        : (bubble.opensGoal && radius >= 14 ? 18 : 0) +
          (radarTimeBadge(item, timeFormatter).badge ? 18 : 0) +
          (bubble.ready && radius >= 14 ? 14 : 0);
      const extent = bubbleExtent(Math.max(radius, badges ? 9 : 0), badges);
      const offscreen = !inView(bubble.point);
      if (offscreen) {
        result.set(item.id, {
          ...texts.get(item.id)!,
          x: -text.width / 2,
          y: inside ? -text.height / 2 : extent.bottom + 3,
        });
        continue;
      }
      requests.push({
        id: item.id,
        point,
        extent,
        width: text.width,
        height: text.height,
        inside,
        fixed: Boolean(room),
        // Close up on a cell, its neighbours' labels give way to its own.
        optional:
          bubble.slot &&
          zoomedKey !== null &&
          cellKey(bubble.slot.cell) !== zoomedKey &&
          bubble.item.id !== selectedId,
        priority: item.priority,
      });
    }
    const offsets = placeLabels(requests);
    for (const { id } of requests) {
      const offset = offsets.get(id);
      result.set(id, offset ? { ...texts.get(id)!, ...offset } : null);
    }
    return result;
  }, [
    goal,
    zoom.k,
    detailed,
    viewport.scale,
    bubbles,
    cellLayout,
    view.rotation,
    tagShapes,
    measureLabel,
    describe,
    zoomedKey,
    selectedId,
    timeFormatter,
    inView,
  ]);
  const drawOrder = useMemo(
    () =>
      [...bubbles].sort(
        (a, b) =>
          Number(a.item.id === selectedId) - Number(b.item.id === selectedId),
      ),
    [bubbles, selectedId],
  );
  // A priority resize previews the size its new rank in the band would take.
  const previewTier = (() => {
    if (preview?.priority === undefined) return null;
    const tiers = bandRankedTiers(
      setup.map((entry) =>
        entry.id === preview.id
          ? { ...entry, priority: preview.priority! }
          : entry,
      ),
    );
    const current = bandRankedTiers(setup);
    const next = tiers.get(preview.id);
    const now = current.get(preview.id);
    return next === undefined || now === undefined ? null : { next, now };
  })();
  const displayed = drawOrder.map((bubble) => {
    if (preview?.id !== bubble.item.id) return bubble;
    return {
      ...bubble,
      point: preview.point,
      radius:
        preview.priority === undefined
          ? bubble.radius
          : bubble.slot && previewTier
            ? // The overview's tiers: the new rank's size at the same shrink.
              (bubble.radius *
                tierRadii(bubble.slot.cell.band, radarPx)[previewTier.next]) /
              tierRadii(bubble.slot.cell.band, radarPx)[previewTier.now]
            : bubbleRadius(preview.priority) * bubble.scale,
    };
  });
  const resizeBubble =
    live && !pickSource && selectedId
      ? displayed.find(
          ({ item }) => item.id === selectedId && item.status !== "done",
        )
      : undefined;
  const isPickDisabled = (item: CanvasItem) =>
    Boolean(pickSource && (!isOpen(item) || excluded?.has(item.id)));
  const topLabelId = preview?.id ?? tooltip?.id ?? selectedId;
  // The highlighted label, then the selected or previewed one, draw on top.
  // The cold start: the rings pulse while loading, then on the first
  // snapshot the bubbles settle in, ring by ring. The phase is adjusted while
  // rendering, so the first frame with items is already the settling one.
  const [coldStart, setColdStart] = useState<ColdStartPhase>(
    loading ? "loading" : null,
  );
  // A drag ends the settle at once, so its drop cannot replay it.
  const coldStartPhase = nextColdStartPhase(
    coldStart,
    loading,
    Boolean(preview),
  );
  if (coldStartPhase !== coldStart) setColdStart(coldStartPhase);
  // The rings' sizes on screen while loading, kept for the reveal, where each
  // ring eases from there to its final radius before the bubbles grow.
  const [loadingRings, setLoadingRings] = useState<number[] | null>(null);
  if (coldStartPhase === "loading") {
    const radii = edges.slice(1).map((edge) => edge * viewport.scale);
    if (
      !loadingRings ||
      radii.some((radius, index) => radius !== loadingRings[index])
    )
      setLoadingRings(radii);
  }
  const ringsFrom =
    coldStartPhase === "settle" && !goal
      ? coldStartRingsFrom(loadingRings, viewport.scale)
      : undefined;
  useEffect(() => {
    if (coldStart !== "settle") return;
    // Only the browser waits: the attribute comes off once every bubble is
    // home, so nothing later can replay it.
    const done = setTimeout(
      () => setColdStart((phase) => (phase === "settle" ? null : phase)),
      COLD_START_CLEAR_MS,
    );
    return () => clearTimeout(done);
  }, [coldStart]);
  const settles = useMemo(
    () =>
      coldStartPhase === "settle" && !goal
        ? coldStartSettles(drawOrder)
        : undefined,
    [coldStartPhase, goal, drawOrder],
  );
  // Thin only the overview, not ring focus, zoom or goal drill-down.
  const atOverview = !goal && focus === 0 && zoom.k <= 1;
  const denseOverview = atOverview && (bandCounts.get("today") ?? 0) >= 15;
  // Busy outer slices do not imply a busy Today.
  const guardOuter =
    atOverview &&
    !phone &&
    displayed.some(
      (bubble) => bubble.slot && bubble.slot.cell.band !== "today",
    );
  const densePhone = denseOverview && phone;
  const highlighted = (id: string) =>
    id === highlightedId || Boolean(replyIds?.has(id));
  const labelOrder = densePhone
    ? displayed.filter(
        ({ item }) =>
          highlighted(item.id) ||
          item.id === selectedId ||
          layout.radar?.placements.get(item.id)?.label,
      )
    : [
        ...displayed.filter(
          ({ item }) => item.id !== topLabelId && !highlighted(item.id),
        ),
        ...displayed.filter(
          ({ item }) => highlighted(item.id) && item.id !== topLabelId,
        ),
        ...displayed.filter(({ item }) => item.id === topLabelId),
      ];
  // Below 2× the overview draws its own labels: under Today's bubbles and
  // beside the outer rings', as packed.
  const overviewLabels = !goal && zoom.k < RADAR_TITLE_SCALE;
  const labelTexts = useMemo(
    () =>
      new Map(
        setup.map(({ id, texts, fallback }) => [id, { texts, fallback }]),
      ),
    [setup],
  );
  /**
   * The token drawn inside an overview bubble and its font in CSS pixels, where
   * the bubble on screen is at least as wide as `bubbleTokenRadius` asks: the
   * size the packer sized its label for.
   */
  function overviewToken(
    bubble: Bubble,
  ): { token: BubbleToken; font: number } | null {
    if (phone || !overviewLabels || !bubble.slot) return null;
    const token = bubbleToken(bubble.item, timeFormatter);
    if (!token) return null;
    const shape = itemShape(readTags(bubble.item.tags), tagShapes);
    const badge =
      stateBadge(bubble.item, bubble.ring, bubble.rollupBadge, now) !== null;
    const radius = bubble.radius * labelScale;
    // The packer's scene radius on screen may differ in its last digits.
    if (radius < bubbleTokenRadius(token.text, shape, badge) - 1e-6)
      return null;
    // A deadline reads "by 14:00" where that fits, else "14:00".
    const fit = fitBubbleToken(token, radius, shape, badge);
    return {
      token: { ...token, text: fit?.text ?? token.text },
      font: fit?.font ?? bubbleTokenMinFont(token.text),
    };
  }
  /**
   * An overview label as drawn, with the sizes it was packed at: without the
   * token where it is inside the bubble, else with it on the sub-line.
   */
  function rimFootprint(bubble: Bubble) {
    if (
      !phone ||
      focusedBand !== "today" ||
      !overviewLabels ||
      !bubble.slot ||
      bubble.slot.cell.band === "today"
    )
      return;
    return layout.radar?.footprints.get(bubble.item.id);
  }
  function overviewLabel(bubble: Bubble) {
    const { item, slot } = bubble;
    if (!slot) return null;
    // Full or compact as in `setup`.
    const full = hasFullLabels(slot.cell.band, focusedBand);
    const packed = layout.radar?.placements.get(item.id)?.label;
    const inside = overviewToken(bubble) !== null;
    const own = labelTexts.get(item.id);
    const texts = inside ? own?.texts : own?.fallback;
    if (item.id === selectedId) {
      // Never substitute a packed abbreviation for a selection. The card
      // already dims neighbours, so place the full title on top if needed.
      const selected = itemLabelText(
        item.title,
        "selected",
        !phone && full ? subLine(item, inside) : undefined,
        measureLabel ?? labelWidth,
        phone ? Infinity : 2,
        phone ? Math.min(width - 24, 220) : 240,
      );
      if (phone && atOverview && layout.radar) {
        const position = phoneSelection(
          layout.radar,
          item.id,
          selected,
          labelScale,
        );
        if (position)
          return { text: selected, side: "below" as const, ...position };
        // A crowded short screen can fit two words stacked beside a dot
        // where a single horizontal line would run across its neighbours.
        const wrapped = itemLabelText(
          item.title,
          "selected",
          undefined,
          measureLabel ?? labelWidth,
          Infinity,
          Math.min(width - 24, 64),
        );
        if (wrapped.width < selected.width) {
          const slot = phoneSelection(
            layout.radar,
            item.id,
            wrapped,
            labelScale,
          );
          if (slot) return { text: wrapped, side: "below" as const, ...slot };
        }
        // In portrait, use the clear space above the whole globe rather
        // than overwrite any question. In a packed square the open sheet
        // already shows the full title; keep the selection ring visible.
        const point = rotatePoint(bubble.point, restAngle);
        const margin = height / 2 - RADAR_RADIUS * labelScale;
        if (margin >= selected.height + 24)
          return {
            text: selected,
            side: "above" as const,
            offsetX: (CENTER.x - point.x) * labelScale,
            top:
              (CENTER.y - point.y - RADAR_RADIUS) * labelScale -
              selected.height -
              12,
          };
        return null;
      }
      const side =
        !phone &&
        layout.radar &&
        labelSideInLayout(
          layout.radar,
          item.id,
          slot.cell,
          selected,
          viewport.scale,
          packing,
        );
      const point = rotatePoint(bubble.point, restAngle);
      // Near a phone edge, slide the full title inwards rather than cutting
      // it. The field is centred in the chart, including at a live pan.
      const centre = (zoom.applyX(point.x) - CENTER.x) * layoutScale;
      const limit = Math.max(0, (width - selected.width) / 2 - 12);
      return {
        text: selected,
        offsetX: phone ? Math.min(limit, Math.max(-limit, centre)) - centre : 0,
        side:
          side ||
          (point.y > CENTER.y ? ("above" as const) : ("below" as const)),
      };
    }
    // Reply rings still identify every target. Unpacked text can obscure
    // both the questions and the dots they refer to on a crowded phone.
    if (phone && atOverview && !packed) return null;
    if (!texts && highlighted(item.id))
      return {
        text: highlightedLabelText(
          listTitle(item),
          full ? "today" : "outer",
          undefined,
          measureLabel ?? labelWidth,
        ),
        side: restingSide(bubble),
      };
    if (!texts) return null;
    const text = packed && texts[packed.variant];
    // The packer sized this label for the bubble at its packed size. Only a
    // bubble drawn smaller than that, zoomed out below 1x, may still need the
    // token's line it was packed without: then it takes that line only where
    // the label still keeps its clearances, and otherwise keeps its packed
    // size and leaves the token out until the bubble is large enough again.
    const packedText = packed && own?.texts?.[packed.variant];
    if (packed && text && packedText && !packed.sub && text !== packedText) {
      const side =
        layout.radar &&
        labelSideInLayout(
          layout.radar,
          item.id,
          slot.cell,
          text,
          viewport.scale,
          packing,
          full ? ["below"] : undefined,
        );
      return side ? { text, side } : { text: packedText, side: packed.side };
    }
    if (packed && text) {
      const rect = rimFootprint(bubble)?.rects[0];
      if (rect) {
        const point = rotatePoint(bubble.point, restAngle);
        return {
          text,
          side: packed.side,
          offsetX: ((rect.left + rect.right) / 2 - point.x) * labelScale,
          top: (rect.top - point.y) * labelScale,
        };
      }
      return { text, side: packed.side };
    }
    // A highlighted item whose label the slice had to hide shows it anyway,
    // on top, cut to one narrow line; an outer title with no readable variant
    // (see `itemLabelVariants`) gets the shortest readable cut instead.
    if (
      highlighted(item.id) ||
      ((denseOverview || (guardOuter && !full)) && item.id === tooltip?.id)
    )
      return {
        text:
          texts.tight ??
          highlightedLabelText(
            listTitle(item),
            full ? "today" : "outer",
            full ? subLine(item, inside) : undefined,
            measureLabel ?? labelWidth,
          ),
        side: restingSide(bubble),
      };
    return null;
  }
  /** The side an overview label takes for a bubble, as the packer chose it. */
  function restingSide(bubble: Bubble) {
    return labelSide(
      rotatePoint(bubble.point, restAngle),
      bubble.slot?.cell.band ?? focusedBand,
      focusedBand,
    );
  }
  // At high density leave breathing room for the halo on each title.
  // Reserve space in reading priority, without moving bubbles on hover.
  const omitted = new Set<string>();
  if ((denseOverview && !phone) || guardOuter) {
    const priority = (bubble: Bubble) => {
      const id = bubble.item.id;
      if (
        id === selectedId ||
        id === tooltip?.id ||
        highlighted(id) ||
        id === preview?.id
      )
        return 4;
      if (
        stateBadge(bubble.item, bubble.ring, bubble.rollupBadge, now) ===
        "needs"
      )
        return 3;
      return upNextIds?.has(id) ? 2 : 1;
    };
    const occupied: Rect[] = [];
    const rim = bandBounds("today", edges).outer;
    const unit = 1 / labelScale;
    const obstacles = guardOuter
      ? displayed.flatMap((bubble) => {
          const id = bubble.item.id;
          const point = rotatePoint(bubble.point, restAngle);
          const disc = { id, ...point, r: bubble.radius };
          return stateBadge(bubble.item, bubble.ring, bubble.rollupBadge, now)
            ? [disc, { id, ...badgeCircle(point, bubble.radius, unit) }]
            : [disc];
        })
      : [];
    for (const bubble of [...displayed].sort(
      (a, b) => priority(b) - priority(a) || b.item.priority - a.item.priority,
    )) {
      const label = overviewLabel(bubble);
      if (!label) continue;
      const box = labelBox(
        rotatePoint(bubble.point, restAngle),
        bubble.radius,
        label.text,
        label.side,
        unit,
      );
      const today = bubble.slot?.cell.band === "today";
      const rank = priority(bubble);
      const gap = (rank === 1 ? 10 : 4) * unit;
      if (
        rank < 4 &&
        (denseOverview || !today) &&
        (occupied.some((other) => rectGap(box, other) < gap) ||
          (today
            ? labelReach(box) + gap / 2 > rim
            : !outerLabelFits(box, rim, unit, bubble.item.id, obstacles)))
      )
        omitted.add(bubble.item.id);
      else occupied.push(box);
    }
  }
  // The hover box is useful only when the drawn title loses information.
  function needsTooltip(id: string) {
    const bubble = bubbleById.get(id);
    if (!bubble || (phone && id === selectedId)) return true;
    // A forced title on a bare outer dot may fall outside the field.
    // Keep its full keyboard/hover tooltip even for a short title.
    if (
      guardOuter &&
      bubble.slot?.cell.band !== "today" &&
      !layout.radar?.placements.get(id)?.label
    )
      return true;
    const lines =
      overviewLabels && bubble.slot
        ? overviewLabel(bubble)?.text.lines
        : placedLabels.get(id)?.lines;
    const normalized = (text: string) => text.replace(/\s+/g, " ").trim();
    return (
      !lines || normalized(lines.join(" ")) !== normalized(bubble.item.title)
    );
  }
  const hoveredSlice = useRef<number | null>(null);
  /** Tints the slice under the pointer or its hovered label. */
  const paintSliceHover = useCallback((sector: number | null) => {
    if (hoveredSlice.current === sector) return;
    hoveredSlice.current = sector;
    for (const path of scene.current?.querySelectorAll<SVGPathElement>(
      ".radar-slice",
    ) ?? [])
      path.toggleAttribute(
        "data-hover",
        path.dataset.sector === String(sector),
      );
  }, []);
  /**
   * Names the band under the pointer when it is too thin for its ring tag, in
   * a small label beside the pointer.
   */
  const paintBandHint = (
    band: RadarBand | null,
    event?: { clientX: number; clientY: number },
  ) => {
    const hint = bandHint.current;
    const frame = chart.current;
    if (!hint || !frame) return;
    const tagged =
      band !== null &&
      [
        ...(ringLabels.current?.querySelectorAll<SVGGElement>(
          ".radar-band-label",
        ) ?? []),
      ].some(
        (label) =>
          label.dataset.band === band && label.style.display !== "none",
      );
    if (band === null || tagged || !event) {
      hint.hidden = true;
      return;
    }
    const rect = frame.getBoundingClientRect();
    hint.textContent = RADAR_LABELS[band];
    hint.dataset.band = band;
    hint.style.left = `${event.clientX - rect.left + 12}px`;
    hint.style.top = `${event.clientY - rect.top + 14}px`;
    hint.hidden = false;
  };
  const bubbleById = new Map(
    [...displayed, ...childBubbles.map(({ bubble }) => bubble)].map(
      (bubble) => [bubble.item.id, bubble],
    ),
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
        projected.get(source.item.id) ?? source,
        projected.get(target.item.id) ?? target,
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
      const frameEdges = boundsFor(value);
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

  const restingRotation = () =>
    rotationTarget.current === null
      ? rotation.current
      : grid.angleOf(rotationTarget.current);
  const restingAngle = useRef(restingRotation);
  useLayoutEffect(() => {
    restingAngle.current = restingRotation;
  });
  // The layout for the settled zoom is drawn at its own scale.
  useLayoutEffect(() => {
    liveScale.current = view.zoom.k;
    paintGestureScale(chart.current, view.zoom.k / liveZoom.current().k);
  }, [view]);
  const paintZoom = useCallback(
    (transform: ZoomTransform) => {
      if (inGoal) {
        setView({ zoom: transform, rotation: 0, anchor: null });
        return;
      }
      paintGestureScale(chart.current, liveScale.current / transform.k);
      paintEdgeFade(chart.current?.querySelector("svg") ?? null, transform.k);
      rim.current?.zoom(transform);
    },
    [inGoal],
  );
  const commitZoom = useCallback((transform: ZoomTransform) => {
    const angle = restingAngle.current();
    const anchor = zoomAnchor.current;
    setView((current) =>
      current.zoom.k === transform.k &&
      current.zoom.x === transform.x &&
      current.zoom.y === transform.y &&
      current.rotation === angle &&
      current.anchor === anchor
        ? current
        : { zoom: transform, rotation: angle, anchor },
    );
  }, []);
  const { svg, layer, zoomBy, resetZoom, ...canvas } = useCanvasZoom(
    viewport.width,
    viewport.height,
    goal?.item.id ?? null,
    drag.dragging,
    {
      x: viewport.x,
      y: viewport.y,
      panOnly: !goal,
      doubleTapZoom: false,
      onZoom: paintZoom,
      onPan: () => aimZoom(null),
      onSettle: commitZoom,
    },
  );
  const { isMagnified, magnify } = canvas;
  useLayoutEffect(() => {
    liveZoom.current = canvas.liveZoom;
  });
  // Leaving or entering an item view switches whether the canvas fades.
  useLayoutEffect(() => {
    paintEdgeFade(svg.current, inGoal ? 1 : liveZoom.current().k);
  }, [svg, view, inGoal]);

  /** A zoom or pan by hand takes over from a fitted cell. */
  function aimZoom(anchor: Point | null) {
    setCellTarget(null);
    zoomAnchor.current = anchor;
  }

  function zoomOutFully() {
    aimZoom(null);
    magnify(CENTER);
  }

  /** Focuses a band and fits its cell for one project in the view. */
  function zoomToCell(project: string, band: RadarBand, near?: Point) {
    endRotation(true);
    setTooltip(null);
    setFocus(RADAR_BANDS.indexOf(band));
    zoomAnchor.current = null;
    setCellTarget((current) => ({
      project,
      band,
      near,
      request: (current?.request ?? 0) + 1,
    }));
  }
  const fitTarget = useEffectEvent(() => {
    if (!cellTarget || goal) return;
    const sector = projectIds.indexOf(cellTarget.project);
    if (sector === -1) {
      setCellTarget(null);
      return;
    }
    const bounds = boundsFor(RADAR_BANDS.indexOf(cellTarget.band));
    canvas.animateTo(
      fitCell(
        sliceCell({
          band: cellTarget.band,
          sector,
          radial: bandBounds(cellTarget.band, bounds),
        }),
        restingRotation(),
        viewport,
        cellTarget.near,
      ).transform,
    );
  });
  // Fits again once the chart has its size, or an item view has closed.
  useEffect(() => {
    fitTarget();
  }, [
    cellTarget,
    inGoal,
    viewport.width,
    viewport.height,
    viewport.scale,
    projects.length,
  ]);
  /** The view the Today button and "zoom into today" settle on. */
  const todayFit = fitToday(bandBounds("today", baseEdges).outer, viewport);
  /** Whether the view rests zoomed into Today, as the Today button left it. */
  const todayZoomed =
    !goal &&
    focus === 0 &&
    Math.abs(zoom.k - todayFit.k) < 1e-3 &&
    Math.abs(zoom.x - todayFit.x) < 0.5 &&
    Math.abs(zoom.y - todayFit.y) < 0.5;
  const zoomedProject = zoomed && projects[zoomed.cell.sector];
  // Zoomed to a ring (the whole of Today, or a zoomed cell's band), the rim
  // tags count that ring's items, not the project's total. Any other
  // magnification (+, the wheel, a pinch) keeps the totals: `zoomed` alone is
  // only the cell under the view's middle, set at any zoom above 1×.
  const zoomedRing: RadarBand | null = goal
    ? null
    : todayZoomed
      ? "today"
      : zoomedCell && projects[zoomedCell.sector]
        ? zoomedCell.band
        : null;
  const ringCounts = useMemo(() => {
    if (!zoomedRing) return undefined;
    const counts = new Map<string, number>();
    for (const { item } of roots)
      if (bandById.get(item.id) === zoomedRing)
        counts.set(item.project_id, (counts.get(item.project_id) ?? 0) + 1);
    return counts;
  }, [zoomedRing, roots, bandById]);
  // Zoomed into the whole of Today, the pressed Today button and the
  // TODAY ring label already name the view: no caption, least of all one
  // naming the project that happens to sit in the middle.
  const caption =
    !goal && zoom.k > 1 && !todayZoomed
      ? zoomed && zoomedProject
        ? `${zoomedProject.name} · ${RADAR_LABELS[zoomed.cell.band]}`
        : RADAR_LABELS[RADAR_BANDS[focus]]
      : null;

  function focusedBandAnchor(frameEdges: number[]): Point {
    const live = canvas.liveZoom();
    // Inside a zoomed cell, keep what is in the middle in the middle.
    if (zoomedCell) return CENTER;
    const [x, y] = live.invert([CENTER.x, CENTER.y]);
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
        Math.min(viewport.x + viewport.width, live.applyX(point.x)),
      ),
      y: Math.max(
        viewport.y,
        Math.min(viewport.y + viewport.height, live.applyY(point.y)),
      ),
    };
  }

  const clientAnchor = ({ x, y }: Point) =>
    pointIn(svg.current, { clientX: x, clientY: y });

  /** The band under a pointer, or null outside the globe. */
  function bandUnder(client: Point) {
    const anchor = clientAnchor(client);
    const [x, y] = canvas.liveZoom().invert([anchor.x, anchor.y]);
    return targetCell({ x, y }, 1, boundsFor(shownFocus.current))?.band ?? null;
  }

  /** Steps the focus ring, or leaves an item view. Buttons also magnify. */
  function stepZoom(direction: -1 | 1, client?: Point) {
    if (drag.dragging()) return;
    if (goal) {
      if (direction < 0) goBack(parentView?.id ?? null);
      else zoomBy(1.35);
      return;
    }
    if (client) {
      const band = bandUnder(client);
      if (direction > 0) {
        if (band) focusBand(band);
      } else if (focus > 0) setFocus(focus - 1);
      return;
    }
    if (direction < 0 && !isMagnified()) {
      if (focus > 0) setFocus(focus - 1);
      return;
    }
    const anchor = focusedBandAnchor(boundsFor(shownFocus.current));
    aimZoom(anchor);
    endRotation(true);
    magnify(anchor, direction > 0 ? 1.5 : 1 / 1.5);
  }
  useRadarZoom(svg, Boolean(goal), drag.dragging, {
    magnifies(direction, client) {
      const magnified = isMagnified();
      if (direction < 0) return magnified || focus === 0;
      const band = bandUnder(client);
      // Close up, a neighbouring ring in view must not turn the globe away.
      return (
        (magnified && canvas.liveZoom().k >= RADAR_TITLE_SCALE) ||
        (band !== null && band === RADAR_BANDS[focus])
      );
    },
    step: stepZoom,
    magnify(factor, client) {
      const anchor = clientAnchor(client);
      aimZoom(anchor);
      endRotation(true);
      canvas.scaleBy(factor, anchor);
    },
    pinch(client) {
      const start = clientAnchor(client);
      aimZoom(start);
      endRotation(true);
      const follow = canvas.pinchFrom(start);
      return (factor, at) => {
        const anchor = clientAnchor(at);
        zoomAnchor.current = anchor;
        follow(factor, anchor);
      };
    },
    settle: canvas.settle,
  });

  // An item view returns to the globe at 1×. Declared before commands apply, so
  // a command that closes the view keeps its target.
  useEffect(() => {
    if (inGoal) setCellTarget(null);
  }, [inGoal]);
  const applyZoom = useEffectEvent(
    ({ band, projectId }: NonNullable<RadarLensProps["radarZoom"]>) => {
      if (band && projectId && projectIds.includes(projectId)) {
        zoomToCell(projectId, band);
        return;
      }
      aimZoom(null);
      resetZoom();
      setFocus(band === null ? 0 : RADAR_BANDS.indexOf(band));
      // Today is already the overview's focus, so zooming into it magnifies
      // the Today disc; otherwise the command would change nothing.
      if (band === "today" && !goal) zoomToToday();
    },
  );
  function zoomToToday() {
    endRotation(true);
    setTooltip(null);
    setCellTarget(null);
    zoomAnchor.current = null;
    canvas.animateTo(todayFit);
  }
  /** The Today button: into the Today band, or back to the whole radar. */
  function toggleToday() {
    if (drag.dragging()) return;
    aimZoom(null);
    resetZoom();
    setFocus(0);
    if (!todayZoomed) zoomToToday();
  }
  useEffect(() => {
    if (!radarZoom) return;
    applyZoom(radarZoom);
    radarZoomApplied?.(radarZoom);
  }, [radarZoom, radarZoomApplied]);

  const updateProject: UpdateProject = async (id, input) => {
    await save(
      { type: "UPDATE_PROJECT", project_id: id, input },
      { callerReportsError: true },
    ).catch((error: Error) =>
      toasts.show({ text: error.message, brief: true }),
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
    rim.current?.rotate(angle);
    rotateArrows.current?.();
  }

  /** Paints a resting angle, which labels and the frame are then laid out for. */
  function settleRotation(angle: number) {
    paintRotation(angle);
    setRestAngle(((angle % 360) + 360) % 360);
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
    to = grid.angleOf(steps),
  ) {
    stopRotationAnimation();
    const from = rotation.current;
    const target = grid.angleOf(steps);
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function finish() {
      stopRotationAnimation();
      rotationSteps.current = steps;
      saveRotationSteps(steps);
      settleRotation(target);
    }
    if (from === to || motion?.matches) {
      finish();
      return;
    }
    const animation = rotationAnimation(
      from,
      to,
      360 / grid.sectors,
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
    const element = target as Element;
    return (
      !goal &&
      // The state badge acts as its bubble.
      !element.closest(".radar-state-badge") &&
      element.closest(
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
      const steps = grid.nearest(current.initial);
      if (current.initial !== grid.angleOf(steps)) restRotation(steps);
      return;
    }
    paintRotation(current.angle);
    const velocity = rotationVelocity(current.samples);
    const { steps, coastDistance, speed } = rotationRelease(
      current.initial,
      current.angle,
      grid,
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
      (savedProjects.length
        ? readRotationSteps(360 / savedProjects.length)
        : null);
    endRotation(true);
    stopRotationAnimation();
    rotationSteps.current = steps;
    settleRotation(grid.angleOf(steps ?? 0));
    if (target !== null) saveRotationSteps(target);
    canvas.settle();
  });
  useLayoutEffect(() => {
    alignRotation();
  }, [grid]);

  // When the saved order changes, keep the project at the top of the globe
  // there. A drop saves the order its drag already showed, which needs no turn.
  const keepTopSector = useEffectEvent(
    (before: readonly string[], after: readonly string[]) => {
      const dropped = droppedOrder.current;
      droppedOrder.current = null;
      if (dropped && sameOrder(dropped, after)) return;
      const base = rotationTarget.current ?? rotationSteps.current;
      if (base === null) return;
      const steps = rotationStepsAfterReorder(base, before, after);
      if (steps === base) return;
      endRotation(true);
      stopRotationAnimation();
      rotationSteps.current = steps;
      saveRotationSteps(steps);
      settleRotation(grid.angleOf(steps));
      canvas.settle();
    },
  );
  const previousIds = useRef(savedIds);
  useLayoutEffect(() => {
    const before = previousIds.current;
    previousIds.current = savedIds;
    if (before.length === savedIds.length && !sameOrder(before, savedIds))
      keepTopSector(before, savedIds);
    const focusId = refocusLabel.current;
    refocusLabel.current = null;
    const label = focusId
      ? [
          ...(svg.current?.querySelectorAll<SVGElement>(
            "[data-project-label]",
          ) ?? []),
        ].find((element) => element.dataset.projectLabel === focusId)
      : undefined;
    if (label && document.activeElement !== label)
      label.focus({ preventScroll: true });
  }, [savedIds]);

  const canReorderProjects =
    live &&
    !goal &&
    !picking &&
    zoom.k <= 1 &&
    savedIds.filter((id) => id !== INBOX_PROJECT_ID).length > 1;

  function rimAngle(event: Pick<MouseEvent, "clientX" | "clientY">) {
    const point = pointIn(svg.current, event);
    return Math.atan2(point.y - CENTER.y, point.x - CENTER.x);
  }

  function announcePlace(id: string, order: readonly Project[]) {
    const name = order.find((project) => project.id === id)?.name;
    const { position, count } = rimPosition(order, id);
    setRimAnnouncement(`Moved ${name} to position ${position} of ${count}.`);
  }

  function saveProjectMove(
    id: string,
    move: NonNullable<ReturnType<typeof rimMove>>,
  ) {
    void save(
      { type: "MOVE_PROJECT", input: { project_id: id, ...move } },
      { callerReportsError: true },
    ).catch((error: Error) =>
      toasts.show({ text: error.message, brief: true }),
    );
  }

  function liftRimLabel(
    press: NonNullable<typeof rimPress.current>,
    event: Pick<MouseEvent, "clientX" | "clientY">,
  ) {
    press.active = true;
    rimClick.current = true;
    toasts.clear();
    setProjectPopover(null);
    const angle = rimAngle(event);
    press.sector = rimDropSector(
      savedProjects,
      angle,
      rotation.current,
      savedWeights,
    );
    rim.current?.dragAt(angle);
    setRimDrag({ id: press.id, sector: press.sector });
  }

  function endRimPress(cancel: boolean) {
    const press = rimPress.current;
    if (!press) return;
    rimPress.current = null;
    clearTimeout(press.hold);
    if (press.element.hasPointerCapture?.(press.pointerId))
      press.element.releasePointerCapture(press.pointerId);
    if (!press.active) return;
    rim.current?.dragAt(null);
    setRimDrag(null);
    if (cancel) return;
    const after = previewProjectOrder(savedProjects, press.id, press.sector);
    const move = rimMove(savedProjects, after, press.id);
    if (!move) return;
    droppedOrder.current = after.map(({ id }) => id);
    saveProjectMove(press.id, move);
    announcePlace(press.id, after);
  }

  const rimReorder: RimReorder | undefined = canReorderProjects
    ? {
        start(event, id) {
          rimClick.current = false;
          if (
            !event.isPrimary ||
            event.button !== 0 ||
            rotating.current ||
            isMagnified()
          )
            return;
          endRimPress(true);
          const element = event.currentTarget;
          const press: NonNullable<typeof rimPress.current> = {
            id,
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            touch: event.pointerType === "touch",
            active: false,
            sector: savedIds.indexOf(id),
            element,
          };
          rimPress.current = press;
          try {
            element.setPointerCapture?.(event.pointerId);
          } catch {
            // The pointer is no longer active.
          }
          // Touch holds like a bubble, so a swipe or pinch stays a swipe or pinch.
          if (press.touch) {
            const point = { clientX: event.clientX, clientY: event.clientY };
            press.hold = setTimeout(() => {
              if (rimPress.current === press) liftRimLabel(press, point);
            }, CANVAS_HOLD_MS);
          }
        },
        move(event) {
          const press = rimPress.current;
          if (press?.pointerId !== event.pointerId) return;
          if (!press.active) {
            const moved = distance(press, {
              x: event.clientX,
              y: event.clientY,
            });
            if (press.touch) {
              if (moved >= RIM_DRAG_THRESHOLD) endRimPress(true);
            } else if (moved >= RIM_DRAG_THRESHOLD) liftRimLabel(press, event);
            return;
          }
          const angle = rimAngle(event);
          rim.current?.dragAt(angle);
          const sector = rimDropSector(
            savedProjects,
            angle,
            rotation.current,
            savedWeights,
          );
          if (sector === press.sector) return;
          press.sector = sector;
          setRimDrag({ id: press.id, sector });
        },
        end(event, cancel) {
          if (rimPress.current?.pointerId !== event.pointerId) return;
          if (!cancel) this.move(event);
          endRimPress(cancel);
        },
        step(id, step) {
          const stepped = rimStep(savedProjects, id, step);
          if (!stepped) {
            const name = savedProjects.find((p) => p.id === id)?.name;
            setRimAnnouncement(`${name} has no other place.`);
            return;
          }
          refocusLabel.current = id;
          saveProjectMove(id, stepped.move);
          announcePlace(id, stepped.order);
        },
        consumeClick() {
          const suppressed = rimClick.current;
          rimClick.current = false;
          return suppressed;
        },
      }
    : undefined;

  const cancelRimPress = useEffectEvent(() => endRimPress(true));
  const rimDragging = rimDrag !== null;
  useEffect(() => {
    if (!rimDragging) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelRimPress();
    }
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [rimDragging]);
  useLayoutEffect(() => {
    if (!canReorderProjects) cancelRimPress();
  }, [canReorderProjects]);
  useEffect(() => () => clearTimeout(rimPress.current?.hold), []);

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
        bubble = projectBubble(bubble, boundsFor(focus), focus);
        setLayoutFocus(focus);
        setFocusPaused(true);
      }
      toasts.clear();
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
    [startDrag, layer, svg, toasts, boundsFor],
  );

  // Pointer capture stays on the source SVG. Ask the destination pane to
  // interpret the pointer with its own zoom, rotation and weighted slices.
  useLayoutEffect(() => {
    const node = chart.current;
    if (!node || !targets || !live) return;
    targets.set(node, (event, item, band) => {
      const rect = node.getBoundingClientRect();
      if (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        return;
      const point = scenePoint(event);
      const cell = cellAt(point, edges);
      if (!cell) return;
      const drop = radarDrop(
        point,
        projectIds,
        { band, project: item.project_id, topLevel: item.parent_id === null },
        Math.max(now, Date.now()),
        timezone,
        cell,
      );
      if (drop?.project)
        return {
          drop,
          name: projects[cell.sector].name,
          left: event.clientX,
          top: event.clientY,
        };
    });
    return () => {
      targets.delete(node);
    };
  });

  function crossAt(event: PointerEvent<SVGSVGElement>, item: CanvasItem) {
    const band = bandById.get(item.id);
    if (!targets || !band || item.parent_id !== null) return;
    for (const [node, resolve] of targets) {
      if (node === chart.current) continue;
      const target = resolve(event, item, band);
      if (target) return target;
    }
  }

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
    const frame = chart.current?.getBoundingClientRect();
    const client = frame && {
      x: event.clientX - frame.left,
      y: event.clientY - frame.top,
      width: frame.width,
    };
    if (active.kind === "move")
      return {
        bubble,
        next: {
          id: active.id,
          point,
          cross: crossAt(event, bubble.item),
          // Released inside its original outline, a move is cancelled. The
          // test uses the outline as drawn: the bubble's shape, centre, and size.
          home: shapeContains(
            itemShape(readTags(bubble.item.tags), tagShapes),
            bubble.radius,
            dx * Math.cos(angle) - dy * Math.sin(angle),
            dx * Math.sin(angle) + dy * Math.cos(angle),
          ),
          touch: active.touch,
          client,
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
    toasts.show({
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
    const cell = cellAt(point, bounds);
    const project = cell && projects[cell.sector];
    if (!cell || !project) return null;
    return {
      text: `${project.name} ${RADAR_LABELS[cell.band].toLowerCase()}: `,
      parentId: undefined,
      projectId: project.id,
      cell,
    };
  }

  /**
   * Double-clicking empty sector and ring space starts a new item there. A
   * single click only deselects: people click empty canvas all the time to
   * deselect, blur or dismiss.
   */
  function startAt(event: MouseEvent<SVGSVGElement>) {
    if (!startItem || !live || drag.dragging()) return;
    if ((event.target as Element).closest(EMPTY_RADAR_TARGET)) return;
    const point = scenePoint(event);
    const prefix = startPrefix(point, boundsFor(shownFocus.current));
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
      ? sliceCell({
          band: slot.cell.band,
          sector: slot.cell.sector,
          radial: bandBounds(slot.cell.band, bounds),
        })
      : null;
    const point = slot && cell ? cellPoint(cell, slot.position) : start.point;
    return {
      // A new item starts at priority 5, drawn at the overview's mid tier.
      ...snapStart(
        point,
        cell,
        cell ? tierRadii(cell.band, radarPx)[1] / layoutScale : undefined,
      ),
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
    const frameEdges = turning ? boundsFor(value) : edges;
    const frameBubbles = turning
      ? displayed.map((bubble) =>
          bubble.slot ? projectBubble(bubble, frameEdges, value) : bubble,
        )
      : displayed;

    // A tag shows while its band is thick enough for it (see `ringLabel`), and
    // at rest the packer has kept the tags it shows clear of every bubble; a
    // tag a crowded cell pushed out stays out through a turn. Magnified, a tag
    // that a grown bubble covers gives way. The Time bands controls stand in
    // for the tags that are not shown.
    const toolbar = bandControls.current!;
    const magnified = !turning && zoom.k > 1;
    const labelByBand = new Map(
      Array.from(
        ringLabels.current!.querySelectorAll<SVGGElement>("[data-band]"),
        (label) => [label.dataset.band, label],
      ),
    );
    const active = document.activeElement;
    let hasFallback = false;
    let focusReplacement: SVGGElement | HTMLButtonElement | undefined;
    // Every band's tag; an empty band has no shortcut to stand in for it.
    const buttonByBand = new Map(
      Array.from(
        toolbar.querySelectorAll<HTMLButtonElement>("button"),
        (button) => [button.dataset.band, button],
      ),
    );
    for (const band of RADAR_BANDS) {
      const button = buttonByBand.get(band);
      const label = labelByBand.get(band);
      const bounds = ringLabel(band, frameEdges, labelScale);
      const crowded =
        !visibleBands.includes(band) && ringLabel(band, edges, labelScale).fits;
      const clear =
        label !== undefined &&
        bounds.fits &&
        !crowded &&
        (!magnified ||
          bubbles.every(
            ({ point, radius }) =>
              ringLabelClearance(
                rotatePoint(point, restAngle),
                labelScale,
                bounds,
              ) >= radius,
          ));
      // The focused band needs no shortcut: the caption names it.
      const shortcut =
        button !== undefined &&
        !clear &&
        band !== RADAR_BANDS[Math.round(value)];
      hasFallback ||= shortcut;
      if (button) button.hidden = !shortcut;
      if (!label) continue;

      label.style.display = clear ? "" : "none";
      if (!clear && active === label && shortcut) focusReplacement = button;
      if (clear && button && active === button) focusReplacement = label;
      // Ring tags stay at full strength through a turn, for contrast.
      if (repaint)
        label.style.translate = turning
          ? `0 ${bounds.point.y - ringLabel(band, edges, labelScale).point.y}px`
          : "";
    }
    toolbar.hidden = !hasFallback;
    // A shortcut clicked hides once its band is in focus: focus moves on to
    // the next shortcut shown, or to Reset.
    const lost =
      active instanceof HTMLButtonElement
        ? toolbar.contains(active) && active.hidden
        : active instanceof SVGGElement &&
          active.dataset.band !== undefined &&
          labelByBand.get(active.dataset.band) === active &&
          active.style.display === "none";
    // Mid-turn the band's own tag may still come back and take the focus.
    if (!focusReplacement && lost && !turning)
      focusReplacement =
        [...toolbar.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => !button.hidden,
        ) ??
        chart.current
          ?.closest(".radar-frame")
          ?.querySelector<HTMLButtonElement>(
            '.radar-zoom-controls [aria-label="Reset view"]',
          ) ??
        undefined;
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
      const bubble = projected.get(body.dataset.radarBubble!);
      if (!bubble) continue;
      const node = body.parentElement as unknown as SVGGElement;
      const baseline = bubbleById.get(bubble.item.id)!;
      const scale = turning ? bubble.radius / baseline.radius : 1;
      node.style.transform = radarNodeTransform(
        bubble.point,
        scale / magnification,
      );
      node.style.opacity = turning ? String(bubble.visibility) : "";
    }
    // The independently painted handle must follow the selected bubble
    // through an animated change of focus as well as a settled layout.
    const anchor = element.querySelector<SVGGElement>(".radar-resize-anchor");
    const resized = resizeBubble && projected.get(resizeBubble.item.id);
    if (anchor && resized && resizeBubble)
      anchor.style.transform = radarNodeTransform(
        resized.point,
        turning ? resized.radius / resizeBubble.radius : 1,
      );
    for (const label of element.querySelectorAll<SVGGElement>(
      "[data-label-for]",
    )) {
      const bubble = projected.get(label.dataset.labelFor!);
      if (!bubble) continue;
      const { point, visibility, radius } = bubble;
      label.style.transform = radarNodeTransform(point);
      label.style.opacity = turning ? String(visibility) : "";
      const box = label.querySelector<HTMLElement>(".radar-label-box");
      box?.style.setProperty(
        "--radar-turn-label-size",
        turning && !("placed" in label.dataset)
          ? `${radarLabelFont(radius * labelScale)}px`
          : "",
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

  /**
   * The finish target under the pointer for a bubble being moved. The targets
   * sit in the radar's toolbar, below the drawing, so a pointer over the
   * drawing (any ring) never finishes: a drop on a ring is always a ring move.
   */
  function finishAt(event: PointerEvent, id: string): FinishStatus | null {
    if (!canFinish(id)) return null;
    const frame = chart.current?.getBoundingClientRect();
    if (
      frame &&
      event.clientX >= frame.left &&
      event.clientX < frame.right &&
      event.clientY >= frame.top &&
      event.clientY < frame.bottom
    )
      return null;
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
    toasts.show({
      text: `Marked ${item.title} ${status === "done" ? "done" : "won't do"}.${children}`,
      undo: undoFinish && (() => undoFinish(item.id)),
    });
  }

  /** Moves an item under a new parent (null: top level) if the tree allows it. */
  function nestUnder(item: CanvasItem, parentId: string | null) {
    if (!reparent || parentId === item.parent_id) return false;
    const problem = nestProblem(item, parentId, items);
    if (problem) {
      toasts.show({
        text: `${item.title} can’t move there because ${problem}.`,
      });
      return true;
    }
    reparent(item.id, parentId);
    const parent = parentId === null ? undefined : items.get(parentId);
    toasts.show({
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
    // A zoomed source SVG can extend well outside its clipped panel.
    // Never interpret the gutter or a missed cross-drop as a source edit.
    if (targets && !next.cross && next.priority === undefined) {
      const rect = chart.current?.getBoundingClientRect();
      if (
        !rect ||
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      )
        return;
    }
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
          reschedule(item.id, date, { band: target });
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
      const cell = cellAt(next.point, edges);
      const drop =
        next.cross?.drop ??
        radarDrop(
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
      if (canApplySchedule(item, target, placement.scheduled_on, dropTime)) {
        if (
          placement.scheduled_on === undefined &&
          placement.project === undefined
        )
          moveRadar(item.id, placement);
        else
          reschedule(item.id, placement.scheduled_on, {
            band: target,
            position: placement.position,
            project: placement.project,
          });
      }
    }
  }

  const navigate = useCallback(
    (id: string | null) => {
      focusGoal(id);
      setTooltip(null);
      toasts.clear();
      cancelGesture();
    },
    [focusGoal, cancelGesture, toasts],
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
    // Inside a zoomed cell a click only selects, so zooming can go on there.
    if (!bubble.opensGoal || (event && zoomedCell)) return;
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

  /** A double-click edits the title; in a zoomed cell it opens a parent. */
  function doubleActivate(bubble: Bubble) {
    if (zoomedCell && bubble.opensGoal) {
      select(bubble.item.id);
      navigate(bubble.item.id);
    } else editBubble(bubble);
  }
  const canDoubleActivate = (bubble: Bubble) =>
    Boolean(editTitle || (zoomedCell && bubble.opensGoal));

  /** Double-tap resets a phone; tablet touch toggles a fitted cell. */
  function zoomAt(event: MouseEvent<SVGSVGElement>) {
    if (goal || picking || drag.dragging()) return false;
    if ((event.target as Element).closest(EMPTY_RADAR_TARGET)) return false;
    if (phone) {
      resetView();
      return true;
    }
    const point = scenePoint(event);
    const cell = cellAt(point, boundsFor(shownFocus.current));
    const project = cell && projects[cell.sector];
    if (!cell || !project) return false;
    if (zoomedCell && cellKey(cell) === zoomedKey) zoomOutFully();
    else {
      const target = {
        ...cell,
        radial: bandBounds(
          cell.band,
          boundsFor(RADAR_BANDS.indexOf(cell.band)),
        ),
      };
      zoomToCell(
        project.id,
        cell.band,
        // The clicked spot, where it will be once its ring has the focus.
        rotatePoint(
          cellPoint(target, cellPosition(cell, point)),
          restingRotation(),
        ),
      );
    }
    setStart(null);
    return true;
  }
  const lastEmptyTap = useRef<{ x: number; y: number; time: number }>(null);
  /** Browsers do not always report a double-click for two taps. */
  function emptyDoubleTap(event: MouseEvent<SVGSVGElement>) {
    if (
      !("pointerType" in event.nativeEvent) ||
      event.nativeEvent.pointerType !== "touch"
    )
      return false;
    const tap = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    const previous = lastEmptyTap.current;
    lastEmptyTap.current = tap;
    if (
      !previous ||
      tap.time - previous.time > EMPTY_DOUBLE_TAP_MS ||
      distance(tap, previous) > EMPTY_DOUBLE_TAP_REACH
    )
      return false;
    lastEmptyTap.current = null;
    return true;
  }

  /** Restore Today, the original rotation, and an empty selection. */
  function resetView() {
    clearTimeout(goalTimer.current);
    endRotation(true);
    // Take the shortest path to the zero orientation across full turns.
    restRotation(0, 0, 0, 360 * Math.round(rotation.current / 360));
    cancelGesture();
    aimZoom(null);
    setFocus(0);
    resetZoom();
    if (goal) navigate(null);
    select(null);
  }
  const resetViewEvent = useEffectEvent(resetView);
  const stepZoomEvent = useEffectEvent(stepZoom);
  useEffect(() => {
    if (groupIds) return;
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
  }, [Boolean(groupIds)]);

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
  // The targets are drop zones for the bubble being moved, shown only during
  // the move; a priority resize offers neither. At rest the item card's
  // footer finishes the selected item.
  const finishSubject =
    moving && canFinish(preview.id) ? items.get(preview.id) : undefined;
  const showFinish = Boolean(finishSubject);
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
      <div className="radar-finish" data-goal={Boolean(goal)}>
        {FINISH_TARGETS.map(({ status, glyph, label }) => (
          <button
            key={status}
            type="button"
            className="radar-finish-target"
            data-drop-finish={status}
            data-target={finishing === status}
            aria-label={`Mark ${subject.title} ${status === "done" ? "done" : "won't do"}`}
            tabIndex={-1}
            // A drop finishes on release; a stray click does nothing.
            onClick={(event) => event.stopPropagation()}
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
    const cell = cellAt(preview.point, edges);
    const item = bubbleById.get(preview.id)?.item;
    if (
      cell &&
      item &&
      (item.parent_id === null || item.project_id === projectIds[cell.sector])
    )
      highlight = cell;
  }
  // The ring a move would land in, named beside the pointer and announced:
  // feedback only, the drop itself is read again on release.
  const movedBand = moving ? bandById.get(preview.id) : undefined;
  let dropBand: RadarBand | null = null;
  if (moving && !nestCandidate && !finishing && crumbTarget === null) {
    if (home) dropBand = movedBand ?? null;
    else if (goal) dropBand = goalDropTarget(preview.point) ?? null;
    else dropBand = highlight?.band ?? null;
  }
  const targetProject = highlight && projects[highlight.sector];
  const dropProject =
    targetProject &&
    moving &&
    targetProject.id !== items.get(preview.id)?.project_id
      ? targetProject.name
      : undefined;
  const dropUnchanged =
    dropBand !== null && !dropProject && (home || dropBand === movedBand);
  const finishLabel =
    finishing &&
    FINISH_TARGETS.find(({ status }) => status === finishing)!.label;
  const dropText = preview?.cross
    ? dropTargetText(
        preview.cross.drop.band,
        Math.max(now, Date.now()),
        timezone,
        false,
        preview.cross.name,
      )
    : finishLabel
      ? finishLabel
      : dropBand
        ? dropTargetText(
            dropBand,
            Math.max(now, Date.now()),
            timezone,
            dropUnchanged,
            dropProject,
          )
        : null;
  const dropRing =
    !goal && dropBand
      ? {
          band: dropBand,
          neutral: dropUnchanged,
          color: highlight
            ? identities.get(projectIds[highlight.sector])?.color
            : undefined,
        }
      : undefined;
  // Every ring's tag while a bubble moves over the rings, spread along the
  // 12 o'clock axis so the thin outer rings' tags never overlap.
  const dragRingLabels =
    !goal && moving
      ? (() => {
          const labels = RADAR_BANDS.map((band) =>
            ringLabel(band, edges, labelScale),
          );
          const ys = spreadLabels(
            labels.map(({ point }) => point.y),
            (RING_PILL_HEIGHT + 4) / labelScale,
          );
          return RADAR_BANDS.map((band, index) => ({
            band,
            label: labels[index],
            y: ys[index],
          }));
        })()
      : null;

  // Dragging temporarily shows even the thin rings' unreserved pills, at
  // spread positions. Keep the bubbles fixed and only hide labels that
  // would run into those targets; restore them as soon as the drag ends.
  const dragPills = dragRingLabels?.map(({ label, y }) =>
    ringLabelRect({ ...label, point: { ...label.point, y } }, labelScale),
  );

  function focusBand(band: RadarBand) {
    if (drag.dragging()) return;
    setCellTarget(null);
    setFocus(RADAR_BANDS.indexOf(band));
    setTooltip(null);
    toasts.clear();
  }

  const reportSplitState = useEffectEvent(() =>
    onSplitState?.({ band: RADAR_BANDS[focus], today: todayZoomed }),
  );
  useEffect(() => {
    reportSplitState();
  }, [focus, todayZoomed]);
  const performShared = useEffectEvent((name: string) => {
    if (name === "Reset") resetView();
    else if (name === "−") stepZoom(-1);
    else if (name === "+") stepZoom(1);
    else if (name === "Today on" && !todayZoomed) toggleToday();
    else if (name === "Today off" && todayZoomed) toggleToday();
    else if (name === "This week") focusBand("this-week");
    else if (name === "Later") focusBand("later");
    else if (name === "Backlog") focusBand("backlog");
  });
  const lastSharedAction = useRef(sharedAction);
  useEffect(() => {
    if (sharedAction && sharedAction !== lastSharedAction.current)
      performShared(sharedAction.name);
    lastSharedAction.current = sharedAction;
  }, [sharedAction]);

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
          {phone && openDependencies && (
            <button type="button" className="subtle" onClick={openDependencies}>
              Dependencies
            </button>
          )}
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
      <div
        className="radar-frame"
        // The key and zoom controls keep their room while loading, unseen,
        // and fade in last in the reveal.
        data-cold-start={coldStartPhase ?? undefined}
      >
        <div
          ref={chart}
          className="radar-chart"
          data-overview={!goal || undefined}
          data-magnified={(!goal && zoom.k > 1) || undefined}
          data-level={zoomedCell ? "cell" : undefined}
          data-today-zoomed={todayZoomed || undefined}
          data-dragging={Boolean(preview)}
          // The cold start: "loading" pulses the rings, "settle" fades the
          // sector lines and project tags in and settles the bubbles.
          data-cold-start={coldStartPhase ?? undefined}
          // A bubble moves over the rings: every ring's tag is shown instead.
          data-ring-drag={Boolean(dragRingLabels) || undefined}
          // Which bands hold items, and so have their full width.
          data-bands={goal ? undefined : usedKey}
          data-band-floor={goal ? undefined : bandFloor}
          data-today-floor={goal ? undefined : todayFloor}
          // Everything but the selected item dims while one is selected.
          data-selecting={
            (selectedId !== null && bubbleById.has(selectedId)) || undefined
          }
          // Overlays over the chart's foot (inspector, question cards) sit above
          // the finish targets while they are shown.
          data-bottom-row={Boolean(finishSubject) || undefined}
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
              if (!event.isPrimary) cancelRimPress();
              clearTimeout(goalTimer.current);
              if (event.isPrimary) suppressRotationClick.current = false;
              else if (event.pointerType === "touch") {
                endRotation(true);
                suppressRotationClick.current = true;
              }
              if (isOverviewItemDecoration(event.target)) {
                // Keep a release over empty space from becoming a canvas click.
                if (event.isPrimary && event.button === 0)
                  (event.target as Element).setPointerCapture?.(
                    event.pointerId,
                  );
                event.stopPropagation();
              }
            }}
            onPointerDown={startRotation}
            onPointerMove={(event) => {
              if (
                !goal &&
                event.pointerType === "mouse" &&
                !event.buttons &&
                !(event.target as Element).closest(".radar-project-rim")
              ) {
                const cell = cellAt(scenePoint(event), edges);
                paintSliceHover(cell?.sector ?? null);
                paintBandHint(cell?.band ?? null, event);
              } else paintBandHint(null);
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
            onPointerLeave={() => {
              paintSliceHover(null);
              paintBandHint(null);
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
              if (isOverviewItemDecoration(event.target))
                event.stopPropagation();
              if (event.isPropagationStopped() || picking) return;
              const bubble = itemAt(event.target);
              if (
                bubble &&
                canDoubleActivate(bubble) &&
                doubleTap(event, bubble.item.id)
              ) {
                event.stopPropagation();
                doubleActivate(bubble);
              }
            }}
            onDoubleClick={(event) => {
              if (isOverviewItemDecoration(event.target)) return;
              const bubble = itemAt(event.target);
              const mouse =
                !("pointerType" in event.nativeEvent) ||
                event.nativeEvent.pointerType !== "touch";
              // On empty space a mouse double-click starts an item there; a
              // finger's double-tap resets a phone or fits a tablet cell.
              if (!bubble) {
                if (mouse && !picking) startAt(event);
                return;
              }
              if (picking || !canDoubleActivate(bubble)) return;
              event.stopPropagation();
              if (mouse) doubleActivate(bubble);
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
              if (emptyDoubleTap(event) && zoomAt(event)) {
                // Put away the keyboard that the first tap opened.
                if (document.activeElement instanceof HTMLElement)
                  document.activeElement.blur();
                return;
              }
              // A single click on empty space only deselects and blurs; a
              // double-click starts an item there.
              if (
                event.detail <= 1 &&
                document.activeElement instanceof HTMLElement &&
                document.activeElement !== document.body
              )
                document.activeElement.blur();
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
                <stop
                  offset="60%"
                  className="radar-shade-stop"
                  stopOpacity={0}
                />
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
                    colors={projectColors}
                    weights={weights}
                    selectedProjectId={editedProject?.id ?? selectedProjectId}
                    liftedProjectId={rimDrag?.id}
                    highlight={highlight}
                    dropRing={dropRing}
                    minThickness={MIN_DROP_HIGHLIGHT_PX / labelScale}
                    edges={edges}
                    focus={focus}
                    shownFocus={layoutFocus}
                    shadeId={shadeId}
                    ringsFrom={ringsFrom}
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
                            arrowPath(source, target, selectedBubble) ??
                            undefined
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
                    highlighted={highlighted(bubble.item.id)}
                    dimmed={dimmedIds?.has(bubble.item.id)}
                    live={live && !pickSource}
                    disabled={isPickDisabled(bubble.item)}
                    now={now}
                    labelScale={labelScale}
                    magnification={magnification}
                    detailed={detailed && cellLayout!.items.has(bubble.item.id)}
                    compact={overviewLabels && Boolean(bubble.slot)}
                    rimBadge={rimFootprint(bubble)?.circles[1]}
                    rimRotation={restAngle}
                    token={overviewToken(bubble) ?? undefined}
                    outer={Boolean(
                      bubble.slot && bubble.slot.cell.band !== "today",
                    )}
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
                    settle={settles?.get(bubble.item.id)}
                    finishing={
                      bubble.item.id === preview?.id
                        ? (finishing ?? undefined)
                        : undefined
                    }
                  />
                ))}
                {childBubbles.map(({ bubble }) => (
                  <RadarBubble
                    key={bubble.item.id}
                    bubble={bubble}
                    project={identities.get(bubble.item.project_id)}
                    shape={itemShape(readTags(bubble.item.tags), tagShapes)}
                    selected={selectedId === bubble.item.id}
                    highlighted={highlighted(bubble.item.id)}
                    dimmed={dimmedIds?.has(bubble.item.id)}
                    // Children are moved and resized in the item view.
                    live={false}
                    disabled={isPickDisabled(bubble.item)}
                    now={now}
                    labelScale={labelScale}
                    magnification={magnification}
                    detailed
                    timeFormatter={timeFormatter}
                    onActivate={
                      pickSource
                        ? ({ item }) => pickDependency(item)
                        : openBubbleDetails
                    }
                    onGesture={ignore}
                    onPriority={ignore}
                    onTooltip={showTooltip}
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
                {overviewLabels &&
                  [...(layout.radar?.more.values() ?? [])].map((more) => {
                    // A slice's "+N": its items with no dot drawn, never a
                    // dot drawn without a label (see `RadarSliceMore`).
                    if (!more.position || !more.size) return null;
                    const point = cellPoint(
                      {
                        ...more.cell,
                        radial: bandBounds(more.cell.band, edges),
                      },
                      more.position,
                    );
                    const titles = more.ids
                      .map((id) => items.get(id))
                      .filter((item) => item !== undefined)
                      .map(listTitle);
                    return (
                      <g
                        key={`more-${more.sector}`}
                        className="radar-slice-more"
                        data-sector={more.sector}
                        data-band={more.cell.band}
                        style={{ transform: radarNodeTransform(point) }}
                      >
                        <g transform={`scale(${1 / labelScale})`}>
                          <title>{`${more.ids.length} more: ${titles.join(", ")}`}</title>
                          <text
                            textAnchor="middle"
                            dy="0.35em"
                            fontSize={RADAR_LABEL_FONT}
                          >
                            +{more.ids.length}
                          </text>
                        </g>
                      </g>
                    );
                  })}
                {labelOrder.map((bubble) => {
                  if (omitted.has(bubble.item.id)) return null;
                  if (finishing && bubble.item.id === preview?.id) return null;
                  if (overviewLabels && bubble.slot) {
                    const label = overviewLabel(bubble);
                    if (label && dragPills) {
                      const box = labelBox(
                        rotatePoint(bubble.point, restAngle),
                        bubble.radius,
                        label.text,
                        label.side,
                        1 / labelScale,
                      );
                      if (
                        dragPills.some(
                          (pill) =>
                            rectGap(box, pill) <
                            RADAR_CLEARANCE.pill / labelScale,
                        )
                      )
                        return null;
                    }
                    return label ? (
                      <RadarItemLabel
                        key={bubble.item.id}
                        bubble={bubble}
                        scale={labelScale}
                        text={label.text}
                        side={label.side}
                        offsetX={"offsetX" in label ? label.offsetX : 0}
                        labelTop={"top" in label ? label.top : undefined}
                        selected={bubble.item.id === selectedId}
                        highlighted={highlighted(bubble.item.id)}
                        dimmed={dimmedIds?.has(bubble.item.id)}
                        far={
                          bubble.item.id !== selectedId &&
                          !gestureLabels.shows(bubble.item.id)
                        }
                        onPointerDown={
                          live && !picking && bubble.item.status !== "done"
                            ? (event) => onGesture(event, bubble, "move")
                            : undefined
                        }
                        disabled={
                          bubble.item.id !== selectedId &&
                          isPickDisabled(bubble.item)
                        }
                        settle={settles?.get(bubble.item.id)}
                      />
                    ) : null;
                  }
                  return placedLabels.get(bubble.item.id) === null ? null : (
                    <RadarBubbleLabel
                      key={bubble.item.id}
                      bubble={bubble}
                      scale={labelScale}
                      shape={itemShape(readTags(bubble.item.tags), tagShapes)}
                      measure={measureLabel}
                      selected={bubble.item.id === selectedId}
                      highlighted={highlighted(bubble.item.id)}
                      dimmed={dimmedIds?.has(bubble.item.id)}
                      far={
                        bubble.item.id !== selectedId &&
                        !gestureLabels.shows(bubble.item.id)
                      }
                      placed={placedLabels.get(bubble.item.id) ?? undefined}
                      onPointerDown={
                        live && !picking && bubble.item.status !== "done"
                          ? (event) => onGesture(event, bubble, "move")
                          : undefined
                      }
                      disabled={
                        bubble.item.id !== selectedId &&
                        isPickDisabled(bubble.item)
                      }
                      settle={settles?.get(bubble.item.id)}
                    />
                  );
                })}
                {childBubbles.map(({ bubble, placed }) => (
                  <RadarBubbleLabel
                    key={bubble.item.id}
                    bubble={bubble}
                    scale={labelScale}
                    shape={itemShape(readTags(bubble.item.tags), tagShapes)}
                    measure={measureLabel}
                    placed={placed}
                    selected={bubble.item.id === selectedId}
                    highlighted={highlighted(bubble.item.id)}
                    dimmed={dimmedIds?.has(bubble.item.id)}
                    disabled={
                      bubble.item.id !== selectedId &&
                      isPickDisabled(bubble.item)
                    }
                  />
                ))}
                {resizeBubble && (
                  <RadarResize
                    bubble={resizeBubble}
                    // The drawing can shrink without repacking. Use its actual
                    // screen scale, not the held label scale, for hit testing.
                    screenScale={viewport.scale * zoom.k}
                    onGesture={onGesture}
                    onPriority={setPriority}
                  />
                )}
              </g>
              {phone &&
                !goal &&
                atOverview &&
                focusedBand === "today" &&
                !dragPills && (
                  <g
                    className="radar-phone-today"
                    pointerEvents="none"
                    aria-hidden="true"
                    transform={`translate(${CENTER.x},${phoneTodayTag(labelScale).top}) scale(${1 / labelScale})`}
                  >
                    <rect
                      className="radar-band-pill"
                      x={-26}
                      width={52}
                      height={16}
                      rx={8}
                    />
                    <text
                      textAnchor="middle"
                      y={12}
                      fontSize={10.5}
                      fontWeight={700}
                      fill="var(--muted)"
                    >
                      TODAY
                    </text>
                  </g>
                )}
              {!goal && emptyHint && (
                // A new workspace's one quiet line, centred in Today and
                // wrapped in two, so it fits the disc at any size.
                <text
                  className="radar-empty-hint"
                  x={CENTER.x}
                  y={CENTER.y}
                  textAnchor="middle"
                  fontSize={13 / labelScale}
                  aria-hidden="true"
                >
                  {splitHint(emptyHint).map((line, index) => (
                    <tspan
                      key={index}
                      x={CENTER.x}
                      dy={index === 0 ? "-0.3em" : "1.35em"}
                    >
                      {line}
                    </tspan>
                  ))}
                </text>
              )}
              {!goal && (
                <g
                  ref={ringLabels}
                  className="radar-ring-labels"
                  style={phone ? { display: "none" } : undefined}
                >
                  {/* Every band's tag is mounted, so keyboard focus can move
                      between a tag and its Time bands control; `paintFocus`
                      hides those not drawn. */}
                  {RADAR_BANDS.map((band) => {
                    const label = ringLabel(band, edges, labelScale);
                    // No opacity: the tag's text keeps AA contrast on its pill.
                    const halfWidth = label.halfWidth / labelScale;
                    const halfHeight = label.halfHeight / labelScale;
                    return (
                      <g
                        key={band}
                        transform={translate(
                          groupIds && band === "backlog"
                            ? {
                                ...label.point,
                                x: label.point.x + 64 / labelScale,
                              }
                            : label.point,
                        )}
                        data-band={band}
                        data-focused={RADAR_BANDS[focus] === band || undefined}
                        className="radar-band-label"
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
                        <rect
                          className="radar-band-pill"
                          x={-halfWidth}
                          y={-halfHeight}
                          width={2 * halfWidth}
                          height={2 * halfHeight}
                          rx={halfHeight}
                        />
                        <text
                          textAnchor="middle"
                          dy="0.35em"
                          fontSize={10.5 / labelScale}
                        >
                          {label.text}
                        </text>
                      </g>
                    );
                  })}
                </g>
              )}
              {dragRingLabels && (
                <g className="radar-drag-ring-labels" aria-hidden="true">
                  {dragRingLabels.map(({ band, label, y }) => {
                    const halfWidth = label.halfWidth / labelScale;
                    const halfHeight = label.halfHeight / labelScale;
                    return (
                      <g
                        key={band}
                        transform={translate({ x: label.point.x, y })}
                        className="radar-drag-ring-label"
                        data-band={band}
                        data-target={dropBand === band || undefined}
                        data-neutral={
                          (dropBand === band && dropUnchanged) || undefined
                        }
                      >
                        <rect
                          className="radar-band-pill"
                          x={-halfWidth}
                          y={-halfHeight}
                          width={2 * halfWidth}
                          height={2 * halfHeight}
                          rx={halfHeight}
                        />
                        <text
                          textAnchor="middle"
                          dy="0.35em"
                          fontSize={10.5 / labelScale}
                        >
                          {label.text}
                        </text>
                      </g>
                    );
                  })}
                </g>
              )}
            </g>
            {!goal && (
              <RadarProjectLabels
                ref={rim}
                initialAngle={rotation.current}
                projects={projects}
                weights={weights}
                labels={rimLabels}
                hover={paintSliceHover}
                domOrder={savedIds}
                liftedId={rimDrag?.id}
                reorder={rimReorder}
                viewport={viewport}
                initialZoom={zoom}
                overlay={rimOverlay}
                ringCounts={ringCounts}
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
          {!goal && (
            // Project tags pinned inside the view while magnified, over the
            // drawing's edge fade (see `pinRimLabels`).
            <svg
              ref={setRimOverlay}
              className="radar-rim-overlay"
              viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
            />
          )}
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
                <AreaPicker
                  project={editedProject}
                  projects={projectDirectory}
                  save={save}
                  startItem={startItem}
                  toasts={toasts}
                  close={() => closeProjectPopover()}
                />
              </RadarPopover>
            ) : null)}
          {caption && (
            <div
              className="radar-caption"
              role="group"
              aria-label="Zoomed cell"
            >
              <span>{caption}</span>
              <button
                className="subtle"
                type="button"
                aria-label="Zoom out fully"
                title="Zoom out fully"
                onClick={zoomOutFully}
              >
                ×
              </button>
            </div>
          )}
          {dropText &&
            preview?.cross &&
            createPortal(
              <p
                className="radar-drop-label split-drop"
                aria-hidden="true"
                style={{ left: preview.cross.left, top: preview.cross.top }}
              >
                {dropText}
              </p>,
              document.body,
            )}
          {dropText && preview?.client && !preview.cross && (
            <p
              className="radar-drop-label"
              data-kind={
                finishing ? "finish" : dropUnchanged ? "unchanged" : "ring"
              }
              data-band={finishing ? undefined : (dropBand ?? undefined)}
              data-project={
                finishing || dropUnchanged ? undefined : dropRing?.color
              }
              data-touch={preview.touch || undefined}
              // Left of the pointer on the chart's right side, so it stays in.
              data-flip={
                preview.client.x > preview.client.width * 0.5 || undefined
              }
              style={{
                left: preview.touch
                  ? `clamp(var(--pill-half), ${preview.client.x}px, 100% - var(--pill-half))`
                  : preview.client.x,
                top: preview.client.y,
              }}
              aria-hidden="true"
            >
              {dropText}
            </p>
          )}
          {preview && !preview.touch && (
            <p className="radar-drag-hint" aria-hidden="true">
              Esc to cancel
            </p>
          )}
          {finishing && bubbleById.get(preview!.id) && (
            // Keeps the finishing bubble's look above the chart's overlays.
            <div className="radar-drag-layer" aria-hidden="true" inert>
              <svg
                className="radar-svg"
                viewBox={`${viewport.x} ${viewport.y} ${viewport.width} ${viewport.height}`}
              >
                <g transform={dragTransform}>
                  <g
                    style={
                      goal
                        ? undefined
                        : { transform: rotationTransform(CENTER) }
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
                      magnification={magnification}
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
          <div className="sr-only" aria-live="polite">
            {!goal && `${RADAR_LABELS[RADAR_BANDS[focus]]} in focus.`}
          </div>
          <div className="sr-only" aria-live="polite">
            {rimAnnouncement}
          </div>
          <div className="sr-only" aria-live="polite">
            {dropText && dropAnnouncement(dropText, Boolean(finishing))}
          </div>
          {coldStartPhase === "loading" && loadingStatus && (
            // Only a slow load says so, after about 2.5 s (a CSS delay),
            // in the radar's centre, where it moves nothing.
            <p className="radar-loading-status" role="status">
              {loadingStatus}
            </p>
          )}
          {phone && zoom.k > 1 && (
            <button
              className="radar-phone-reset"
              type="button"
              onClick={resetView}
            >
              Reset
            </button>
          )}
          {tooltip && !preview && !picking && needsTooltip(tooltip.id) && (
            <p className="radar-tooltip">{tooltip.text}</p>
          )}
          {!goal && (
            <div
              ref={bandHint}
              className="radar-band-hint"
              aria-hidden="true"
              hidden
            />
          )}
        </div>
        <div
          data-split-footer={groupIds ? true : undefined}
          className="radar-footer"
          hidden={phone && !showFinish}
          data-key-open={keyOpen || undefined}
          data-finishing={showFinish || undefined}
        >
          {
            // While a bubble moves, the Done and Won't do targets stand in
            // for the toolbar, below the rings, so they never cover a ring.
            showFinish && finishTargets(finishSubject!)
          }
          <button
            type="button"
            className="radar-key-toggle"
            aria-label="Key"
            aria-expanded={keyOpen}
            aria-controls={keyId}
            onClick={() => setKeyOpen(!keyOpen)}
          >
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx={8} cy={4.6} r={1.2} />
              <rect x={7} y={7} width={2} height={6} rx={1} />
            </svg>
          </button>
          <ul className="radar-key" id={keyId} aria-label="Key">
            {(["needs", "working", "blocked"] as const).map((state) => (
              <li key={state}>
                <svg viewBox="-9 -9 18 18" aria-hidden="true">
                  <g className="radar-state-badge" data-state={state}>
                    <circle className="radar-badge-disc" r={8} />
                    <StateGlyph state={state} r={8} />
                  </g>
                </svg>
                {KEY_NAMES[state]}
              </li>
            ))}
            <li>
              <svg viewBox="-9 -9 18 18" aria-hidden="true">
                <g className="radar-waiting-mark">
                  <WaitingGlyph />
                </g>
              </svg>
              waiting
            </li>
            {
              // The key names the ✓ token only while a bubble draws it.
              displayed.some(
                (bubble) => overviewToken(bubble)?.token.kind === "done",
              ) && (
                <li>
                  <svg
                    viewBox="-9 -9 18 18"
                    aria-hidden="true"
                    className="radar-key-done"
                  >
                    <circle r={7.5} />
                    <path d={checkPath(9)} />
                  </svg>
                  all sub-items done
                </li>
              )
            }
            {showSizeKey && (
              <li>
                <svg
                  viewBox="0 -9 40 18"
                  aria-hidden="true"
                  className="radar-key-sizes"
                >
                  <circle cx={5} r={4} />
                  <circle cx={16} r={5.5} />
                  <circle cx={31} r={7.5} />
                </svg>
                size = priority rank
              </li>
            )}
          </ul>
          {!goal && (
            // The focused band's name, and the Time bands controls that stand
            // in for the ring tags not drawn. In the toolbar, so showing them
            // never moves or resizes the drawing.
            <div className="radar-focus">
              <span className="radar-focus-caption" hidden={focus === 0}>
                Focused: {RADAR_LABELS[RADAR_BANDS[focus]]}
              </span>
              <div
                ref={bandControls}
                className="radar-band-controls"
                role="group"
                aria-label="Time bands"
              >
                {RADAR_BANDS.map((band) => {
                  // A compact ring pill with the band's item count, only for
                  // a band that holds items; a click focuses the band like
                  // its ring tag.
                  const count = bandCounts.get(band) ?? 0;
                  if (count === 0) return null;
                  return (
                    <button
                      key={band}
                      className="radar-band-shortcut"
                      type="button"
                      data-band={band}
                      title={`${RADAR_LABELS[band]}: ${count} ${count === 1 ? "item" : "items"}`}
                      aria-pressed={RADAR_BANDS[focus] === band}
                      onClick={() => focusBand(band)}
                    >
                      {RADAR_LABELS[band]}
                      <span aria-hidden="true"> · {count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {!phone && goal && openDependencies && (
            <button
              className="radar-footer-action"
              type="button"
              onClick={openDependencies}
            >
              Dependencies
            </button>
          )}
          <div
            className="radar-zoom-controls"
            aria-label="Radar zoom"
            role="group"
          >
            {!goal && (
              // Into the Today band, and back to the whole radar.
              <button
                type="button"
                className="radar-today-toggle"
                aria-label="Zoom into Today"
                aria-pressed={todayZoomed}
                title={
                  todayZoomed ? "Back to the whole radar" : "Zoom into Today"
                }
                onClick={toggleToday}
              >
                Today
              </button>
            )}
            <button
              type="button"
              aria-label="Zoom out"
              aria-keyshortcuts="- −"
              disabled={!goal && focus === 0 && zoom.k === 1}
              onClick={() => stepZoom(-1)}
            >
              −
            </button>
            <button
              type="button"
              aria-label="Reset view"
              aria-keyshortcuts="0 Home"
              title="Reset view (0)"
              onClick={resetView}
            >
              Reset
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              aria-keyshortcuts="+ ="
              disabled={!goal && zoom.k >= RADAR_MAX_SCALE}
              onClick={() => stepZoom(1)}
            >
              +
            </button>
          </div>
          {toggle}
          {!groupIds && !phone && document.fullscreenEnabled && (
            <FullScreenButton />
          )}
        </div>
      </div>
    </div>
  );
}
