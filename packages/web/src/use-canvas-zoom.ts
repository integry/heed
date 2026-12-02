import { select as d3Select } from "d3-selection";
import {
  zoom,
  zoomIdentity,
  zoomTransform,
  type ZoomBehavior,
  type ZoomTransform,
} from "d3-zoom";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import type { Point } from "./radar-geometry";
import { RADAR_MAX_SCALE } from "./radar-zoom";

const MIN_SCALE = 0.65;
const MAX_SCALE = 6;
const WHEEL_IDLE_MS = 350;
const PINCH_FACTOR = 1.12;
/** How far fingers spread before a pinch starts to magnify. */
const PINCH_START = 1.03;
const RADAR_ZOOM_MS = 250;
/** A wheel or pinch has settled after this long without another event. */
const SETTLE_MS = 140;
const PAN_DECAY_MS = 220;

function touchDistance(touches: TouchList) {
  return Math.hypot(
    touches[0].clientX - touches[1].clientX,
    touches[0].clientY - touches[1].clientY,
  );
}

function touchMiddle(touches: TouchList): Point {
  return {
    x: (touches[0].clientX + touches[1].clientX) / 2,
    y: (touches[0].clientY + touches[1].clientY) / 2,
  };
}

/** The magnification of one wheel event; a trackpad pinch reports ctrl+wheel. */
export function wheelFactor(event: WheelEvent) {
  const unit = event.deltaMode === 1 ? 20 : event.deltaMode ? 400 : 1;
  return 2 ** (-event.deltaY * unit * (event.ctrlKey ? 0.02 : 0.003));
}

export type RadarZoomGesture = {
  /** Whether a gesture over the globe magnifies, or would step the focus ring. */
  magnifies: (direction: -1 | 1, client: Point) => boolean;
  step: (direction: -1 | 1, client: Point) => void;
  /** Magnifies about a point by a factor of the current scale. */
  magnify: (factor: number, client: Point) => void;
  /** Starts a pinch; the returned function follows the fingers. */
  pinch: (client: Point) => (factor: number, client: Point) => void;
  settle: () => void;
};

/**
 * Wheel and pinch over the radar. A gesture either magnifies continuously or
 * moves the focus ring one step; which one is decided as it starts.
 */
export function useRadarZoom(
  svg: RefObject<SVGSVGElement | null>,
  inGoal: boolean,
  dragging: () => boolean,
  gesture: RadarZoomGesture,
) {
  const overview = useEffectEvent(() => !inGoal);
  const magnifies = useEffectEvent(gesture.magnifies);
  const stepZoom = useEffectEvent(gesture.step);
  const magnify = useEffectEvent(gesture.magnify);
  const startPinch = useEffectEvent(gesture.pinch);
  const settle = useEffectEvent(gesture.settle);
  useEffect(() => {
    const element = svg.current!;
    let lastWheel = -Infinity;
    let wheelMode: "pass" | "done" | "magnify" = "pass";
    let pinchStart = 0;
    let pinchHandled = false;
    // Lifting one finger of a pinch must not pan from a stale position.
    let pinched = false;
    let follow: ReturnType<typeof startPinch> | undefined;

    function wheel(event: WheelEvent) {
      if (!event.deltaY) return;
      const client = { x: event.clientX, y: event.clientY };
      const direction = event.deltaY < 0 ? 1 : -1;
      const now = performance.now();
      const fresh = now - lastWheel >= WHEEL_IDLE_MS;
      lastWheel = now;
      if (fresh) {
        wheelMode = "done";
        if (!dragging()) {
          if (!overview()) {
            if (direction > 0) wheelMode = "pass";
            else stepZoom(direction, client);
          } else if (magnifies(direction, client)) wheelMode = "magnify";
          else stepZoom(direction, client);
        }
      }
      if (wheelMode === "pass") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (wheelMode === "magnify" && overview() && !dragging())
        magnify(wheelFactor(event), client);
    }

    function touchStart(event: TouchEvent) {
      if (event.touches.length === 2) {
        pinchStart = touchDistance(event.touches);
        pinchHandled = false;
        follow = undefined;
      }
    }

    function touchMove(event: TouchEvent) {
      if (event.touches.length !== 2 || !pinchStart) {
        if (pinched && overview()) event.stopImmediatePropagation();
        return;
      }
      const spread = touchDistance(event.touches);
      const factor = spread / pinchStart;
      const direction =
        factor >= PINCH_START ? 1 : factor <= 1 / PINCH_START ? -1 : 0;
      const past = factor >= PINCH_FACTOR || factor <= 1 / PINCH_FACTOR;
      const canStep = overview() || direction < 0;
      if (overview() || pinchHandled || (direction && past && canStep)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        pinched = true;
      }
      if (dragging()) return;
      const client = touchMiddle(event.touches);
      if (follow) {
        if (overview()) follow(factor, client);
        return;
      }
      if (pinchHandled || !direction) return;
      if (overview() && magnifies(direction, client)) {
        // Measure from here, so magnification starts without a jump.
        pinchStart = spread;
        follow = startPinch(client);
      } else if (past && canStep) {
        pinchHandled = true;
        stepZoom(direction, client);
      }
    }

    function touchEnd(event: TouchEvent) {
      if (event.touches.length < 2) {
        pinchStart = 0;
        if (follow) settle();
        follow = undefined;
      }
      if (event.touches.length === 0) pinched = false;
    }

    element.addEventListener("wheel", wheel, { capture: true, passive: false });
    element.addEventListener("touchstart", touchStart, true);
    element.addEventListener("touchmove", touchMove, {
      capture: true,
      passive: false,
    });
    element.addEventListener("touchend", touchEnd, true);
    element.addEventListener("touchcancel", touchEnd, true);
    return () => {
      element.removeEventListener("wheel", wheel, true);
      element.removeEventListener("touchstart", touchStart, true);
      element.removeEventListener("touchmove", touchMove, true);
      element.removeEventListener("touchend", touchEnd, true);
      element.removeEventListener("touchcancel", touchEnd, true);
    };
  }, [svg, dragging]);
}

export function useCanvasZoom<
  Canvas extends SVGSVGElement | HTMLElement = SVGSVGElement,
  Layer extends SVGElement | HTMLElement = SVGGElement,
>(
  width: number,
  height: number,
  viewId: string | null,
  dragging: () => boolean,
  {
    doubleTapZoom = true,
    enabled = true,
    panOnly = false,
    x = 0,
    y = 0,
    onZoom,
    onPan,
    onSettle,
  }: {
    doubleTapZoom?: boolean;
    enabled?: boolean;
    panOnly?: boolean;
    x?: number;
    y?: number;
    onZoom?: (transform: ZoomTransform) => void;
    /** The user moved a pan-only canvas. */
    onPan?: () => void;
    /** A pan, gesture or animation came to rest. Must be stable. */
    onSettle?: (transform: ZoomTransform) => void;
  } = {},
) {
  const svg = useRef<Canvas>(null);
  const layer = useRef<Layer>(null);
  const behavior = useRef<ZoomBehavior<Canvas, unknown>>(null);
  const animation = useRef<{ frame: number; scale: number } | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const canZoom = useEffectEvent(() => enabled);
  const panned = useEffectEvent(() => onPan?.());
  const extent: [[number, number], [number, number]] = [
    [x, y],
    [x + width, y + height],
  ];

  function stopZoomAnimation() {
    if (animation.current) cancelAnimationFrame(animation.current.frame);
    animation.current = null;
  }

  function settle() {
    clearTimeout(settleTimer.current);
    if (svg.current) onSettle?.(zoomTransform(svg.current));
  }

  /** Reports the zoom once no further event follows. */
  function settleSoon() {
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(settle, SETTLE_MS);
  }

  useLayoutEffect(() => {
    const element = svg.current!;
    const scene = layer.current!;
    const canvas = d3Select(element);
    let samples: { x: number; y: number; time: number }[] = [];
    const control = zoom<Canvas, unknown>()
      .extent([
        [x, y],
        [x + width, y + height],
      ])
      .translateExtent(
        panOnly
          ? [
              [x, y],
              [x + width, y + height],
            ]
          : [
              [x - width / 2, y - height / 2],
              [x + width * 1.5, y + height * 1.5],
            ],
      )
      .scaleExtent([MIN_SCALE, MAX_SCALE])
      .filter((event: MouseEvent | TouchEvent) => {
        if (!canZoom()) return false;
        const target = event.target as Element;
        if (panOnly)
          return (
            zoomTransform(element).k > 1 &&
            !dragging() &&
            !target.closest(
              "text, [role='button'], [data-canvas-drag], [data-canvas-zoom-ignore], .radar-project-badge",
            ) &&
            (event.type === "touchstart"
              ? (event as TouchEvent).touches.length === 1
              : event.type === "mousedown" &&
                !event.ctrlKey &&
                !(event as MouseEvent).button)
          );
        if (event.type === "wheel") return !dragging();
        if (target.closest("[data-canvas-zoom-ignore]")) return false;
        if (event.type === "touchstart") return true;
        return (
          !(event as MouseEvent).button &&
          !event.ctrlKey &&
          !target.closest("[data-canvas-drag]") &&
          (event.type !== "dblclick" ||
            !target.closest("[data-canvas-no-double-zoom]"))
        );
      })
      .on("start", ({ sourceEvent }) => {
        if (!sourceEvent) return;
        stopZoomAnimation();
        samples = [];
      })
      .on("zoom", ({ transform, sourceEvent }) => {
        // Animations have no source event. One that began mid-pan yields.
        if (sourceEvent && panOnly) {
          stopZoomAnimation();
          panned();
        }
        if (sourceEvent?.type === "touchmove")
          samples = [
            ...samples.slice(-5),
            { x: transform.x, y: transform.y, time: sourceEvent.timeStamp },
          ];
        if (scene instanceof SVGElement) {
          if (canZoom() && (!panOnly || transform.k !== 1))
            scene.setAttribute("transform", String(transform));
          else scene.removeAttribute("transform");
        } else
          scene.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.k})`;
        onZoom?.(transform);
      })
      .on("end", ({ sourceEvent }) => {
        if (!sourceEvent || !panOnly) return;
        if (sourceEvent.type !== "touchend" || !coast(sourceEvent.timeStamp))
          settle();
      });

    const bounds: [[number, number], [number, number]] = [
      [x, y],
      [x + width, y + height],
    ];
    /** Lets a flicked touch pan glide to a stop. */
    function coast(released: number) {
      const recent = samples.filter(({ time }) => released - time <= 100);
      const first = recent.at(0);
      const last = recent.at(-1);
      if (!first || !last || last.time <= first.time || motion?.matches)
        return false;
      const elapsed = last.time - first.time;
      const velocity = {
        x: (last.x - first.x) / elapsed,
        y: (last.y - first.y) / elapsed,
      };
      if (Math.hypot(velocity.x, velocity.y) < 0.2) return false;
      const from = zoomTransform(element);
      const started = performance.now();
      function frame(now: number) {
        const progress = Math.max(0, now - started);
        const travel = PAN_DECAY_MS * (1 - Math.exp(-progress / PAN_DECAY_MS));
        canvas.call(
          control.transform,
          control.constrain()(
            zoomIdentity
              .translate(
                from.x + velocity.x * travel,
                from.y + velocity.y * travel,
              )
              .scale(from.k),
            bounds,
            control.translateExtent() as typeof bounds,
          ),
        );
        if (progress >= PAN_DECAY_MS * 4) {
          animation.current = null;
          settle();
        } else
          animation.current = {
            frame: requestAnimationFrame(frame),
            scale: from.k,
          };
      }
      animation.current = {
        frame: requestAnimationFrame(frame),
        scale: from.k,
      };
      return true;
    }

    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const updateMotion = () => control.duration(motion?.matches ? 0 : 250);
    updateMotion();
    motion?.addEventListener("change", updateMotion);
    behavior.current = control;
    canvas.call(control);
    if (!doubleTapZoom) canvas.on("dblclick.zoom", null);

    function filterTouchMove(event: Event) {
      if ((event as TouchEvent).touches.length !== 1 || !dragging()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    element.addEventListener("touchmove", filterTouchMove, {
      capture: true,
      passive: false,
    });
    return () => {
      stopZoomAnimation();
      clearTimeout(settleTimer.current);
      motion?.removeEventListener("change", updateMotion);
      element.removeEventListener("touchmove", filterTouchMove, true);
      canvas.on(".zoom", null);
      behavior.current = null;
    };
  }, [width, height, dragging, doubleTapZoom, panOnly, x, y, onZoom, onSettle]);

  function resetZoom() {
    stopZoomAnimation();
    if (behavior.current)
      d3Select(svg.current!).call(behavior.current.transform, zoomIdentity);
    settle();
  }

  useLayoutEffect(resetZoom, [viewId, enabled]);

  function zoomBy(factor: number) {
    if (enabled && behavior.current)
      d3Select(svg.current!).call(behavior.current.scaleBy, factor);
  }

  function isMagnified() {
    return (
      (animation.current?.scale ?? 1) > 1 || zoomTransform(svg.current!).k > 1
    );
  }

  /** The transform at a scale that keeps a world point under an anchor. */
  function anchored(
    [worldX, worldY]: [number, number],
    anchor: Point,
    k: number,
  ) {
    const scale = Math.min(RADAR_MAX_SCALE, k);
    if (scale < 1.0005) return zoomIdentity;
    return zoomIdentity
      .translate(anchor.x - worldX * scale, anchor.y - worldY * scale)
      .scale(scale);
  }

  function paint(transform: ZoomTransform) {
    const control = behavior.current;
    if (!control) return;
    d3Select(svg.current!).call(
      control.transform,
      // Keep the globe in view.
      transform.k === 1
        ? zoomIdentity
        : control.constrain()(transform, extent, extent),
    );
  }

  /** Magnifies about an anchor as part of a gesture, without animation. */
  function scaleBy(factor: number, anchor: Point) {
    stopZoomAnimation();
    const from = zoomTransform(svg.current!);
    paint(anchored(from.invert([anchor.x, anchor.y]), anchor, from.k * factor));
    settleSoon();
  }

  function pinchFrom(anchor: Point) {
    stopZoomAnimation();
    const from = zoomTransform(svg.current!);
    const world = from.invert([anchor.x, anchor.y]);
    return (factor: number, to: Point) => {
      paint(anchored(world, to, from.k * factor));
      settleSoon();
    };
  }

  function animateTo(target: ZoomTransform) {
    const control = behavior.current;
    if (!control) return;
    stopZoomAnimation();
    const from = zoomTransform(svg.current!);
    const to =
      target.k === 1
        ? zoomIdentity
        : control.constrain()(target, extent, extent);
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!motion || motion.matches) {
      paint(to);
      settle();
      return;
    }
    clearTimeout(settleTimer.current);
    const started = performance.now();
    function frame(now: number) {
      const progress = Math.max(
        0,
        Math.min(1, (now - started) / RADAR_ZOOM_MS),
      );
      if (progress === 1 || motion?.matches) {
        animation.current = null;
        paint(to);
        settle();
        return;
      }
      // Moving scale and translation together keeps one point in place.
      const left = (1 - progress) ** 3;
      const scale = to.k + (from.k - to.k) * left;
      paint(
        zoomIdentity
          .translate(
            to.x + (from.x - to.x) * left,
            to.y + (from.y - to.y) * left,
          )
          .scale(scale),
      );
      animation.current = {
        frame: requestAnimationFrame(frame),
        scale: to.k,
      };
    }
    animation.current = { frame: requestAnimationFrame(frame), scale: to.k };
  }

  /** Magnifies by a factor about an anchor; without one, zooms out fully. */
  function magnify(anchor: Point, factor?: number) {
    if (!behavior.current) return;
    const from = zoomTransform(svg.current!);
    const current = animation.current?.scale ?? from.k;
    const target = factor
      ? anchored(from.invert([anchor.x, anchor.y]), anchor, current * factor)
      : zoomIdentity;
    if (target.k !== current) animateTo(target);
  }

  const liveZoom = () => zoomTransform(svg.current!);

  return {
    svg,
    layer,
    resetZoom,
    zoomBy,
    isMagnified,
    magnify,
    scaleBy,
    pinchFrom,
    animateTo,
    liveZoom,
    settle,
  };
}
