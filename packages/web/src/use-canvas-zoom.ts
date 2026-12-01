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

const MIN_SCALE = 0.65;
const MAX_SCALE = 6;
const WHEEL_IDLE_MS = 350;
const PINCH_FACTOR = 1.12;
export const RADAR_MAX_SCALE = 3;
const RADAR_ZOOM_MS = 250;

function touchDistance(touches: TouchList) {
  return Math.hypot(
    touches[0].clientX - touches[1].clientX,
    touches[0].clientY - touches[1].clientY,
  );
}

/** Interpret a wheel burst or two-finger pinch as a single radar step. */
export function useRadarZoom(
  svg: RefObject<SVGSVGElement | null>,
  inGoal: boolean,
  dragging: () => boolean,
  step: (direction: -1 | 1, anchor: Point) => void,
) {
  const overview = useEffectEvent(() => !inGoal);
  const stepZoom = useEffectEvent(step);
  useEffect(() => {
    const element = svg.current!;
    let lastWheel = -Infinity;
    let wheelHandled = false;
    let pinchStart = 0;
    let pinchHandled = false;

    function wheel(event: WheelEvent) {
      if (!event.deltaY) return;
      const now = performance.now();
      const fresh = now - lastWheel >= WHEEL_IDLE_MS;
      lastWheel = now;
      if (fresh) wheelHandled = overview() || event.deltaY > 0 || dragging();
      if (!wheelHandled) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (fresh && !dragging())
        stepZoom(event.deltaY < 0 ? 1 : -1, {
          x: event.clientX,
          y: event.clientY,
        });
    }

    function touchStart(event: TouchEvent) {
      if (event.touches.length === 2) {
        pinchStart = touchDistance(event.touches);
        pinchHandled = false;
      }
    }

    function touchMove(event: TouchEvent) {
      if (event.touches.length !== 2 || !pinchStart) return;
      const factor = touchDistance(event.touches) / pinchStart;
      const direction =
        factor >= PINCH_FACTOR ? 1 : factor <= 1 / PINCH_FACTOR ? -1 : 0;
      const canStep = overview() || direction < 0;
      if (overview() || pinchHandled || (direction && canStep)) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      if (!pinchHandled && direction && canStep && !dragging()) {
        pinchHandled = true;
        const [first, second] = [event.touches[0], event.touches[1]];
        stepZoom(direction, {
          x: (first.clientX + second.clientX) / 2,
          y: (first.clientY + second.clientY) / 2,
        });
      }
    }

    function touchEnd(event: TouchEvent) {
      if (event.touches.length < 2) pinchStart = 0;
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
  }: {
    doubleTapZoom?: boolean;
    enabled?: boolean;
    panOnly?: boolean;
    x?: number;
    y?: number;
    onZoom?: (transform: ZoomTransform) => void;
  } = {},
) {
  const svg = useRef<Canvas>(null);
  const layer = useRef<Layer>(null);
  const behavior = useRef<ZoomBehavior<Canvas, unknown>>(null);
  const animation = useRef<{ frame: number; scale: number } | null>(null);
  const canZoom = useEffectEvent(() => enabled);

  function stopZoomAnimation() {
    if (animation.current) cancelAnimationFrame(animation.current.frame);
    animation.current = null;
  }

  useLayoutEffect(() => {
    const element = svg.current!;
    const scene = layer.current!;
    const canvas = d3Select(element);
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
        if (sourceEvent) stopZoomAnimation();
      })
      .on("zoom", ({ transform }) => {
        if (scene instanceof SVGElement) {
          if (canZoom() && (!panOnly || transform.k !== 1))
            scene.setAttribute("transform", String(transform));
          else scene.removeAttribute("transform");
        } else
          scene.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.k})`;
        onZoom?.(transform);
      });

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
      motion?.removeEventListener("change", updateMotion);
      element.removeEventListener("touchmove", filterTouchMove, true);
      canvas.on(".zoom", null);
      behavior.current = null;
    };
  }, [width, height, dragging, doubleTapZoom, panOnly, x, y, onZoom]);

  function resetZoom() {
    stopZoomAnimation();
    if (behavior.current)
      d3Select(svg.current!).call(behavior.current.transform, zoomIdentity);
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

  function magnify(anchor: Point, factor?: number) {
    const control = behavior.current;
    if (!control) return;
    const canvas = d3Select(svg.current!);
    const from = zoomTransform(svg.current!);
    const target = factor
      ? Math.min(RADAR_MAX_SCALE, (animation.current?.scale ?? from.k) * factor)
      : 1;
    if (target === (animation.current?.scale ?? from.k)) return;
    stopZoomAnimation();
    const [worldX, worldY] = from.invert([anchor.x, anchor.y]);
    const extent: [[number, number], [number, number]] = [
      [x, y],
      [x + width, y + height],
    ];
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    function paint(scale: number) {
      const anchored = zoomIdentity
        .translate(anchor.x - worldX * scale, anchor.y - worldY * scale)
        .scale(scale);
      // Keep the fitted globe in view as magnification returns to 1×.
      canvas.call(
        control!.transform,
        scale === 1
          ? zoomIdentity
          : control!.constrain()(anchored, extent, extent),
      );
    }
    if (!motion || motion.matches) {
      paint(target);
      return;
    }
    const started = performance.now();
    function frame(now: number) {
      const progress = Math.max(
        0,
        Math.min(1, (now - started) / RADAR_ZOOM_MS),
      );
      if (progress === 1 || motion?.matches) {
        animation.current = null;
        paint(target);
      } else {
        paint(target + (from.k - target) * (1 - progress) ** 3);
        animation.current = {
          frame: requestAnimationFrame(frame),
          scale: target,
        };
      }
    }
    animation.current = { frame: requestAnimationFrame(frame), scale: target };
  }

  return { svg, layer, resetZoom, zoomBy, isMagnified, magnify };
}
