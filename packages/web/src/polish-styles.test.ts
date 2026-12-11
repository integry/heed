/// <reference types="node" />

import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = (name: string) =>
  readFileSync(`${import.meta.dirname}/${name}`, "utf8");
const radarCss = css("radar.css");
const attentionCss = css("attention.css");
const stylesCss = css("styles.css");

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(source: string, selector: string) {
  const flat = source.replace(/\s+/g, " ");
  const at = flat.indexOf(`${selector.replace(/\s+/g, " ")} {`);
  expect(at, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return flat.slice(flat.indexOf("{", at) + 1, flat.indexOf("}", at));
}

it("fills the Today button dark while the view is zoomed into Today", () => {
  const pressed = rule(
    radarCss,
    '.radar-zoom-controls .radar-today-toggle[aria-pressed="true"]',
  );
  expect(pressed).toMatch(/background: var\(--text\)/);
  expect(pressed).toMatch(/color: var\(--radar-card\)/);
});

it("fades the backlog band out, zoomed into Today", () => {
  const faded = rule(
    radarCss,
    '.radar-chart[data-today-zoomed] :is(.radar-node, .radar-item-label, .radar-slice-more)[data-band="backlog"]',
  );
  expect(faded).toMatch(/opacity: 0/);
  expect(faded).toMatch(/pointer-events: none/);
});

it("keeps row buttons outlined: no solid primary in Needs you rows", () => {
  expect(attentionCss).not.toMatch(
    /\.attention-answers button\[data-primary\]/,
  );
  const button = rule(attentionCss, ".attention-answers button");
  expect(button).toMatch(/border: 1px solid var\(--border\)/);
  expect(button).toMatch(/background: var\(--card\)/);
  // Solid dark stays for the card's ✓ Done.
  expect(rule(attentionCss, ".item-card-button[data-primary]")).toMatch(
    /background: var\(--primary\)/,
  );
});

it("fills History's active filter chip", () => {
  const pressed = rule(stylesCss, '.history-project-chip[aria-pressed="true"]');
  expect(pressed).toMatch(/background: var\(--text\)/);
  expect(pressed).toMatch(/color: var\(--page\)/);
});

it("rings × only for keyboard focus", () => {
  expect(
    rule(stylesCss, "button.close-control:focus:not(:focus-visible)"),
  ).toMatch(/outline: none/);
});

it("sets the card's full title as body text, apart from the agent line", () => {
  const subtitle = rule(attentionCss, ".item-card-subtitle");
  expect(subtitle).toMatch(/color: var\(--text\)/);
  expect(subtitle).not.toMatch(/var\(--muted\)/);
  expect(rule(attentionCss, ".item-card-subtitle + .selected-owner")).toMatch(
    /margin-top: 8px/,
  );
});

it("draws × as one fixed square in every dialog, Settings included", () => {
  // Live 0.4.47: in Settings, `.settings-panel button { width: fit-content }`
  // squeezed × into a tall oval.
  const close = rule(stylesCss, "button.close-control");
  for (const size of [
    "width: 28px",
    "min-width: 28px",
    "max-width: 28px",
    "height: 28px",
    "min-height: 28px",
    "max-height: 28px",
    "aspect-ratio: 1",
    "padding: 0",
    "border: 0",
  ])
    expect(close).toContain(size);
  expect(stylesCss).toContain(".settings-panel button:not(.close-control) {");
  expect(stylesCss).not.toMatch(/\.settings-panel \.close-control/);
  expect(rule(stylesCss, "button.close-control:focus-visible")).toMatch(
    /outline: 2px solid var\(--focus\)/,
  );
});

it("backs a pinned rim tag in the panel colour and dims an empty ring's tag", () => {
  expect(rule(radarCss, ".radar-project-backdrop")).toMatch(
    /fill: var\(--surface\)/,
  );
  expect(
    rule(
      radarCss,
      ".radar-project-rim[data-ring-empty] > .radar-project-leader, .radar-project-rim[data-ring-empty] > g > :not(.radar-project-backdrop)",
    ),
  ).toMatch(/opacity: 0\.5/);
});

it("dims an empty ring's tag but keeps its backdrop opaque", () => {
  // The rim tag as `RadarProjectLabels` draws it, pinned and empty.
  document.body.innerHTML = `<svg>
    <g class="radar-project-rim" data-pinned="true" data-ring-empty="true">
      <polyline class="radar-project-leader"></polyline>
      <g>
        <rect class="radar-project-backdrop"></rect>
        <g class="badge"></g>
        <text class="radar-project-label"></text>
      </g>
    </g>
  </svg>`;
  // Every rule that sets an opacity for an empty ring's tag.
  const selectors = [
    ...radarCss
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/([^{}]+)\{([^}]*)\}/g),
  ]
    .filter(
      ([, selector, body]) =>
        selector.includes("data-ring-empty") && /opacity/.test(body),
    )
    .flatMap(([, selector]) => selector.split(",").map((part) => part.trim()));
  expect(selectors.length).toBeGreaterThan(0);
  const dimmed = (name: string) =>
    selectors.some((selector) =>
      document.querySelector(name)!.matches(selector),
    );
  // Group opacity would carry down to the backdrop and let the TODAY line
  // show through: neither the group nor its backdrop is dimmed.
  expect(dimmed(".radar-project-rim")).toBe(false);
  expect(dimmed("g > g")).toBe(false);
  expect(dimmed(".radar-project-backdrop")).toBe(false);
  for (const part of [
    ".radar-project-leader",
    ".badge",
    ".radar-project-label",
  ])
    expect([part, dimmed(part)]).toEqual([part, true]);
});

it("draws Inbox's badge in its own neutral, apart from slate", () => {
  expect(
    rule(radarCss, ".radar-project-badge:not([data-project]) rect"),
  ).toMatch(/fill: var\(--project-inbox\)/);
  expect(
    rule(attentionCss, ".attention-project-badge:not([data-project])"),
  ).toMatch(/background: var\(--project-inbox\)/);
});
