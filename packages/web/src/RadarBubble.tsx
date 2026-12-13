import { rotatePoint } from "./radar-zoom";
import {
  memo,
  useMemo,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type SVGProps,
} from "react";
import type { ItemShape, ProjectColor } from "@heedwork/core";
import {
  PROJECT_BADGE,
  projectBadgeWidth,
  projectLogoBadgeSize,
  useLogoMark,
} from "./project-logo";
import { shapePath, shapeTop } from "./radar-shapes";
import { coldStartStyle, type ColdStartSettle } from "./radar-cold-start";
import {
  isBlocked,
  isLive,
  isStale,
  workspaceInstant,
  type Ring,
} from "@heedwork/core";
import type { CanvasItem } from "@heedwork/core";
import {
  badgeCircle,
  LABEL_GAP_BELOW,
  LABEL_GAP_SIDE,
  labelAboveOffset,
  labelWidth,
  RADAR_LABEL_FONT,
  STATE_BADGE_RADIUS,
  type Cell,
  type LabelSide,
  type Point,
  type Position,
  type RadialBounds,
} from "./radar-geometry";
import {
  fitRadarLabel,
  ITEM_LABEL,
  radarLabelFont,
  radarNodeTransform,
  RADAR_LABEL_HEIGHT,
  RADAR_LABEL_WIDTH,
  radarTimeBadge,
  RIM_LABEL,
  rimBadgeWidth,
  useRadarLabelMeasure,
  type ItemLabelText,
} from "./radar-labels";
import { ringLabels } from "./workspace-view";
import type { BubbleToken } from "./radar-token";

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
    /** The band as packed, which the bubble shrinks against. */
    base?: RadialBounds;
  };
  visibility?: number;
  ring: Ring | null;
  rollup: Ring | null;
  /** The most urgent badge among its descendants; see `rollUpBadge`. */
  rollupBadge?: StateBadge | null;
  opensGoal: boolean;
  /** Open prerequisites remain: drawn faded with ⧗. */
  waiting?: boolean;
  /** The last prerequisite finished within the last day. */
  ready?: boolean;
}

/** The one state an item's corner badge shows, if any. */
export type StateBadge = "needs" | "working" | "blocked";

/**
 * The most urgent badge among an item's descendants: needs you (a handoff or
 * stalled agent work), then blocked, then working. A reopened descendant has no
 * badge of its own, so unlike the roll-up ring it never hides a blocked or
 * working one.
 */
export function rollUpBadge(
  item: Pick<CanvasItem, "id">,
  items: readonly CanvasItem[],
  now: number,
): StateBadge | null {
  const parents = new Map(items.map((child) => [child.id, child.parent_id]));
  const descendants = items.filter((child) => {
    let parent = child.parent_id;
    while (parent !== null) {
      if (parent === item.id) return true;
      parent = parents.get(parent) ?? null;
    }
    return false;
  });
  const checks: [StateBadge, (child: CanvasItem) => boolean][] = [
    ["needs", (child) => child.handoff === 1 || isStale(child, now)],
    ["blocked", (child) => isBlocked(child)],
    ["working", (child) => isLive(child, now)],
  ];
  return checks.find(([, check]) => descendants.some(check))?.[0] ?? null;
}

/**
 * An item's corner badge: it needs a human (a handoff or stalled agent work),
 * an agent is working on it right now, or it is blocked. A parent with none of
 * its own shows its most urgent descendant's (`rollUpBadge`).
 */
export function stateBadge(
  item: CanvasItem,
  ring: Ring | null,
  rollup: StateBadge | null | undefined,
  now: number,
): StateBadge | null {
  if (item.status === "done") return null;
  const own =
    ring === "handoff" || ring === "stale"
      ? "needs"
      : isBlocked(item)
        ? "blocked"
        : isLive(item, now)
          ? "working"
          : null;
  return own ?? rollup ?? null;
}

const STATE_NAMES: Record<StateBadge, string> = {
  needs: "Needs you",
  working: "Agent working",
  blocked: "Blocked",
};

/** An hourglass shared by the key and bubble, in screen pixels. */
export function WaitingGlyph() {
  return (
    <>
      <circle r={7.5} />
      <path d="M -4 -5 H 4 L -4 5 H 4 Z" />
    </>
  );
}

/** The badge's glyph, drawn in white so it reads without its colour. */
export function StateGlyph({ state, r }: { state: StateBadge; r: number }) {
  const k = r / STATE_BADGE_RADIUS;
  if (state === "needs")
    return (
      <text textAnchor="middle" dy="0.36em" fontSize={12 * k}>
        !
      </text>
    );
  if (state === "working")
    return (
      <path
        d={`M ${-2.5 * k} ${-4 * k} L ${4 * k} 0 L ${-2.5 * k} ${4 * k} Z`}
      />
    );
  return (
    <>
      <rect
        x={-3.7 * k}
        y={-0.8 * k}
        width={7.4 * k}
        height={5.3 * k}
        rx={1 * k}
      />
      <path
        className="radar-badge-shackle"
        d={`M ${-2.3 * k} ${-0.6 * k} V ${-2.1 * k} a ${2.3 * k} ${2.3 * k} 0 0 1 ${4.6 * k} 0 V ${-0.6 * k}`}
        strokeWidth={1.4 * k}
      />
    </>
  );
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

/** A check mark about `size` across, centred on the bubble. */
export function checkPath(size: number) {
  const h = size / 2;
  const round = (value: number) => Math.round(value * 100) / 100;
  return `M ${round(-h * 0.8)} ${round(h * 0.05)} L ${round(-h * 0.25)} ${round(h * 0.55)} L ${round(h * 0.8)} ${round(-h * 0.5)}`;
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
  selected,
  highlighted,
  dimmed,
  disabled,
  onPointerDown,
  settle,
}: {
  bubble: Bubble;
  scale: number;
  placed?: PlacedLabel;
  /** The radar's cold start: the label fades in with its bubble. */
  settle?: ColdStartSettle;
  /** Keeps the label at full strength while the others dim. */
  selected?: boolean;
  /** Ringed by the host, as if selected: it does not dim either. */
  highlighted?: boolean;
  /** Drawn at half strength at the host's request. */
  dimmed?: boolean;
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
      data-selected={selected || undefined}
      data-highlighted={highlighted || undefined}
      data-dimmed={(dimmed && !highlighted) || undefined}
      data-disabled={disabled || undefined}
      data-waiting={
        (bubble.waiting && bubble.item.status !== "done") || undefined
      }
      aria-hidden="true"
      opacity={bubble.visibility}
      data-settle={settle ? "" : undefined}
      style={{
        transform: radarNodeTransform(bubble.point),
        ...coldStartStyle(settle),
      }}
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

/**
 * An overview label: Today's under its bubble, up to two lines with a mono
 * sub-line; the outer rings' beside it, one muted line, or where neither side
 * has room, above or below it. Drawn
 * with a halo in the band's colour instead of a box.
 */
export const RadarItemLabel = memo(function RadarItemLabel({
  bubble,
  scale,
  text,
  side,
  offsetX = 0,
  labelTop,
  selected,
  highlighted,
  dimmed,
  far,
  disabled,
  onPointerDown,
  settle,
}: {
  bubble: Bubble;
  /** CSS pixels per scene unit. */
  scale: number;
  text: ItemLabelText;
  side: LabelSide;
  /** Keep a full selected title on screen near a phone edge. */
  offsetX?: number;
  labelTop?: number;
  /** The radar's cold start: the label fades in with its bubble. */
  settle?: ColdStartSettle;
  selected?: boolean;
  highlighted?: boolean;
  dimmed?: boolean;
  far?: boolean;
  disabled?: boolean;
  onPointerDown?: (event: PointerEvent<SVGGElement>) => void;
}) {
  const radius = bubble.radius * scale;
  const style = ITEM_LABEL[text.kind];
  // Centred under or above the bubble, or beside it.
  const below = side === "below" || side === "above";
  const top =
    labelTop ??
    (side === "above"
      ? -labelAboveOffset(radius) - text.height
      : radius + LABEL_GAP_BELOW);
  const x = below
    ? offsetX
    : (side === "right" ? 1 : -1) * (radius + LABEL_GAP_SIDE);
  // Baselines: lines stack under or above the bubble, or one line beside its
  // middle.
  const baseline = (line: number) =>
    below
      ? top + line * style.line + style.line * 0.78
      : style.font * 0.36 + (line - (text.lines.length - 1) / 2) * style.line;
  return (
    <g
      className="radar-bubble-label radar-item-label"
      data-label-for={bubble.item.id}
      data-canvas-drag
      data-kind={text.kind}
      data-band={bubble.slot?.cell.band}
      data-side={side}
      data-selected={selected || undefined}
      data-highlighted={highlighted || undefined}
      data-dimmed={(dimmed && !highlighted) || undefined}
      data-far={far || undefined}
      data-disabled={disabled || undefined}
      data-waiting={
        (bubble.waiting && bubble.item.status !== "done") || undefined
      }
      onPointerDown={onPointerDown}
      aria-hidden="true"
      // No depth fade at rest: the outer rings' --muted titles keep AA
      // contrast (only selection dimming lowers them).
      data-settle={settle ? "" : undefined}
      style={{
        transform: radarNodeTransform(bubble.point),
        ...coldStartStyle(settle),
      }}
    >
      <g transform={`scale(${1 / scale})`}>
        <text
          className="radar-item-title"
          x={x}
          fontSize={style.font}
          textAnchor={below ? "middle" : side === "right" ? "start" : "end"}
        >
          {text.lines.map((line, index) => (
            <tspan key={index} x={x} y={baseline(index)}>
              {line}
            </tspan>
          ))}
        </text>
        {text.sub && below && (
          <text
            className="radar-item-sub"
            x={0}
            y={top + text.lines.length * style.line + ITEM_LABEL.sub.line * 0.8}
            fontSize={ITEM_LABEL.sub.font}
            textAnchor="middle"
          >
            {text.sub}
          </text>
        )}
      </g>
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
/** Widest logo shape kept on upload and shown in badges (width : height). */
export const PROJECT_LOGO_MAX_ASPECT = 3;

export function radarProjectBadgeWidth(
  project: Pick<RadarBadgeProject, "code" | "logo">,
  scale: number,
  rim = false,
) {
  // A logo badge is as wide as the code badge it stands for, growing only
  // for a wide logo.
  const code = project.code.length * PROJECT_BADGE_FONT * 0.68 + 10;
  const width = rim
    ? rimBadgeWidth(project.code, project.logo)
    : project.logo
      ? Math.max(
          code,
          projectBadgeWidth(project.code, project.logo) * BUBBLE_BADGE_SHARE,
        )
      : code;
  return width / scale;
}

/** A bubble's badge is 14 px tall, this share of the 18 px rim and list pill. */
const BUBBLE_BADGE_SHARE = 14 / PROJECT_BADGE.height;

export function RadarProjectBadge({
  project,
  scale,
  y = 0,
  rim,
}: {
  /** Inbox has no colour: its tag is neutral. */
  project: Omit<RadarBadgeProject, "color"> & { color?: ProjectColor };
  scale: number;
  y?: number;
  /** The larger code tag beside a project label outside the circle. */
  rim?: boolean;
}) {
  const font = (rim ? 10 : PROJECT_BADGE_FONT) / scale;
  const height = (rim ? RIM_LABEL.badgeHeight : 14) / scale;
  const width = radarProjectBadgeWidth(project, scale, rim);
  // A logo is the list badge's pill: the project colour, with the logo in
  // the badge's ink when it is a one-colour transparent mark, otherwise in
  // its own colours, scaled to the badge's height.
  const unit = height / PROJECT_BADGE.height;
  const logo = project.logo ? projectLogoBadgeSize(project.logo) : null;
  const mark = useLogoMark(project.logo);
  return (
    <g
      className="radar-project-badge"
      data-project={project.color}
      data-rim={rim || undefined}
      data-logo={project.logo ? "true" : undefined}
      aria-hidden="true"
      transform={y ? `translate(0,${y})` : undefined}
    >
      <rect
        x={-width / 2}
        y={-height / 2}
        width={width}
        height={height}
        rx={rim ? 4 * unit : height / 2}
      />
      {logo ? (
        <image
          className="radar-project-logo"
          data-mark={mark || undefined}
          href={project.logo!}
          x={(-logo.width * unit) / 2}
          y={(-logo.height * unit) / 2}
          width={logo.width * unit}
          height={logo.height * unit}
        />
      ) : (
        <text textAnchor="middle" dy="0.35em" fontSize={font}>
          {project.code}
        </text>
      )}
    </g>
  );
}

export const RadarBubble = memo(function RadarBubble({
  bubble,
  selected,
  highlighted,
  dimmed,
  disabled,
  live,
  now,
  labelScale: sceneScale,
  magnification = 1,
  detailed,
  compact,
  outer,
  project,
  showProjectBadge,
  rimBadge,
  rimRotation = 0,
  shape = "circle",
  timeFormatter,
  onActivate,
  onGesture,
  onPriority,
  onTooltip,
  finishing,
  pulse,
  token,
  settle,
}: {
  bubble: Bubble;
  selected: boolean;
  /** Ringed as if selected, at the host's request (a review's current item). */
  highlighted?: boolean;
  /** Drawn at half strength at the host's request. */
  dimmed?: boolean;
  disabled?: boolean;
  live: boolean;
  now: number;
  labelScale: number;
  /** The zoom of the scene, undone here so rings and badges keep their size. */
  magnification?: number;
  /** The label carries the status, time and progress. */
  detailed?: boolean;
  /** An overview bubble whose label carries progress and time. */
  compact?: boolean;
  /** In an outer ring: a lighter tint. */
  outer?: boolean;
  project?: RadarBadgeProject;
  showProjectBadge?: boolean;
  rimBadge?: Point;
  rimRotation?: number;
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
  /** It became ready while the page was open: it pulses once. */
  pulse?: boolean;
  /**
   * The overview's one token inside the outline, centred, with its font in
   * CSS pixels: progress ("1/3", "✓") or a time ("14:00", "by 14:00").
   */
  token?: { token: BubbleToken; font: number };
  /**
   * The radar's cold start: the bubble settles in from just outside its spot
   * (see `radar-cold-start.ts`).
   */
  settle?: ColdStartSettle;
}) {
  const { item, point } = bubble;
  const radius = bubble.radius * magnification;
  const labelScale = sceneScale / magnification;
  const ghost = item.status === "done";
  const state = finishing
    ? null
    : stateBadge(item, bubble.ring, bubble.rollupBadge, now);
  const waiting = Boolean(bubble.waiting && !ghost && !finishing);
  const ready = Boolean(bubble.ready && !ghost && !finishing);
  const showResize = selected && live && !ghost;
  const ringed = selected || Boolean(highlighted);
  const { detail, stamp, badge } = bubbleDetails(bubble, now, timeFormatter);
  const { done, total } = item.progress;
  const px = 1 / labelScale;
  const progressRadius = radius + 2 * px;

  const top = shapeTop(shape, radius);
  // The small marks need room on screen.
  const roomy = radius * labelScale >= 14;
  const markFont = (RADAR_LABEL_FONT - 2.5) / labelScale;
  const readyRadius = radius + 4 * px;
  const childBadge =
    finishing || detailed || compact
      ? undefined
      : childCountBadge({ ...bubble, radius }, shape, labelScale);
  const badgeBottom = childBadge
    ? childBadge.y - point.y + childBadge.halfHeight
    : Math.max(top, RADAR_LABEL_HEIGHT / (2 * labelScale));
  const timeFont = 9 / labelScale;
  const timeText =
    finishing || detailed || compact ? null : roomy ? stamp : badge;
  const timeWidth = timeText
    ? labelWidth(timeText, timeFont) + 10 / labelScale
    : 0;
  const readyChipTop = badgeBottom + (timeText ? 16 / labelScale : 0);
  const corner = state && badgeCircle({ x: 0, y: 0 }, radius, px);
  if (corner && state === "needs" && rimBadge) {
    const origin = rotatePoint(point, rimRotation);
    corner.x = rimBadge.x - origin.x;
    corner.y = rimBadge.y - origin.y;
  }

  return (
    <g
      className="radar-node"
      data-band={bubble.slot?.cell.band}
      data-selected={selected || undefined}
      data-highlighted={highlighted || undefined}
      data-dimmed={(dimmed && !highlighted) || undefined}
      opacity={finishing ? undefined : bubble.visibility}
      transform={`translate(${point.x},${point.y})`}
      data-settle={settle ? "" : undefined}
      style={{
        transform: radarNodeTransform(point, 1 / magnification),
        ...coldStartStyle(settle),
      }}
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
        // Without a ready ring, the overview pulses the bubble's own outline.
        data-pulse={(compact && ready && pulse) || undefined}
        data-state={state ?? undefined}
        data-outer={outer || undefined}
        role="button"
        tabIndex={0}
        aria-label={item.title}
        aria-description={
          state && !detail.includes(STATE_NAMES[state])
            ? `${detail} · ${STATE_NAMES[state]}`
            : detail
        }
        aria-pressed={selected}
        aria-disabled={disabled || undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (!disabled) onActivate(bubble, event);
        }}
        onKeyDown={(event) => {
          if (showResize) priorityKey(event, item, onPriority);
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
        {finishing === "done" && (
          <Outline shape={shape} className="radar-finish-ring" r={radius + 3} />
        )}
        {/* The overview shows "ready" in the label's sub-line instead, and a
            selected bubble keeps only its selection ring. */}
        {ready && !compact && !ringed && (
          <Outline
            shape={shape}
            className="radar-ready-ring"
            data-pulse={pulse || undefined}
            r={readyRadius}
          />
        )}
        {ringed && (
          // A crisp ring with a gap in the card colour, and nothing stacked.
          <>
            <Outline
              shape={shape}
              r={radius + 2.5 * px}
              className="radar-selection-gap"
            />
            <Outline
              shape={shape}
              r={radius + 5 * px}
              className="radar-selection"
            />
          </>
        )}
        <Outline
          shape={shape}
          r={radius}
          className="radar-disc"
          data-project={project?.color}
        />
        {/* The overview draws the outline itself as the progress ring: the
            done share in a stronger stroke, starting at twelve o'clock. */}
        {total > 0 && compact && done > 0 && !ghost && !finishing && (
          <Outline
            shape={shape}
            r={radius}
            className="radar-progress-ring"
            data-project={project?.color}
            data-full={done >= total || undefined}
            pathLength={1}
            strokeDasharray={done >= total ? undefined : `${done / total} 1`}
            transform={shape === "circle" ? "rotate(-90)" : undefined}
          />
        )}
        {token &&
          !finishing &&
          (token.token.kind === "done" ? (
            // "✓" drawn, since a font's glyph is small and thin.
            <path
              className="radar-bubble-token"
              data-kind="done"
              data-glyph={token.token.text}
              aria-hidden="true"
              d={checkPath(token.font / labelScale)}
              strokeWidth={Math.max(1.75, token.font * 0.16)}
            />
          ) : (
            <text
              className="radar-bubble-token"
              data-kind={token.token.kind}
              textAnchor="middle"
              dy="0.35em"
              fontSize={token.font / labelScale}
              aria-hidden="true"
            >
              {token.token.text}
            </text>
          ))}
        {total > 0 && !compact && (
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
          <g transform={`translate(0,${-top})`}>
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
        {/* A blocked bubble's padlock already says it waits, and a ringed one
            keeps its selection ring clean: no dark mark on either. */}
        {waiting &&
          (roomy || compact) &&
          !detailed &&
          !ringed &&
          state !== "blocked" && (
            <g
              className="radar-waiting-mark"
              data-glyph="⧗"
              aria-hidden="true"
              transform={
                compact
                  ? // A small mark at the lower left, opposite the state badge.
                    `translate(${-radius * 0.72},${radius * 0.72}) scale(${px})`
                  : `translate(${(childBadge?.halfWidth ?? timeWidth / 2) + markFont},${Math.max(top, 21 / labelScale)}) scale(${px})`
              }
            >
              <WaitingGlyph />
            </g>
          )}
        {ready && roomy && !detailed && !compact && (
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
        {state && corner && (
          <g
            className="radar-state-badge"
            data-state={state}
            aria-hidden="true"
            transform={`translate(${corner.x},${corner.y})`}
          >
            {state === "working" && (
              <circle className="radar-badge-pulse" r={corner.r} />
            )}
            <circle className="radar-badge-disc" r={corner.r} />
            <StateGlyph state={state} r={corner.r} />
          </g>
        )}
      </g>
    </g>
  );
});

function priorityKey(
  event: KeyboardEvent<SVGElement>,
  item: CanvasItem,
  onPriority: (id: string, priority: number) => void,
) {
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
  if (event.key === "Home" || event.key === "End" || event.key in steps) {
    event.preventDefault();
    event.stopPropagation();
    const next = Math.min(10, Math.max(1, priority));
    if (next !== item.priority) onPriority(item.id, next);
  }
}

// Draw this in the scene after all labels, not inside the bubble they cover.
// Its coordinates are scene units; the target and knob are sized in CSS pixels.
export function RadarResize({
  bubble,
  screenScale,
  onGesture,
  onPriority,
}: {
  bubble: Bubble;
  screenScale: number;
  onGesture: (
    event: PointerEvent<SVGElement>,
    bubble: Bubble,
    kind: "resize",
  ) => void;
  onPriority: (id: string, priority: number) => void;
}) {
  const { item, point, radius } = bubble;
  // At tiny sizes leave the centre available for selection and moving.
  const handle =
    Math.max(radius + 6 / screenScale, 16 / screenScale) / Math.SQRT2;
  return (
    <g
      className="radar-resize-anchor"
      transform={`translate(${point.x},${point.y})`}
      style={{ transform: radarNodeTransform(point) }}
    >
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
        onKeyDown={(event) => priorityKey(event, item, onPriority)}
      >
        <title>Drag to resize</title>
        <circle r={13 / screenScale} fill="transparent" />
        <circle className="radar-handle" r={5 / screenScale} />
      </g>
    </g>
  );
}
