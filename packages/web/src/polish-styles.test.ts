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

it("gives the segmented control a quiet active option, never solid dark", () => {
  // Solid dark is reserved for the single primary action, such as "✓ Done".
  expect(rule(attentionCss, ".phone-tabs")).toMatch(
    /background: var\(--ring-soft\)/,
  );
  const active = rule(attentionCss, '.phone-tabs button[aria-selected="true"]');
  expect(active).toMatch(/background: var\(--segment-active\)/);
  expect(active).toMatch(/color: var\(--text\)/);
  expect(active).toMatch(/font-weight: 400/);
  expect(active).not.toMatch(/background: var\(--(text|primary)\)/);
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

it("backs a pinned rim tag in the panel colour", () => {
  expect(rule(radarCss, ".radar-project-backdrop")).toMatch(
    /fill: var\(--surface\)/,
  );
  // Zoomed to a ring, an empty project's tag is not drawn, so nothing dims it.
  expect(radarCss).not.toMatch(/data-ring-empty/);
});

it("draws Inbox's badge in its own neutral, apart from slate", () => {
  expect(
    rule(radarCss, ".radar-project-badge:not([data-project]) rect"),
  ).toMatch(/fill: var\(--project-inbox\)/);
  expect(
    rule(attentionCss, ".attention-project-badge:not([data-project])"),
  ).toMatch(/background: var\(--project-inbox\)/);
});
