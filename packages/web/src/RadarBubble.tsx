import {
  memo,
  useMemo,
  type MouseEvent,
  type PointerEvent,
  type SVGProps,
} from "react";
import type { ItemShape, ProjectColor } from "@heedwork/core";
import { shapePath, shapeTop } from "./radar-shapes";
import { workspaceInstant, type Ring } from "@heedwork/core";
import type { CanvasItem } from "@heedwork/core";
import {
  labelWidth,
  RADAR_LABEL_FONT,
  type Cell,
  type Point,
  type Position,
} from "./radar-geometry";
import {
  fitRadarLabel,
  radarLabelFont,
  radarNodeTransform,
  RADAR_LABEL_HEIGHT,
  RADAR_LABEL_WIDTH,
  radarTimeBadge,
  useRadarLabelMeasure,
} from "./radar-labels";
import { ringLabels } from "./workspace-view";

export interface Bubble {
  item: CanvasItem;
  point: Point;
  radius: number;
  scale: number;
  slot?: {
    cell: Cell;
    position: Position;
    scale: number;
    /** The largest radius at the current magnification, in scene units. */
    limit?: number;
    /** A fixed radius, where a zoomed cell has made room for it. */
    radius?: number;
  };
  visibility?: number;
  ring: Ring | null;
  rollup: Ring | null;
  opensGoal: boolean;
  /** Open prerequisites remain: drawn faded with ⧗. */
  waiting?: boolean;
  /** The last prerequisite finished within the last day. */
  ready?: boolean;
}

export function lastSeen(timestamp: string | null, now: number) {
  const minutes = Math.floor((now - workspaceInstant(timestamp)) / 60_000);
  if (!Number.isFinite(minutes)) return "Last seen unknown";
  if (minutes < 60) return `Last seen ${Math.max(0, minutes)}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? `Last seen ${hours}h ago`
    : `Last seen ${Math.floor(hours / 24)}d ago`;
}

export function bubbleDetails(
  { item, ring, rollup, waiting, ready }: Bubble,
  now: number,
  timeFormatter: Intl.DateTimeFormat,
) {
  const ghost = item.status === "done";
  const stale = ring === "stale" ? lastSeen(item.last_heartbeat_at, now) : null;
  const { badge, stamp } = radarTimeBadge(item, timeFormatter);
  const { done, total } = item.progress;
  const detail = [
    item.title,
    ghost ? "Completed" : ring && ringLabels[ring],
    !ghost && waiting && "Waiting",
    !ghost && ready && "Ready",
    stale,
    stamp,
    rollup && `Descendants: ${ringLabels[rollup]}`,
    total > 0 && `${done} of ${total} complete`,
  ]
    .filter(Boolean)
    .join(" · ");
  return { detail, stamp, badge };
}

function childCountBadge(bubble: Bubble, shape: ItemShape, scale: number) {
  if (!bubble.opensGoal || bubble.radius * scale < 14) return;
  const { done, total } = bubble.item.progress;
  const text = total > 0 ? `${done}/${total}` : "›";
  const font = 9 / scale;
  const halfWidth = (text.length * 9 * 0.6 + 10) / (2 * scale);
  const halfHeight = 7 / scale;
  return {
    text,
    font,
    halfWidth,
    halfHeight,
    x: bubble.point.x,
    y:
      bubble.point.y +
      Math.max(
        shapeTop(shape, bubble.radius),
        RADAR_LABEL_HEIGHT / (2 * scale),
      ) +
      halfHeight +
      3 / scale,
  };
}

/** A full title placed beside its bubble, in CSS pixels from its centre. */
export interface PlacedLabel {
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  /** Status, time, progress and agent, under the title. */
  detail?: string[];
  fontSize: number;
  inside?: boolean;
}

export const RadarBubbleLabel = memo(function RadarBubbleLabel({
  bubble,
  scale,
  shape,
  measure,
  placed,
  far,
  disabled,
  onPointerDown,
}: {
  bubble: Bubble;
  scale: number;
  placed?: PlacedLabel;
  /** Left out while a zoom is in progress, to keep it smooth. */
  far?: boolean;
  shape: ItemShape;
  measure: ReturnType<typeof useRadarLabelMeasure>;
  disabled?: boolean;
  onPointerDown?: (event: PointerEvent<SVGGElement>) => void;
}) {
  const text = bubble.item.short_title ?? bubble.item.title;
  const radius = bubble.radius * scale;
  const fontSize = bubble.slot ? radarLabelFont(radius) : RADAR_LABEL_FONT;
  const fit = useMemo(
    () => measure && fitRadarLabel(text, shape, radius, measure, fontSize),
    [text, shape, radius, measure, fontSize],
  );
  const width = Math.max(RADAR_LABEL_WIDTH, Math.ceil(fit?.width ?? 0) + 2);
  return (
    <g
      className="radar-bubble-label"
      data-label-for={bubble.item.id}
      data-canvas-drag
      onPointerDown={onPointerDown}
      data-backed={(placed ? !placed.inside : measure && !fit) || undefined}
      data-far={far || undefined}
      data-placed={Boolean(placed) || undefined}
      data-disabled={disabled || undefined}
      data-waiting={
        (bubble.waiting && bubble.item.status !== "done") || undefined
      }
      aria-hidden="true"
      opacity={bubble.visibility}
      style={{ transform: radarNodeTransform(bubble.point) }}
    >
      <foreignObject
        transform={`scale(${1 / scale})`}
        x={placed ? placed.x - 2 : -width / 2}
        y={placed ? placed.y : -RADAR_LABEL_HEIGHT / 2}
        width={placed ? placed.width + 4 : width}
        height={placed ? placed.height : RADAR_LABEL_HEIGHT}
      >
        <div
          className="radar-label-box"
          style={{ fontSize: placed?.fontSize ?? fit?.fontSize ?? fontSize }}
        >
          <span
            className="radar-bubble-title"
            data-fitted={Boolean(placed || fit) || undefined}
          >
            {placed
              ? placed.lines.join("\n")
              : fit
                ? fit.lines.join("\n")
                : text}
          </span>
          {placed?.detail && placed.detail.length > 0 && (
            <span className="radar-bubble-detail">
              {placed.detail.join("\n")}
            </span>
          )}
        </div>
      </foreignObject>
    </g>
  );
});

/** Circles stay circle elements; other shapes are outlines of equal area. */
export function Outline({
  shape,
  r,
  ...rest
}: { shape: ItemShape; r: number } & Omit<
  SVGProps<SVGCircleElement>,
  "r" | "ref"
>) {
  return shape === "circle" ? (
    <circle r={r} {...rest} />
  ) : (
    <path d={shapePath(shape, r)} {...(rest as SVGProps<SVGPathElement>)} />
  );
}

type RadarBadgeProject = {
  color: ProjectColor;
  code: string;
  logo?: string | null;
};

const PROJECT_BADGE_FONT = RADAR_LABEL_FONT - 2.5;
const PROJECT_LOGO_BADGE_HEIGHT = 18;
/** Widest logo shape kept on upload and shown in badges (width : height). */
export const PROJECT_LOGO_MAX_ASPECT = 3;

export function radarProjectBadgeWidth(
  project: RadarBadgeProject,
  scale: number,
) {
  const width = project.logo
    ? PROJECT_LOGO_BADGE_HEIGHT * PROJECT_LOGO_MAX_ASPECT
    : project.code.length * PROJECT_BADGE_FONT * 0.68 + 10;
  return width / scale;
}

export function RadarProjectBadge({
  project,
  scale,
  y = 0,
  alignLogoEnd,
}: {
  project: RadarBadgeProject;
  scale: number;
  y?: number;
  alignLogoEnd?: boolean;
}) {
  const font = PROJECT_BADGE_FONT / scale;
  const height = 14 / scale;
  const width = radarProjectBadgeWidth(project, scale);
  // A logo stands on its own, taller than the initials pill so it is legible.
  // The box allows wide wordmarks; the image keeps its own aspect inside it.
  const imageHeight = PROJECT_LOGO_BADGE_HEIGHT / scale;
  return (
    <g
      className="radar-project-badge"
      data-project={project.color}
      data-logo={project.logo ? "true" : undefined}
      aria-hidden="true"
      transform={y ? `translate(0,${y})` : undefined}
    >
      {project.logo ? (
        <image
          href={project.logo}
          x={-width / 2}
          y={-imageHeight / 2}
          width={width}
          height={imageHeight}
          preserveAspectRatio={alignLogoEnd ? "xMaxYMid meet" : undefined}
        />
      ) : (
        <>
          <rect
            x={-width / 2}
            y={-height / 2}
            width={width}
            height={height}
            rx={height / 2}
          />
          <text textAnchor="middle" dy="0.35em" fontSize={font}>
            {project.code}
          </text>
        </>
      )}
    </g>
  );
}

export const RadarBubble = memo(function RadarBubble({
  bubble,
  selected,
  disabled,
  live,
  now,
  labelScale: sceneScale,
  magnification = 1,
  detailed,
  project,
  showProjectBadge,
  shape = "circle",
  timeFormatter,
  onActivate,
  onGesture,
  onPriority,
  onTooltip,
  finishing,
  pulse,
}: {
  bubble: Bubble;
  selected: boolean;
  disabled?: boolean;
  live: boolean;
  now: number;
  labelScale: number;
  /** The zoom of the scene, undone here so rings and badges keep their size. */
  magnification?: number;
  /** The label carries the status, time and progress. */
  detailed?: boolean;
  project?: RadarBadgeProject;
  showProjectBadge?: boolean;
  shape?: ItemShape;
  timeFormatter: Intl.DateTimeFormat;
  onActivate: (bubble: Bubble, event?: MouseEvent<SVGElement>) => void;
  onGesture: (
    event: PointerEvent<SVGElement>,
    bubble: Bubble,
    kind: "move" | "resize",
  ) => void;
  onPriority: (id: string, priority: number) => void;
  onTooltip: (id: string, text: string | null) => void;
  /** Previews the finished look while the bubble is over a finish target. */
  finishing?: "done" | "cancelled";
  /** It became ready while the page was open: its ready ring pulses once. */
  pulse?: boolean;
}) {
  const { item, point } = bubble;
  const radius = bubble.radius * magnification;
  const labelScale = sceneScale / magnification;
  const ring = finishing ? null : bubble.ring;
  const rollup = finishing ? null : bubble.rollup;
  const ghost = item.status === "done";
  const waiting = Boolean(bubble.waiting && !ghost && !finishing);
  const ready = Boolean(bubble.ready && !ghost && !finishing);
  const showResize = selected && live && !ghost;
  const { detail, stamp, badge } = bubbleDetails(bubble, now, timeFormatter);
  const { done, total } = item.progress;
  const progressRadius = radius + (ring ? 5 : 2);
  const handle = (radius + 6) / Math.SQRT2;
  const top = shapeTop(shape, radius);
  const badgeTop = top + (ring ? 3 : 0);
  // The small marks need room on screen.
  const roomy = radius * labelScale >= 14;
  const markFont = (RADAR_LABEL_FONT - 2.5) / labelScale;
  const readyRadius = radius + (ring ? 6 : 4);
  const childBadge =
    finishing || detailed
      ? undefined
      : childCountBadge({ ...bubble, radius }, shape, labelScale);
  const badgeBottom = childBadge
    ? childBadge.y - point.y + childBadge.halfHeight
    : Math.max(top, RADAR_LABEL_HEIGHT / (2 * labelScale));
  const timeFont = 9 / labelScale;
  const timeText = finishing || detailed ? null : roomy ? stamp : badge;
  const timeWidth = timeText
    ? labelWidth(timeText, timeFont) + 10 / labelScale
    : 0;
  const readyChipTop = badgeBottom + (timeText ? 16 / labelScale : 0);

  return (
    <g
      className="radar-node"
      opacity={finishing ? undefined : bubble.visibility}
      transform={`translate(${point.x},${point.y})`}
      style={{ transform: radarNodeTransform(point, 1 / magnification) }}
    >
      <g
        data-canvas-drag
        data-radar-bubble={item.id}
        className="radar-bubble"
        data-project={project?.color}
        data-ghost={ghost || Boolean(finishing)}
        data-finishing={finishing}
        data-waiting={waiting || undefined}
        data-ready={ready || undefined}
        role="button"
        tabIndex={0}
        aria-label={item.title}
        aria-description={detail}
        aria-pressed={selected}
        aria-disabled={disabled || undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (!disabled) onActivate(bubble, event);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (!disabled) onActivate(bubble);
          }
        }}
        onPointerDown={(event) =>
          live && !ghost && onGesture(event, bubble, "move")
        }
        onPointerEnter={(event) => {
          if (event.pointerType !== "touch") onTooltip(item.id, detail);
        }}
        onPointerLeave={() => onTooltip(item.id, null)}
        onFocus={() => onTooltip(item.id, detail)}
        onBlur={() => onTooltip(item.id, null)}
      >
        <title>{detail}</title>
        {ring === "live" && (
          <Outline shape={shape} className="radar-pulse" r={radius + 3} />
        )}
        {rollup && (
          <Outline
            shape={shape}
            className="radar-state radar-rollup"
            data-ring={rollup}
            r={radius + (ring ? 9 : 6)}
          />
        )}
        {ring && (
          <Outline
            shape={shape}
            className="radar-state"
            data-ring={ring}
            r={radius + 3}
          />
        )}
        {finishing === "done" && (
          <Outline shape={shape} className="radar-finish-ring" r={radius + 3} />
        )}
        {ready && (
          <Outline
            shape={shape}
            className="radar-ready-ring"
            data-pulse={pulse || undefined}
            r={readyRadius}
          />
        )}
        <Outline
          shape={shape}
          r={radius}
          className="radar-disc"
          data-project={project?.color}
        />
        {selected && (
          <Outline
            shape={shape}
            r={radius + (rollup ? 13 : 8)}
            className="radar-selection"
          />
        )}
        {total > 0 && (
          <>
            <Outline
              shape={shape}
              r={progressRadius}
              className="radar-progress-track"
            />
            {done > 0 && (
              <Outline
                shape={shape}
                r={progressRadius}
                className="radar-progress"
                pathLength={1}
                strokeDasharray={`${done / total} 1`}
                // A circle starts at three o'clock; turn it to twelve.
                transform={shape === "circle" ? "rotate(-90)" : undefined}
              />
            )}
          </>
        )}
        {/* Too small a bubble keeps only the tint; a badge would cover it. */}
        {showProjectBadge && project && roomy && !finishing && (
          <g transform={`translate(0,${-badgeTop})`}>
            <RadarProjectBadge project={project} scale={labelScale} />
          </g>
        )}
        {timeText && (
          <g
            className="radar-time-badge"
            aria-hidden="true"
            transform={`translate(0,${badgeBottom + 9 / labelScale})`}
          >
            <rect
              x={-timeWidth / 2}
              y={-6 / labelScale}
              width={timeWidth}
              height={12 / labelScale}
              rx={4 / labelScale}
            />
            <text textAnchor="middle" dy="0.35em" fontSize={timeFont}>
              {timeText}
            </text>
          </g>
        )}
        {waiting && roomy && !detailed && (
          <g
            className="radar-waiting-mark"
            data-glyph="⧗"
            aria-hidden="true"
            transform={`translate(${(childBadge?.halfWidth ?? timeWidth / 2) + markFont},${Math.max(top, 21 / labelScale)})`}
          >
            <circle r={markFont * 0.85} />
            {/* ⧗ drawn, since few fonts carry the glyph. */}
            <path
              d={`M ${-markFont * 0.36} ${-markFont * 0.46} H ${markFont * 0.36} L ${-markFont * 0.36} ${markFont * 0.46} H ${markFont * 0.36} Z`}
            />
          </g>
        )}
        {ready && roomy && !detailed && (
          <text
            className="radar-ready-chip"
            textAnchor="middle"
            y={readyChipTop + 4 / labelScale + markFont / 2}
            dy="0.35em"
            fontSize={markFont}
            aria-hidden="true"
          >
            READY
          </text>
        )}
        {childBadge && (
          <g
            className="radar-child-count"
            transform={`translate(0,${childBadge.y - point.y})`}
            aria-hidden="true"
          >
            <rect
              x={-childBadge.halfWidth}
              y={-childBadge.halfHeight}
              width={2 * childBadge.halfWidth}
              height={2 * childBadge.halfHeight}
              rx={childBadge.halfHeight}
            />
            <text textAnchor="middle" dy="0.35em" fontSize={childBadge.font}>
              {childBadge.text}
            </text>
          </g>
        )}
      </g>
      {showResize && (
        <g
          className="radar-resize"
          data-canvas-drag
          data-radar-resize
          role="slider"
          tabIndex={0}
          aria-label={`Priority for ${item.title}`}
          aria-valuemin={1}
          aria-valuemax={10}
          aria-valuenow={item.priority}
          transform={`translate(${handle},${handle})`}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => onGesture(event, bubble, "resize")}
          onKeyDown={(event) => {
            const steps: Record<string, number> = {
              ArrowRight: 1,
              ArrowUp: 1,
              ArrowLeft: -1,
              ArrowDown: -1,
            };
            const priority =
              event.key === "Home"
                ? 1
                : event.key === "End"
                  ? 10
                  : item.priority + (steps[event.key] ?? 0);
            if (
              event.key === "Home" ||
              event.key === "End" ||
              event.key in steps
            ) {
              event.preventDefault();
              const next = Math.min(10, Math.max(1, priority));
              if (next !== item.priority) onPriority(item.id, next);
            }
          }}
        >
          <title>Drag to resize</title>
          <circle r={12} fill="transparent" />
          <circle className="radar-handle" r={5} />
        </g>
      )}
    </g>
  );
});
