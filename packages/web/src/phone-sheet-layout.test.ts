// @vitest-environment node
/// <reference types="node" />

/**
 * Lays out the phone Radar view's bottom sheet with the app's real CSS in
 * headless Chrome or Chromium, which jsdom cannot do. Set CHROME_PATH to pick
 * the browser; the test is skipped when none is installed.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, errors, type Browser } from "playwright-core";
import { afterAll, beforeAll, expect, it } from "vitest";

const BROWSERS = [
  process.env.CHROME_PATH,
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
const browser = BROWSERS.find((path) => path && existsSync(path));

const dir = mkdtempSync(join(tmpdir(), "heed-phone-sheet-"));

const css = (name: string) =>
  pathToFileURL(join(import.meta.dirname, name)).href;

/** The phone Radar view with an open card whose body is far taller than the sheet. */
const app = `<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width" />
    <link rel="stylesheet" href="${css("styles.css")}" />
    <link rel="stylesheet" href="${css("radar.css")}" />
  </head>
  <body>
    <div id="root">
      <div class="attention-app" data-phone-tab="radar">
        <header class="attention-header"><span class="wordmark">heed</span>
         <div hidden>
           <div class="workspace-menu-group workspace-menu-slot"></div>
           <div class="workspace-menu-divider"></div>
           <div class="workspace-menu-group">Settings</div>
           <div class="workspace-menu-divider"></div>
           <div class="workspace-menu-group workspace-menu-slot"></div>
         </div>
        </header>
        <div class="phone-tabs" role="tablist">
          <button role="tab" aria-selected="false">List</button>
          <button role="tab" aria-selected="true">Radar</button>
        </div>
        <main class="attention-stage">
          <section class="attention-field" data-lens="radar">
            <div class="day-sentence"><h1>Nothing needs you.</h1></div>
            <div class="attention-lens"><div class="radar"></div></div>
          </section>
          <aside class="attention-stream" data-card="true">
            <div class="phone-sheet-handle"></div>
            <section class="item-card">
              <div class="item-card-body">
                <h2>Russian proofreading</h2>
                ${Array.from(
                  { length: 40 },
                  (_, line) => `<p>Dependency or history line ${line + 1}</p>`,
                ).join("")}
              </div>
              <div class="item-card-foot">
                <button class="item-card-button" data-primary>✓ Done</button>
                <button class="item-card-button">Won't do</button>
                <button class="item-card-button">⋯</button>
              </div>
            </section>
          </aside>
        </main>
        <footer class="attention-footer">
          <div class="command-bar">
            <div class="command-overlay">
              <div class="command-feedback">
                <p class="command-reply-context"><span>Replying to ChatGPT · </span><span class="attention-project-badge">TG</span><span class="command-reply-title">Client repo &amp; builds and automated deployments</span></p>
                <button class="text-control">Exit reply</button>
              </div>
            </div>
            <form class="command-controls"><input aria-label="Command" /></form>
          </div>
        </footer>
      </div>
    </div>
  </body>
</html>`;

// Use the installed browser, with a fresh context and exact CSS viewport per
// case. A CLI --dump-dom snapshot can finish without ever seeing the iframe's
// layout marker; here we await the page itself, not a virtual time budget.
const fixture = join(dir, "app.html");
let chrome: Browser | undefined;
beforeAll(async () => {
  if (!browser) return;
  writeFileSync(fixture, app);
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

async function measure(width: number, height: number) {
  if (!chrome) throw new Error("Chrome was not started");
  for (let attempt = 0; ; attempt++) {
    const page = await chrome.newPage({ viewport: { width, height } });
    try {
      // Only a stalled navigation gets one fresh page. Never retry a bad
      // measurement, missing asset, or failed assertion.
      const failures: string[] = [];
      page.on("requestfailed", (request) => {
        failures.push(request.url() + ": " + request.failure()?.errorText);
      });
      try {
        await page.goto(pathToFileURL(fixture).href, { timeout: 30_000 });
      } catch (error) {
        if (attempt === 0 && error instanceof errors.TimeoutError) continue;
        throw error;
      }
      await page
        .locator(".attention-stream[data-card] .item-card-foot")
        .waitFor({ state: "visible", timeout: 10_000 });
      const layout = await page.evaluate(async () => {
        await document.fonts.ready;
        const box = (element: Element) => {
          const { top, bottom, left, right } = element.getBoundingClientRect();
          return { top, bottom, left, right };
        };
        const one = (selector: string) =>
          box(document.querySelector(selector)!);
        const body = document.querySelector(".item-card-body")!;
        const buttons = [
          ...document.querySelectorAll(".item-card-foot button"),
        ].map((button) => {
          const at = box(button);
          const hit = document.elementFromPoint(
            (at.left + at.right) / 2,
            (at.top + at.bottom) / 2,
          );
          return { ...at, text: button.textContent, hit: button.contains(hit) };
        });
        return {
          width: window.innerWidth,
          height: window.innerHeight,
          tabs: one(".phone-tabs"),
          emptySlotsHidden: [
            ...document.querySelectorAll(
              ".workspace-menu-slot, .workspace-menu-divider",
            ),
          ].every((el) => getComputedStyle(el).display === "none"),
          exit: one(".command-feedback button"),
          truncated: [
            ...document.querySelectorAll(".command-reply-title"),
          ].some(
            (el) =>
              el.scrollWidth > el.clientWidth &&
              getComputedStyle(el).textOverflow === "ellipsis",
          ),
          commandBar: one(".attention-footer"),
          sheet: one(".attention-stream[data-card]"),
          body: {
            scrollHeight: body.scrollHeight,
            clientHeight: body.clientHeight,
          },
          buttons,
        };
      });
      expect(failures).toEqual([]);
      return layout;
    } finally {
      await page.close();
    }
  }
}

it.skipIf(!browser).each([
  [360, 740],
  [390, 844],
])(
  "keeps the sheet's actions visible and uncovered at %i×%i",
  async (width, height) => {
    const layout = await measure(width, height);
    expect(layout).toMatchObject({ width, height });
    expect(layout.emptySlotsHidden).toBe(true);
    expect(layout.truncated).toBe(true);
    expect(layout.exit.right).toBeLessThanOrEqual(width);
    expect(layout.exit.left).toBeGreaterThan(0);
    // The sheet fits between the List | Radar switch and the command bar...
    expect(layout.sheet.top).toBeGreaterThanOrEqual(layout.tabs.bottom);
    expect(layout.sheet.bottom).toBeLessThanOrEqual(layout.commandBar.top);
    // ...its long body scrolls inside it...
    expect(layout.body.scrollHeight).toBeGreaterThan(layout.body.clientHeight);
    // ...and every footer button is on screen, in the sheet and on top.
    expect(layout.buttons.map((button) => button.text)).toEqual([
      "✓ Done",
      "Won't do",
      "⋯",
    ]);
    for (const button of layout.buttons) {
      expect(button.top).toBeGreaterThanOrEqual(0);
      expect(button.left).toBeGreaterThanOrEqual(0);
      expect(button.right).toBeLessThanOrEqual(width);
      expect(button.bottom).toBeLessThanOrEqual(height);
      expect(button.bottom).toBeLessThanOrEqual(layout.sheet.bottom);
      expect(button.hit, `${button.text} is covered`).toBe(true);
    }
  },
  90_000,
);
