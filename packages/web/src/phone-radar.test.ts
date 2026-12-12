import { act, cleanup, renderHook } from "@testing-library/react";
import type { PointerEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RADAR_RADIUS, sliceMiddle } from "./radar-geometry";
import {
  clampPhoneRim,
  PHONE_LABEL_CHARS,
  PHONE_RIM,
  phoneLabelTitle,
  phoneRadarViewport,
  phoneRimBox,
  phoneRimPlace,
  rimBadgeWidth,
} from "./radar-labels";
import {
  isTap,
  scrolledInSheet,
  sheetSwipeCloses,
  SWALLOW_CLICK_MS,
  usePhoneSheet,
} from "./phone-sheet";
import {
  CANVAS_HOLD_MS,
  PHONE_HOLD_MS,
  PHONE_TAP_SLOP,
  useCanvasDrag,
} from "./use-canvas-drag";

/** Seven projects' compact badges around the rim, as the issue's workspace. */
function sevenBadges(turn = 0) {
  return Array.from({ length: 7 }, (_, sector) => ({
    angle: sliceMiddle(sector, 7) + turn,
    ...phoneRimBox(rimBadgeWidth("DV"), sector + 1),
  }));
}

describe("phone radar sizing", () => {
  // The radar chart inside the card at 390×844 and 360×740.
  it.each([
    [356, 473],
    [326, 369],
  ])(
    "fills a %i×%i chart with the globe and keeps every badge inside",
    (width, height) => {
      for (const turn of [0, 0.2, 0.45]) {
        const badges = sevenBadges(turn);
        const view = phoneRadarViewport(width, height, badges);
        const radius = RADAR_RADIUS * view.scale;
        // At least 80% of the width, at most the width less a 12 px gutter.
        expect(2 * radius).toBeGreaterThanOrEqual(0.8 * width);
        expect(2 * radius).toBeLessThanOrEqual(width - 2 * PHONE_RIM.gutter);
        // The view is the whole chart, the globe in its middle.
        expect(view.width * view.scale).toBeCloseTo(width);
        expect(view.height * view.scale).toBeCloseTo(height);
        for (const badge of badges) {
          const { x, y } = clampPhoneRim(
            phoneRimPlace(badge, radius),
            badge,
            width,
            height,
          );
          expect(Math.abs(x) + badge.width / 2).toBeLessThanOrEqual(
            width / 2 - PHONE_RIM.margin + 1e-6,
          );
          expect(Math.abs(y) + badge.height / 2).toBeLessThanOrEqual(
            height / 2 - PHONE_RIM.margin + 1e-6,
          );
        }
      }
    },
  );

  it("places a badge just outside the rim at its slice's middle", () => {
    const badge = { angle: -Math.PI / 2, width: 24, height: 30 };
    const { x, y } = phoneRimPlace(badge, 140);
    expect(x).toBeCloseTo(0);
    // Above the rim by the gap and half the badge's height.
    expect(y).toBeCloseTo(-(140 + PHONE_RIM.gap + 15));
    const side = phoneRimPlace({ ...badge, angle: 0 }, 140);
    expect(side.x).toBeCloseTo(140 + PHONE_RIM.gap + 12);
  });

  it("takes the full width less the gutter with no badges", () => {
    const view = phoneRadarViewport(356, 473);
    expect(2 * RADAR_RADIUS * view.scale).toBeCloseTo(
      356 - 2 * PHONE_RIM.gutter,
    );
  });

  it("is bounded by a short chart's height", () => {
    const view = phoneRadarViewport(356, 260);
    expect(2 * RADAR_RADIUS * view.scale).toBeLessThanOrEqual(
      260 - 2 * PHONE_RIM.gutter + 1e-6,
    );
  });

  it("cuts labels at about 12 characters", () => {
    expect(phoneLabelTitle("Launch post")).toBe("Launch post");
    expect(phoneLabelTitle("Russian proofreading")).toBe("Russian pro…");
    expect([...phoneLabelTitle("Client repo & builds")]).toHaveLength(
      PHONE_LABEL_CHARS,
    );
  });
});

function press(
  type: string,
  {
    x = 0,
    y = 0,
    pointerType = "touch",
  }: { x?: number; y?: number; pointerType?: string } = {},
) {
  const target = document.createElement("div");
  return {
    type,
    button: 0,
    isPrimary: true,
    pointerId: 1,
    pointerType,
    clientX: x,
    clientY: y,
    currentTarget: target,
    target,
  } as unknown as PointerEvent<Element>;
}

describe("phone tap and drag", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(phone: boolean) {
    const clear = vi.fn();
    const { result } = renderHook(() =>
      useCanvasDrag<string>(clear, undefined, { phone }),
    );
    const click = () => {
      const event = { detail: 1, stopPropagation: vi.fn() };
      result.current.handlers.onClickCapture(
        event as unknown as React.MouseEvent<Element>,
      );
      return !event.stopPropagation.mock.calls.length;
    };
    return { drag: result, click };
  }

  it.each(["touch", "mouse"])(
    "keeps a still %s press a tap that opens the item",
    (pointerType) => {
      const { drag, click } = setup(true);
      drag.current.start(press("pointerdown", { pointerType }), "item");
      // Wobbling within the slop is no move.
      expect(
        drag.current.movement(
          press("pointermove", { x: PHONE_TAP_SLOP - 1, pointerType }),
        ),
      ).toBeUndefined();
      act(() => void vi.advanceTimersByTime(200));
      expect(
        drag.current.finish(
          press("pointerup", { x: PHONE_TAP_SLOP - 1, pointerType }),
        ),
      ).toBeUndefined();
      expect(drag.current.dragging()).toBe(false);
      expect(click()).toBe(true);
    },
  );

  it("still opens the item when a held press is released without moving", () => {
    const { drag, click } = setup(true);
    drag.current.start(press("pointerdown"), "item");
    act(() => void vi.advanceTimersByTime(PHONE_HOLD_MS + 50));
    expect(drag.current.dragging()).toBe(true);
    expect(drag.current.finish(press("pointerup", { x: 2 }))).toBeUndefined();
    expect(click()).toBe(true);
  });

  it.each(["touch", "mouse"])(
    "drags a %s press only after a long-press and a move",
    (pointerType) => {
      const { drag, click } = setup(true);
      drag.current.start(press("pointerdown", { pointerType }), "item");
      act(() => void vi.advanceTimersByTime(PHONE_HOLD_MS - 50));
      expect(drag.current.dragging()).toBe(false);
      act(() => void vi.advanceTimersByTime(50));
      expect(drag.current.dragging()).toBe(true);
      // Held but not yet moved: no ring feedback yet.
      expect(
        drag.current.movement(press("pointermove", { x: 3, pointerType })),
      ).toBeUndefined();
      expect(
        drag.current.movement(press("pointermove", { y: 30, pointerType })),
      ).toBe("item");
      expect(drag.current.finish(press("pointerup", { y: 40 }))).toBe("item");
      // The release that ends a drag never opens the item.
      expect(click()).toBe(false);
    },
  );

  it("leaves a move before the long-press to the radar, not a drag", () => {
    const { drag, click } = setup(true);
    drag.current.start(press("pointerdown", { pointerType: "mouse" }), "item");
    expect(
      drag.current.movement(
        press("pointermove", { x: PHONE_TAP_SLOP + 1, pointerType: "mouse" }),
      ),
    ).toBeUndefined();
    act(() => void vi.advanceTimersByTime(PHONE_HOLD_MS + 50));
    expect(drag.current.dragging()).toBe(false);
    expect(click()).toBe(false);
  });

  it("keeps a desktop mouse drag immediate and a touch hold at its own time", () => {
    const { drag } = setup(false);
    drag.current.start(press("pointerdown", { pointerType: "mouse" }), "item");
    expect(
      drag.current.movement(
        press("pointermove", { x: 6, pointerType: "mouse" }),
      ),
    ).toBe("item");
    drag.current.cancel();
    drag.current.start(press("pointerdown"), "item");
    act(() => void vi.advanceTimersByTime(PHONE_HOLD_MS + 10));
    expect(drag.current.dragging()).toBe(false);
    act(() => void vi.advanceTimersByTime(CANVAS_HOLD_MS - PHONE_HOLD_MS));
    expect(drag.current.dragging()).toBe(true);
  });
});

describe("phone bottom sheet gestures", () => {
  it("closes on a swipe down, far enough or quick enough", () => {
    expect(sheetSwipeCloses(100, 0, 600)).toBe(true);
    expect(sheetSwipeCloses(40, 4, 50)).toBe(true);
    expect(sheetSwipeCloses(40, 4, 400)).toBe(false);
    // A tap, a swipe up or a sideways swipe leaves it open.
    expect(sheetSwipeCloses(PHONE_TAP_SLOP, 0, 10)).toBe(false);
    expect(sheetSwipeCloses(-120, 0, 200)).toBe(false);
    expect(sheetSwipeCloses(90, 140, 200)).toBe(false);
  });

  it("leaves a swipe down to the card's body while it is scrolled down", () => {
    document.body.innerHTML = `
      <aside class="sheet"><section><div class="body"><p class="line">Line</p></div></section></aside>
      <div class="outside"><p class="line">Elsewhere</p></div>`;
    const sheet = document.querySelector(".sheet")!;
    const body = document.querySelector<HTMLElement>(".body")!;
    const line = sheet.querySelector(".line");
    expect(scrolledInSheet(line, sheet)).toBe(false);
    // The sheet stays put and its card's body scrolls, footer pinned below.
    body.scrollTop = 40;
    expect(scrolledInSheet(line, sheet)).toBe(true);
    body.scrollTop = 0;
    (sheet as HTMLElement).scrollTop = 20;
    expect(scrolledInSheet(line, sheet)).toBe(true);
    // Scrolling outside the sheet is not the sheet's.
    (sheet as HTMLElement).scrollTop = 0;
    document.querySelector<HTMLElement>(".outside")!.scrollTop = 30;
    expect(
      scrolledInSheet(document.querySelector(".outside .line"), sheet),
    ).toBe(false);
    document.body.innerHTML = "";
  });

  it("counts a press as a tap only within the slop", () => {
    expect(isTap(3, 4, 120)).toBe(true);
    expect(isTap(PHONE_TAP_SLOP + 1, 0, 120)).toBe(false);
    expect(isTap(0, 0, 2000)).toBe(false);
  });
});

describe("usePhoneSheet", () => {
  // An earlier test's open sheet would otherwise keep listening.
  afterEach(cleanup);

  function pointer(type: string, target: Element, x = 0, y = 0) {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX: x,
      clientY: y,
    });
    Object.assign(event, {
      pointerId: 1,
      isPrimary: true,
      pointerType: "touch",
    });
    target.dispatchEvent(event);
  }

  function setup() {
    document.body.innerHTML = `
      <aside class="attention-stream" data-card="true"><p class="inside">Card</p></aside>
      <svg class="radar-svg"><g data-radar-bubble="a"><circle /></g><rect class="empty" /></svg>
      <footer class="attention-footer"><input /></footer>`;
    const close = vi.fn();
    const hook = renderHook(({ open }) => usePhoneSheet(open, close), {
      initialProps: { open: true },
    });
    const tap = (selector: string, dx = 0) => {
      const target = document.querySelector(selector)!;
      pointer("pointerdown", target);
      pointer("pointerup", target, dx);
    };
    return { close, hook, tap };
  }

  it("closes on a tap outside the sheet, and only there", () => {
    const { close, tap } = setup();
    tap(".inside");
    tap("[data-radar-bubble] circle");
    tap(".attention-footer input");
    expect(close).not.toHaveBeenCalled();
    // A drag across the radar is no tap.
    tap(".empty", 40);
    expect(close).not.toHaveBeenCalled();
    tap(".empty");
    expect(close).toHaveBeenCalledTimes(1);
  });

  /** As in the app: closing re-renders with the sheet shut. */
  function setupClosing() {
    const setup_ = setup();
    setup_.close.mockImplementation(() =>
      setup_.hook.rerender({ open: false }),
    );
    const clicked = vi.fn();
    const empty = document.querySelector(".empty")!;
    empty.addEventListener("click", clicked);
    const click = (target: Element = empty) =>
      target.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    return { ...setup_, clicked, click, empty };
  }

  it("swallows the click of the closing tap on the radar", () => {
    const { clicked, click, close, tap } = setupClosing();
    tap(".empty");
    expect(close).toHaveBeenCalledTimes(1);
    // The sheet's own listeners are gone by the time the click arrives.
    click();
    expect(clicked).not.toHaveBeenCalled();
    // Only that one click: the next tap on the radar is its own.
    click();
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("stops swallowing at the next press or after a moment", () => {
    vi.useFakeTimers();
    try {
      const first = setupClosing();
      first.tap(".empty");
      pointer("pointerdown", first.empty);
      first.click();
      expect(first.clicked).toHaveBeenCalledTimes(1);

      const second = setupClosing();
      second.tap(".empty");
      vi.advanceTimersByTime(SWALLOW_CLICK_MS);
      second.click();
      expect(second.clicked).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves the click of a closing tap off the radar alone", () => {
    const { click, close, tap } = setupClosing();
    document.body.insertAdjacentHTML("beforeend", `<p class="page">Page</p>`);
    const page = document.querySelector(".page")!;
    const pageClicked = vi.fn();
    page.addEventListener("click", pageClicked);
    tap(".page");
    expect(close).toHaveBeenCalledTimes(1);
    click(page);
    expect(pageClicked).toHaveBeenCalledTimes(1);
  });

  it("does nothing while closed", () => {
    const { close, hook, tap } = setup();
    hook.rerender({ open: false });
    tap(".empty");
    expect(close).not.toHaveBeenCalled();
  });
});
