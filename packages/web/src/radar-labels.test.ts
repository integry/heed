import { render } from "@testing-library/react";
import { createElement } from "react";
import { expect, it } from "vitest";
import { RadarBubbleLabel, type Bubble } from "./RadarBubble";
import { CENTER } from "./radar-geometry";
import { fitRadarLabel } from "./radar-labels";
import { goal } from "./workspace-fixtures";

const measure = (text: string, size: number) => text.length * size * 0.6;

it("shrinks and wraps labels within the circle's outline", () => {
  expect(fitRadarLabel("Deploy", "circle", 22, measure)).toMatchObject({
    fontSize: 10,
    lines: ["Deploy"],
  });
  expect(fitRadarLabel("Ship beta", "circle", 22, measure)).toMatchObject({
    fontSize: 11,
    lines: ["Ship", "beta"],
  });
  expect(fitRadarLabel("Deploy", "diamond", 14, measure)).toBeUndefined();
});

it("uses the short title when supplied and gives only overflow a pill", () => {
  const title =
    "Review the payment reconciliation report with the operations team";
  const bubble: Bubble = {
    item: { ...goal, title, short_title: "Pay" },
    point: CENTER,
    radius: 25,
    scale: 1,
    ring: null,
    rollup: null,
    opensGoal: false,
  };
  const label = (bubble: Bubble, scale = 1) =>
    createElement(
      "svg",
      null,
      createElement(RadarBubbleLabel, {
        bubble,
        shape: "circle",
        scale,
        measure,
      }),
    );
  const { container, rerender } = render(label(bubble));
  const rendered = () => container.querySelector(".radar-bubble-label")!;
  expect(rendered().textContent).toBe("Pay");
  expect(rendered().hasAttribute("data-backed")).toBe(false);

  rerender(label({ ...bubble, item: { ...bubble.item, short_title: null } }));
  expect(rendered().textContent).toBe(title);
  expect(rendered().hasAttribute("data-backed")).toBe(true);

  rerender(label(bubble, 0.3));
  expect(rendered().hasAttribute("data-backed")).toBe(true);
});
