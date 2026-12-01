import { pointer, select as d3Select } from "d3-selection";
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

const MIN_SCALE = 0.65;
const MAX_SCALE = 6;
const SEMANTIC_ZOOM_FACTOR = 1.12;
// Match d3-zoom's wheel idle interval, including events it skips at minimum scale.
const WHEEL_IDLE_MS = 150;

type ZoomGesture = {
  startScale: number;
  zoomedIn: boolean;
  zoomedOut: boolean;
};

function startGesture(startScale: number): ZoomGesture {
  return { startScale, zoomedIn: false, zoomedOut: false };
}

function touchDistance(touches: TouchList) {
  return Math.hypot(
    touches[0].clientX - touches[1].clientX,
    touches[0].clientY - touches[1].clientY,
  );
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
    minScale = MIN_SCALE,
    pan = true,
    pointLayer,
    x = 0,
    y = 0,
    onZoom,
    onZoomIn,
    onZoomOut,
  }: {
    doubleTapZoom?: boolean;
    minScale?: number;
    pan?: boolean;
    pointLayer?: RefObject<SVGElement | null>;
    x?: number;
    y?: number;
    onZoom?: (transform: ZoomTransform) => void;
    onZoomIn?: (point: { x: number; y: number }) => void;
    onZoomOut?: () => void;
  } = {},
) {
  const svg = useRef<Canvas>(null);
  const layer = useRef<Layer>(null);
  const behavior = useRef<ZoomBehavior<Canvas, unknown>>(null);
  const reportsFocus = Boolean(onZoomIn);
  const canPan = useEffectEvent(() => pan);
  const minimum = useEffectEvent(() => minScale);
  const reportsZoomOut = useEffectEvent(() => Boolean(onZoomOut));
  const wheel = useRef<
    (ZoomGesture & { lastAt: number; previousScale: number }) | null
  >(null);
  const pinchZoomedOut = useRef(false);
  const zoomInto = useEffectEvent((point: { x: number; y: number }) =>
    onZoomIn?.(point),
  );
  const zoomOut = useEffectEvent(() => onZoomOut?.());

  useEffect(() => {
    const element = svg.current!;
    const scene = layer.current!;
    const canvas = d3Select(element);
    let gesture = startGesture(1);
    let previousScale = zoomTransform(element).k;
    let previousPinchDistance = 0;
    let lastInput: Event | undefined;

    function zoomOutOnce(current: ZoomGesture) {
      current.zoomedOut = true;
      zoomOut();
    }

    const control = zoom<Canvas, unknown>()
      .extent([
        [x, y],
        [x + width, y + height],
      ])
      .translateExtent([
        [x - width / 2, y - height / 2],
        [x + width * 1.5, y + height * 1.5],
      ])
      .scaleExtent([minimum(), MAX_SCALE])
      .filter((event: MouseEvent | TouchEvent) => {
        if (event.type === "wheel") {
          if (!reportsFocus && !reportsZoomOut()) return true;
          const now = performance.now();
          const scale = zoomTransform(element).k;
          if (!wheel.current || now - wheel.current.lastAt >= WHEEL_IDLE_MS)
            wheel.current = {
              ...startGesture(scale),
              lastAt: now,
              previousScale: scale,
            };
          wheel.current.lastAt = now;
          wheel.current.previousScale = scale;
          if (wheel.current.zoomedOut) {
            event.preventDefault();
            return false;
          }
          return true;
        }
        const target = event.target as Element;
        if (target.closest("[data-canvas-zoom-ignore]")) return false;
        if (event.type === "touchstart") {
          const { touches, changedTouches } = event as TouchEvent;
          if (touches.length === changedTouches.length)
            pinchZoomedOut.current = false;
          if (touches.length === 2)
            previousPinchDistance = touchDistance(touches);
          return true;
        }
        if (event.type === "dblclick" || event.type === "touchend")
          return (
            !target.closest(
              "[data-canvas-drag], [data-canvas-no-double-zoom]",
            ) &&
            !(event as MouseEvent).button &&
            !event.ctrlKey
          );
        return (
          canPan() &&
          !(event as MouseEvent).button &&
          !event.ctrlKey &&
          !(event.target as Element).closest("[data-canvas-drag]")
        );
      })
      .on("start", ({ transform }) => {
        gesture = startGesture(transform.k);
        previousScale = transform.k;
      })
      .on("zoom", ({ transform, sourceEvent }) => {
        const fromWheel = sourceEvent?.type === "wheel";
        const current = fromWheel ? wheel.current : gesture;
        const freshInput = sourceEvent && sourceEvent !== lastInput;
        lastInput = sourceEvent;
        const touches = (sourceEvent as TouchEvent | undefined)?.touches;
        const pinch =
          sourceEvent?.type === "touchmove" && touches?.length === 2
            ? touches
            : undefined;
        let contracting = false;
        if (pinch && freshInput) {
          const distance = touchDistance(pinch);
          contracting = distance < previousPinchDistance;
          previousPinchDistance = distance;
        }
        const outward = fromWheel
          ? (sourceEvent as WheelEvent).deltaY > 0
          : contracting;
        const atMinimum =
          (fromWheel ? wheel.current?.previousScale : previousScale) ===
          minimum();
        const shouldZoomOut =
          reportsZoomOut() &&
          current &&
          !current.zoomedOut &&
          freshInput &&
          outward &&
          !dragging() &&
          (transform.k <= current.startScale / SEMANTIC_ZOOM_FACTOR ||
            atMinimum);
        previousScale = transform.k;

        // Use the scene's coordinates before this zoom step moves the target.
        if (
          reportsFocus &&
          current &&
          !current.zoomedIn &&
          !current.zoomedOut &&
          transform.k >= current.startScale * SEMANTIC_ZOOM_FACTOR &&
          sourceEvent &&
          ((!fromWheel && !pinch) || freshInput) &&
          !dragging()
        ) {
          const coordinates = pointLayer?.current ?? scene;
          const points =
            touches?.length === 2
              ? [
                  pointer(touches[0], coordinates),
                  pointer(touches[1], coordinates),
                ]
              : [pointer(sourceEvent, coordinates)];
          const [a, b = a] = points;
          if (a.every(Number.isFinite) && b.every(Number.isFinite)) {
            current.zoomedIn = true;
            zoomInto({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 });
          }
        }
        if (scene instanceof SVGElement)
          scene.setAttribute("transform", String(transform));
        else
          scene.style.transform = `translate(${transform.x}px, ${transform.y}px) scale(${transform.k})`;
        onZoom?.(transform);
        if (shouldZoomOut) {
          if (pinch) pinchZoomedOut.current = true;
          zoomOutOnce(current);
        }
      });
    const constrain = control.constrain();
    // Keep the radar fitted at the overview floor while the pinch centre shifts.
    control.constrain((transform, extent, translateExtent) =>
      minimum() === 1 && transform.k === 1
        ? zoomIdentity
        : constrain(transform, extent, translateExtent),
    );
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const updateMotion = () => control.duration(motion?.matches ? 0 : 250);
    updateMotion();
    motion?.addEventListener("change", updateMotion);
    behavior.current = control;
    canvas.call(control);
    // Lenses with their own double-click or double-tap meaning opt out.
    if (!doubleTapZoom) canvas.on("dblclick.zoom", null);

    // d3 consumes wheel events that it handles. Events it skips at a scale
    // limit reach this listener, even when there is no active d3 gesture.
    function wheelAtLimit(event: Event) {
      const current = wheel.current;
      if (
        current &&
        !current.zoomedOut &&
        (event as WheelEvent).deltaY > 0 &&
        current.previousScale === minimum() &&
        !dragging()
      ) {
        event.preventDefault();
        if (reportsZoomOut()) zoomOutOnce(current);
      }
    }

    function filterTouchMove(event: Event) {
      const activeDrag = dragging();
      const oneFinger = (event as TouchEvent).touches.length === 1;
      if (!pinchZoomedOut.current && !(oneFinger && (activeDrag || !canPan())))
        return;
      // Preserve the click for a small touch movement in the whole-radar view.
      if (pinchZoomedOut.current || activeDrag) event.preventDefault();
      event.stopImmediatePropagation();
    }
    element.addEventListener("wheel", wheelAtLimit, { passive: false });
    element.addEventListener("touchmove", filterTouchMove, {
      capture: true,
      passive: false,
    });
    return () => {
      motion?.removeEventListener("change", updateMotion);
      element.removeEventListener("wheel", wheelAtLimit);
      element.removeEventListener("touchmove", filterTouchMove, true);
      canvas.on(".zoom", null);
      behavior.current = null;
    };
  }, [
    width,
    height,
    dragging,
    doubleTapZoom,
    x,
    y,
    onZoom,
    reportsFocus,
    pointLayer,
  ]);

  useLayoutEffect(() => {
    const control = behavior.current;
    const element = svg.current;
    if (!control || !element) return;
    control.scaleExtent([minScale, MAX_SCALE]);
    if (zoomTransform(element).k <= minScale)
      d3Select(element).call(control.scaleTo, minScale);
  }, [minScale]);

  function resetZoom() {
    if (behavior.current)
      d3Select(svg.current!).call(behavior.current.transform, zoomIdentity);
  }

  useEffect(resetZoom, [viewId]);

  function zoomBy(factor: number) {
    if (behavior.current)
      d3Select(svg.current!).call(behavior.current.scaleBy, factor);
  }

  return { svg, layer, resetZoom, zoomBy };
}
