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

/** The declarations of `selector`'s first rule after `@media <media> {`. */
function mediaRule(source: string, media: string, selector: string) {
  const flat = source.replace(/\s+/g, " ");
  const start = flat.indexOf(`@media ${media} {`);
  expect(start, `no @media ${media}`).toBeGreaterThanOrEqual(0);
  const body = flat.slice(start);
  // The rule for exactly this selector, not one that ends with it.
  const at = body.search(
    new RegExp(`[{}/] ${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`),
  );
  expect(at, `no rule for ${selector} in @media ${media}`).toBeGreaterThan(0);
  return rule(body.slice(at + 2), selector);
}

it("shows a command reply in full, scrolling in its box past about eight lines", () => {
  const reply = rule(attentionCss, ".chat-message.chat-reply-text");
  expect(reply).toMatch(/display: block/);
  expect(reply).toMatch(/max-height: calc\(8 \* 1\.35em\)/);
  expect(reply).toMatch(/overflow: auto/);
  expect(reply).toMatch(/-webkit-line-clamp: none/);
});

it("keeps the reply card in flow above the command bar, never over the radar toolbar", () => {
  // Live 0.4.49: the card straddled the radar panel's foot and covered the
  // key and the Today / − / Reset / + group.
  const overlay = rule(attentionCss, ".command-overlay");
  expect(overlay).not.toMatch(/position: absolute/);
  expect(overlay).not.toMatch(/inset:/);
  expect(overlay).toMatch(/order: -1/);
  expect(rule(attentionCss, ".command-dock")).toMatch(/display: contents/);
  // Its height stays capped; the radar panel above shrinks instead.
  expect(rule(attentionCss, ".chat-thread")).toMatch(/max-height: calc\(/);
});

it("shows a muted spinner and Working… in the line while a command runs", () => {
  expect(rule(attentionCss, ".command-working")).toMatch(
    /color: var\(--muted\)/,
  );
  expect(rule(attentionCss, ".command-spinner")).toMatch(/animation:/);
  expect(rule(attentionCss, ".command-send.command-stop")).toMatch(
    /background: var\(--card\)/,
  );
});

it("gives the phone's command dock an opaque background and a top border", () => {
  const footer = mediaRule(
    attentionCss,
    "(max-width: 760px)",
    ".attention-footer",
  );
  expect(footer).toMatch(/border-top: 1px solid var\(--border\)/);
  expect(footer).toMatch(/background: var\(--page\)/);
  // The list scrolls clear of the dock instead of under it.
  expect(
    mediaRule(attentionCss, "(max-width: 760px)", ".attention-stage"),
  ).toMatch(/padding-bottom: 12px/);
});

it("shows one 40 px microphone or Send on a phone", () => {
  const mic = mediaRule(
    attentionCss,
    "(max-width: 760px)",
    ".command-bar .command-controls > .command-mic, .command-bar[data-compact] .command-controls > .command-mic",
  );
  expect(mic).toMatch(/width: 40px/);
  expect(mic).toMatch(/height: 40px/);
  expect(
    mediaRule(
      attentionCss,
      "(max-width: 760px)",
      '.command-controls[data-action="mic"] > .command-send, .command-controls:not([data-action="mic"]) > .command-mic',
    ),
  ).toMatch(/display: none/);
});

it("hides drag grips and the reorder hint on touch screens", () => {
  expect(
    mediaRule(
      attentionCss,
      "(pointer: coarse)",
      ".attention-grip, .attention-card-head .attention-hint",
    ),
  ).toMatch(/display: none/);
});

it("renders a proposal's first suggested reply as the primary button in the UI font", () => {
  const suggestion = rule(attentionCss, ".chat-suggestion");
  expect(suggestion).toMatch(/var\(--body\)/);
  expect(suggestion).not.toMatch(/var\(--mono\)/);
  expect(suggestion).toMatch(/background: var\(--card\)/);
  const primary = rule(attentionCss, ".chat-suggestion[data-primary]");
  expect(primary).toMatch(/background: var\(--primary\)/);
  expect(primary).toMatch(/color: var\(--primary-ink\)/);
});

it("puts the echoed message on the ×'s row, small and on one line", () => {
  expect(rule(attentionCss, ".chat-head")).toMatch(/display: flex/);
  const echo = rule(attentionCss, ".chat-echo");
  expect(echo).toMatch(/font-size: 12px/);
  expect(echo).toMatch(/white-space: nowrap/);
  // No column is reserved for the × beside the reply.
  expect(attentionCss).not.toMatch(/padding-inline-end: 4[26]px/);
});

it("animates the radar's cold start with transforms and opacity only", () => {
  const start = radarCss.indexOf("/* The cold start (`radar-cold-start.ts`).");
  expect(start).toBeGreaterThanOrEqual(0);
  const block = radarCss.slice(start);
  // Every animated property is a transform or opacity (the pulse fades the
  // rings' fill), so nothing triggers layout.
  const keyframes = [...block.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)]
    .map(([, body]) => body)
    .join("\n");
  const properties = [...keyframes.matchAll(/^\s*([\w-]+):/gm)].map(
    ([, name]) => name,
  );
  expect(new Set(properties)).toEqual(
    new Set(["fill-opacity", "opacity", "translate", "scale"]),
  );
  // The drop highlight, the drag ring tags and their pill never take part,
  // and a drag stops the settle.
  expect(block).not.toMatch(
    /radar-drop-ring|radar-drop-cell|radar-drag-ring-label|radar-drop-label|radar-band-pill/,
  );
  expect(
    rule(
      radarCss,
      '.radar-chart[data-cold-start="settle"]:not([data-dragging="true"]) :is(.radar-node, .radar-bubble-label)[data-settle]',
    ),
  ).toMatch(/animation: radar-settle 350ms ease-out/);
  // Reduced motion: one quick fade, no pulse and no movement.
  const reduced = block.slice(
    block.indexOf("@media (prefers-reduced-motion: reduce)"),
  );
  expect(reduced.slice(0, reduced.indexOf("@keyframes"))).toMatch(
    /animation: radar-cold-fade 150ms ease-out both;\s*\}\s*\}\s*$/,
  );
});

it("makes first-run starter prompts look clickable but quiet", () => {
  const rest = rule(attentionCss, ".first-run-prompts button");
  expect(rest).toMatch(/border: 1px solid transparent/);
  expect(rest).toMatch(/background: transparent/);
  const hover = rule(
    attentionCss,
    ".first-run-prompts button:not(:disabled):is(:hover, :focus-visible)",
  );
  expect(hover).toMatch(/border-color: var\(--border\)/);
  expect(hover).toMatch(/background: var\(--hover-tint\)/);
  expect(hover).not.toMatch(/var\(--primary\)/);
});
