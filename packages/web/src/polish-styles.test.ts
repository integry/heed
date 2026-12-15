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

it("fills the Today toggle dark while pressed", () => {
  const pressed = rule(
    radarCss,
    '.radar-zoom-controls .radar-today-toggle[aria-pressed="true"]',
  );
  expect(pressed).toMatch(/background: var\(--text\)/);
  expect(pressed).toMatch(/color: var\(--radar-card\)/);
});

it("uses a single phone switch instead of a segmented control", () => {
  expect(rule(css("phone-workspace.css"), ".phone-switch")).toMatch(
    /border-radius: 999px/,
  );
  expect(attentionCss).not.toContain(".phone-tabs");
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
  expect(stylesCss).toContain(".settings-group button:not(.close-control) {");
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

it("floats replies only on desktop, above the shortcuts when visible", () => {
  expect(rule(attentionCss, ".command-overlay")).not.toMatch(
    /position: absolute/,
  );
  const desktop = (selector: string) =>
    mediaRule(attentionCss, "(min-width: 761px)", selector);
  expect(desktop(".command-overlay")).toContain("position: absolute");
  expect(desktop(".command-overlay")).toContain("bottom: calc(100% + 8px)");
  expect(
    desktop(
      ".command-bar:not(:has(.command-prompts)) .command-dock:has(.command-conversation)",
    ),
  ).toContain("position: relative");
  expect(desktop(".command-conversation")).toContain("max-height: min(260px");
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

it("keeps room for Up next beside a scrollable queue of questions", () => {
  const selector =
    '.attention-stream:not([data-review]) > [data-group="needs"]:has(+ [data-group="today"])';
  expect(rule(attentionCss, selector)).toContain("max-height: 40%");
  expect(rule(attentionCss, selector)).toContain("overflow-y: auto");
  expect(
    rule(
      css("phone-workspace.css"),
      '.attention-app[data-phone-tab="list"] .attention-field',
    ),
  ).toContain("overflow: auto");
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
    rule(
      css("phone-workspace.css"),
      '.attention-app[data-phone-tab="list"] .attention-field',
    ),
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
  // rings' fill), or a ring's radius, so nothing triggers layout.
  const keyframes = [...block.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)]
    .map(([, body]) => body)
    .join("\n");
  const properties = [...keyframes.matchAll(/^\s*([\w-]+):/gm)].map(
    ([, name]) => name,
  );
  expect(new Set(properties)).toEqual(
    new Set(["fill-opacity", "opacity", "r", "scale"]),
  );
  // Each ring eases from its loading radius to its final one over 300 ms,
  // and the bubbles start growing once it is there.
  expect(
    rule(
      radarCss,
      '.radar-chart[data-cold-start="settle"] .radar-band[data-ring-from]',
    ),
  ).toMatch(/animation: radar-ring-settle 300ms ease-out;/);
  expect(block).toMatch(
    /@keyframes radar-ring-settle \{\s*from \{\s*r: var\(--ring-from\);/,
  );
  // The drop highlight, the drag ring tags and their pill never take part,
  // and a drag stops the settle.
  expect(block).not.toMatch(
    /radar-drop-ring|radar-drop-cell|radar-drag-ring-label|radar-drop-label|radar-band-pill/,
  );
  // Each bubble grows from 0.4 with a slight overshoot, after the sector
  // lines, and its label fades in just after it.
  expect(
    rule(
      radarCss,
      '.radar-chart[data-cold-start="settle"]:not([data-dragging="true"]) .radar-node[data-settle] > .radar-bubble',
    ),
  ).toMatch(
    /animation: radar-settle-grow 320ms cubic-bezier\(0\.34, 1\.4, 0\.64, 1\)\s+calc\(300ms \+ var\(--settle-delay, 0ms\)\) both/,
  );
  expect(block).toMatch(
    /@keyframes radar-settle-grow \{\s*from \{\s*scale: 0\.4;/,
  );
  expect(
    rule(
      radarCss,
      '.radar-chart[data-cold-start="settle"]:not([data-dragging="true"]) .radar-bubble-label[data-settle]',
    ),
  ).toMatch(/calc\(440ms \+ var\(--settle-delay, 0ms\)\)/);
  // The key and zoom controls keep their room while loading and come last.
  expect(
    rule(
      radarCss,
      '.radar-frame[data-cold-start="loading"] > .radar-footer > *',
    ),
  ).toMatch(/visibility: hidden/);
  expect(
    rule(
      radarCss,
      '.radar-frame[data-cold-start="settle"] > .radar-footer > *',
    ),
  ).toMatch(/animation: radar-cold-fade 200ms ease-out 680ms both/);
  // A slow load's status shows after about 2.5 s, without a timer.
  expect(rule(radarCss, ".radar-loading-status")).toMatch(
    /position: absolute;[\s\S]*animation: radar-cold-fade 300ms ease-out 2\.5s both/,
  );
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

it("reveals the headline and the right column with transforms and opacity only", () => {
  const start = attentionCss.indexOf(
    "/*\n * The cold start (`radar-cold-start.ts`, `WorkspaceShell.tsx`).",
  );
  expect(start).toBeGreaterThanOrEqual(0);
  const block = attentionCss.slice(start);
  const keyframes = [...block.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n\}/g)]
    .map(([, body]) => body)
    .join("\n");
  const properties = [...keyframes.matchAll(/^\s*([\w-]+):/gm)].map(
    ([, name]) => name,
  );
  expect(new Set(properties)).toEqual(new Set(["opacity", "translate"]));
  // The headline rises 4 px over 200 ms; the cards 8 px, 60 ms apart.
  expect(
    rule(
      attentionCss,
      '.attention-app[data-cold-start="settle"] .day-sentence :is(h1, .day-counts)',
    ),
  ).toMatch(/animation: shell-rise-small 200ms ease-out both/);
  expect(block).toMatch(
    /@keyframes shell-rise-small \{\s*from \{\s*translate: 0 4px;/,
  );
  expect(block).toMatch(
    /@keyframes shell-rise \{\s*from \{\s*translate: 0 8px;/,
  );
  const delays = [1, 2, 3].map((n) =>
    parseFloat(
      rule(
        attentionCss,
        `.attention-app[data-cold-start="settle"] .attention-stream > :nth-child(${n})`,
      ).replace(/.*animation-delay: /, ""),
    ),
  );
  expect(delays).toEqual([80, 140, 200]);
  // The hint links under the radar fade in with the radar's key.
  expect(
    rule(
      attentionCss,
      '.attention-app[data-cold-start="settle"] .command-prompts > *',
    ),
  ).toMatch(/animation: shell-fade 200ms ease-out 680ms both/);
  // Reduced motion: one plain 150 ms fade.
  const reduced = block.slice(
    block.indexOf("@media (prefers-reduced-motion: reduce)"),
  );
  expect(reduced.slice(0, reduced.indexOf("@keyframes"))).toMatch(
    /animation: shell-fade 150ms ease-out both;\s*\}\s*\}\s*$/,
  );
  // The slots keep their height while empty, so nothing moves.
  expect(rule(attentionCss, ".day-counts")).toMatch(/min-height: 1\.4em/);
  expect(rule(attentionCss, ".command-prompts")).toMatch(/min-height: calc/);
});

it("lays the desktop page out as one grid: a narrow rail beside the radar", () => {
  expect(attentionCss).toMatch(/--layout-max: 1360px/);
  expect(attentionCss).toMatch(/--rail-width: clamp\(300px, 31vw, 350px\)/);
  expect(attentionCss).toMatch(/--stage-gap: 16px/);
  expect(rule(attentionCss, ".attention-stage")).toMatch(
    /grid-template-columns: minmax\(0, 1fr\) var\(--rail-width\)/,
  );
  // The header row: the headline block left, the date and pill right,
  // centred on it.
  const header = mediaRule(
    attentionCss,
    "(min-width: 761px)",
    ".attention-header",
  );
  expect(header).toMatch(/display: grid/);
  expect(header).toContain("grid-template-columns: auto minmax(0, 1fr) auto");
  const heading = rule(
    attentionCss,
    '.attention-header :is(.day-sentence h1:not([data-needs="true"]), .needs-headline)',
  );
  expect(heading).toContain("text-overflow: ellipsis");
  expect(heading).toContain("white-space: nowrap");
  expect(header).toMatch(/align-items: center/);
});

it("makes the desktop right column one full-height card, the radar card's twin", () => {
  const rail = mediaRule(
    attentionCss,
    "(min-width: 761px)",
    ".attention-stream",
  );
  const frame = rule(radarCss, ".radar-frame");
  for (const declaration of [
    "border: 1px solid var(--border, var(--ring))",
    "border-radius: 16px",
    "background: var(--surface)",
  ]) {
    expect(frame).toContain(declaration);
    expect(rail).toContain(declaration);
  }
  // Its sections are bands inside it, not floating boxes.
  expect(
    mediaRule(
      attentionCss,
      "(min-width: 761px)",
      ".attention-stream :is(.attention-card, .item-card, .shell-card)",
    ),
  ).toMatch(/border: 0/);
  expect(
    mediaRule(
      attentionCss,
      "(min-width: 761px)",
      '.attention-stream > :is([data-group="needs"], .attention-needs-strip)',
    ),
  ).toMatch(/var\(--attention-soft\)/);
});

it("puts the desktop text line under the radar column, hint links flush left", () => {
  expect(
    mediaRule(attentionCss, "(min-width: 761px)", ".attention-footer"),
  ).toMatch(
    /padding-inline-end: calc\(var\(--rail-width\) \+ var\(--stage-gap\)\)/,
  );
  expect(mediaRule(attentionCss, "(min-width: 761px)", ".command-bar")).toMatch(
    /width: min\(640px, 100%\)/,
  );
  expect(
    mediaRule(
      attentionCss,
      "(min-width: 761px)",
      ".command-prompts, .view-toast",
    ),
  ).toMatch(/justify-content: flex-start/);
});

it("limits agent and project-disc hover emphasis to hover-capable pointers", () => {
  for (const [source, selector] of [
    [css("agents.css"), ".agent-pill:hover"],
    [radarCss, ".radar-bubble:hover .radar-disc[data-project]"],
  ] as const) {
    const start = source.indexOf("@media (hover: hover)");
    expect(start).toBeGreaterThanOrEqual(0);
    expect(source.indexOf(selector)).toBeGreaterThan(start);
    expect(source.slice(start).split("\n}")[0]).toContain(selector);
  }
  expect(rule(radarCss, ".radar-bubble:focus-visible .radar-disc")).toMatch(
    /stroke: var\(--text\)/,
  );
});

it("never hides the shortcuts row by desktop view or width", () => {
  const flat = attentionCss.replace(/\s+/g, " ");
  for (const match of flat.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    if (/command-prompts/.test(match[1]) && !/:not\(/.test(match[1]))
      expect(match[2], match[1]).not.toMatch(/display: none/);
  }
  expect(attentionCss).not.toContain('data-view="large"');
});
