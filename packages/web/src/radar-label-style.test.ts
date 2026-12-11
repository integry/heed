/// <reference types="node" />

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RADAR_DEPTH } from "./radar-geometry";
import { ITEM_LABEL } from "./radar-labels";

const radarCss = readFileSync(`${import.meta.dirname}/radar.css`, "utf8");
const tokenCss = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");

function tokens(block: string) {
  const values = new Map<string, string>();
  for (const [, name, value] of block.matchAll(/(--[\w-]+):\s*([^;]+);/g))
    values.set(name!, value!.trim());
  return values;
}
const lightStart = tokenCss.indexOf("@media (prefers-color-scheme: light)");
const dark = tokens(tokenCss.slice(0, lightStart));
const light = new Map([...dark, ...tokens(tokenCss.slice(lightStart))]);

const channels = (hex: string) =>
  [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
function luminance([r, g, b]: number[]) {
  const linear = (value: number) => {
    const channel = value / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
}
const contrast = (a: number[], b: number[]) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
};
/** `rgb(r g b / a%)` over a colour, at `strength` of its alpha. */
function over(colour: number[], overlay: string, strength: number) {
  const [r, g, b, a] = overlay.match(/[\d.]+/g)!.map(Number);
  const alpha = (a! / 100) * strength;
  return colour.map(
    (channel, index) => channel * (1 - alpha) + [r!, g!, b!][index]! * alpha,
  );
}

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string) {
  const start = radarCss.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return radarCss.slice(start, radarCss.indexOf("}", start));
}

describe("the outer rings' labels", () => {
  // Live regression (0.4.45): Backlog labels read faint. They stay at least
  // 11 px, in the ordinary secondary text colour, and quieter than Today's
  // labels only by weight.
  const outer = rule(
    `.radar-item-label:not([data-kind="today"], [data-kind="selected"])\n  .radar-item-title`,
  );
  const today = rule(".radar-item-title");

  it("are 11 px or more, in --muted, at a lighter weight than Today's, never faded", () => {
    expect(ITEM_LABEL.outer.font).toBeGreaterThanOrEqual(11);
    expect(outer).toMatch(/fill:\s*var\(--muted\);/);
    const weight = (block: string) =>
      Number(block.match(/font-weight:\s*(\d+)/)![1]);
    expect(weight(outer)).toBeLessThan(weight(today));
    expect(weight(outer)).toBeGreaterThanOrEqual(500);
    expect(outer).not.toMatch(/opacity/);
    expect(rule(".radar-item-label text")).not.toMatch(/opacity/);
  });

  it.each([
    ["dark", dark],
    ["light", light],
  ] as const)(
    "meet WCAG AA on every ring fill, and by the rim's shade (%s)",
    (_, theme) => {
      const muted = channels(theme.get("--muted")!);
      const shade = theme.get("--radar-shade")!;
      for (const fill of [
        "--ring-soft",
        "--ring-today",
        "--ring-week",
        "--ring-later",
        "--ring-backlog",
        "--surface",
      ]) {
        const ring = channels(theme.get(fill)!);
        expect(contrast(muted, ring), fill).toBeGreaterThanOrEqual(4.5);
        // The rim's shade at its strongest.
        const shaded = over(ring, shade, Math.min(1, RADAR_DEPTH * 1.6));
        expect(contrast(muted, shaded), fill).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

it("fills each radar band, and its ring tag, from that band's own token", () => {
  for (const [band, token] of [
    ["this-week", "--ring-week"],
    ["later", "--ring-later"],
    ["backlog", "--ring-backlog"],
  ]) {
    expect(radarCss).toMatch(
      new RegExp(
        `\\.radar-band\\[data-band="${band}"\\] \\{\\s*fill: var\\(${token},`,
      ),
    );
    expect(radarCss).toMatch(
      new RegExp(
        `\\.radar-band-label\\[data-band="${band}"\\] \\.radar-band-pill \\{\\s*fill: var\\(${token},`,
      ),
    );
  }
  // No outer band falls back to one shared fill.
  expect(radarCss).not.toMatch(/--ring-band\b/);
});
