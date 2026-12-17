// @vitest-environment node
/// <reference types="node" />

/**
 * Lays out the open suggestions panel with the app's real CSS in headless
 * Chrome or Chromium, which jsdom cannot do: with the chip at the bottom of
 * the right column (desktop) or below the fold of the phone's list, the
 * panel must still open on screen. Set CHROME_PATH to pick the browser; the
 * test is skipped when none is installed.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { popoverPlacement } from "./Suggestions";

const BROWSERS = [
  process.env.CHROME_PATH,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
const browser = BROWSERS.find((path) => path && existsSync(path));

const dir = mkdtempSync(join(tmpdir(), "heed-suggestions-"));

const css = (name: string) =>
  pathToFileURL(join(import.meta.dirname, name)).href;

const rows = Array.from(
  { length: 30 },
  (_, index) => `<li class="suggestion-row">
    <div class="suggestion-main"><span class="suggestion-text"><strong>Suggestion ${index + 1}</strong><span class="suggestion-meta">Codex · The build warns on every run.</span></span></div>
    <span class="suggestion-actions"><button class="primary">Add</button><button class="subtle">Dismiss</button></span>
  </li>`,
).join("");

/** The open panel; `sheet` makes it the phone's bottom sheet. */
const panel = (sheet: boolean) => `<div
    class="suggestions-panel"
    role="dialog"
    tabindex="-1"
    ${sheet ? "data-sheet" : ""}
  >
    ${sheet ? '<span aria-hidden="true" class="suggestions-handle"></span>' : ""}
    <div class="suggestions-head"><strong class="suggestions-title">Suggestions · 30</strong><button class="text-control">Dismiss all</button></div>
    <ul class="suggestion-list">${rows}</ul>
  </div>`;

const chip = `<button class="suggestions-chip" aria-expanded="true">Suggestions · 30<span class="suggestions-caret">▾</span></button>`;

const page = (body: string) => `<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width" />
    <link rel="stylesheet" href="${css("styles.css")}" />
  </head>
  <body>${body}</body>
</html>`;

/**
 * The right column, scrolling on its own, with a normal Up next list above
 * the chip, which is its last band.
 */
const desktop = page(`
  <aside class="attention-stream" style="position: fixed; top: 0; right: 0; bottom: 0; width: 420px; display: flex; flex-direction: column; overflow: auto">
    <ol style="flex: 1 0 auto; margin: 0">${Array.from(
      { length: 12 },
      (_, index) => `<li style="padding: 20px 16px">Up next ${index + 1}</li>`,
    ).join("")}</ol>
    <section class="suggestions" data-open="true">${chip}${panel(false)}</section>
  </aside>`);

/** The phone's list, long enough that the chip is below the fold. */
const phone = page(`
  <main class="phone-list" style="height: 100dvh; overflow: auto">
    ${Array.from(
      { length: 30 },
      (_, index) => `<p style="padding: 12px 20px">Item ${index + 1}</p>`,
    ).join("")}
    <section class="suggestions" data-open="true">${chip}${panel(true)}</section>
  </main>`);

let chrome: Browser | undefined;
beforeAll(async () => {
  if (!browser) return;
  writeFileSync(join(dir, "desktop.html"), desktop);
  writeFileSync(join(dir, "phone.html"), phone);
  chrome = await chromium.launch({
    executablePath: browser,
    args: ["--allow-file-access-from-files"],
    timeout: 45_000,
  });
}, 60_000);

afterAll(async () => {
  try {
    await chrome?.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

async function open(name: string, width: number, height: number) {
  if (!chrome) throw new Error("Chrome was not started");
  const tab = await chrome.newPage({ viewport: { width, height } });
  const failures: string[] = [];
  tab.on("requestfailed", (request) => {
    failures.push(request.url() + ": " + request.failure()?.errorText);
  });
  await tab.goto(pathToFileURL(join(dir, name)).href, { timeout: 30_000 });
  await tab.evaluate(() => document.fonts.ready);
  expect(failures).toEqual([]);
  return tab;
}

/** Where the panel is, whether it scrolls, and whether it is on top. */
function measurePanel(tab: Page) {
  return tab.evaluate(() => {
    const panel = document.querySelector<HTMLElement>(".suggestions-panel")!;
    const { top, bottom, left, right } = panel.getBoundingClientRect();
    const hit = document.elementFromPoint(
      (left + right) / 2,
      (top + bottom) / 2,
    );
    const lastRow = panel.querySelector(".suggestion-row:last-child")!;
    panel.scrollTop = panel.scrollHeight;
    const last = lastRow.getBoundingClientRect();
    return {
      top,
      bottom,
      left,
      right,
      position: getComputedStyle(panel).position,
      onTop: panel.contains(hit),
      scrolls: panel.scrollHeight > panel.clientHeight,
      lastRowReachable: last.bottom <= bottom + 1 && last.top >= top,
    };
  });
}

it.skipIf(!browser).each([
  [1920, 1080],
  [1280, 720],
])(
  "opens the panel upward from the chip, on screen and on top of the column, at %i×%i",
  async (width, height) => {
    const tab = await open("desktop.html", width, height);
    try {
      const boxes = await tab.evaluate(() => {
        const box = (element: Element) => {
          const { top, bottom, left, right } = element.getBoundingClientRect();
          return { top, bottom, left, right };
        };
        return {
          chip: box(document.querySelector(".suggestions-chip")!),
          column: box(document.querySelector(".suggestions")!),
        };
      });
      // The chip sits at the bottom of the screen, where the old inline
      // panel opened below the fold.
      expect(boxes.chip.bottom).toBeGreaterThan(height - 60);
      const style = popoverPlacement(boxes.chip, boxes.column, {
        width,
        height,
      });
      await tab.evaluate((style) => {
        Object.assign(
          document.querySelector<HTMLElement>(".suggestions-panel")!.style,
          Object.fromEntries(
            Object.entries(style).map(([key, value]) => [
              key,
              typeof value === "number" ? `${value}px` : value,
            ]),
          ),
        );
      }, style);
      const layout = await measurePanel(tab);
      expect(layout.position).toBe("fixed");
      expect(layout.top).toBeGreaterThanOrEqual(0);
      expect(layout.left).toBeGreaterThanOrEqual(0);
      expect(layout.right).toBeLessThanOrEqual(width);
      // It ends just above the chip and stays inside the column's inset.
      expect(layout.bottom).toBeLessThanOrEqual(boxes.chip.top);
      expect(layout.bottom).toBeGreaterThan(boxes.chip.top - 16);
      expect(layout.left).toBeGreaterThanOrEqual(boxes.column.left);
      expect(layout.right).toBeLessThanOrEqual(boxes.column.right);
      expect(layout.onTop).toBe(true);
      // Thirty suggestions are taller than the screen: it scrolls inside.
      expect(layout.scrolls).toBe(true);
      expect(layout.lastRowReachable).toBe(true);
    } finally {
      await tab.close();
    }
  },
  60_000,
);

it.skipIf(!browser).each([
  [390, 844],
  [320, 640],
])(
  "opens a bottom sheet over the phone's list at %i×%i",
  async (width, height) => {
    const tab = await open("phone.html", width, height);
    try {
      const chipTop = await tab.evaluate(
        () =>
          document.querySelector(".suggestions-chip")!.getBoundingClientRect()
            .top,
      );
      // The chip is below the fold of the list...
      expect(chipTop).toBeGreaterThan(height);
      const layout = await measurePanel(tab);
      // ...and the sheet is pinned to the bottom of the screen anyway.
      expect(layout.position).toBe("fixed");
      expect(layout.left).toBe(0);
      expect(layout.right).toBe(width);
      expect(Math.round(layout.bottom)).toBe(height);
      expect(layout.top).toBeGreaterThan(0);
      expect(layout.onTop).toBe(true);
      expect(layout.scrolls).toBe(true);
      expect(layout.lastRowReachable).toBe(true);
    } finally {
      await tab.close();
    }
  },
  60_000,
);
