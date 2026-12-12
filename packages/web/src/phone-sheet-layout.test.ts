// @vitest-environment node
/// <reference types="node" />

/**
 * Lays out the phone Radar view's bottom sheet with the app's real CSS in
 * headless Chrome or Chromium, which jsdom cannot do. Set CHROME_PATH to pick
 * the browser; the test is skipped when none is installed.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, expect, it } from "vitest";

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
afterAll(() => rmSync(dir, { recursive: true, force: true }));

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

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}
interface Layout {
  width: number;
  height: number;
  tabs: Box;
  emptySlotsHidden: boolean;
  exit: Box;
  truncated: boolean;
  commandBar: Box;
  sheet: Box;
  body: { scrollHeight: number; clientHeight: number };
  buttons: (Box & { text: string; hit: boolean })[];
}

/**
 * Headless Chrome keeps a minimum window width, so the app loads in an
 * iframe of exactly the phone's size and the outer page reports its layout.
 */
function measure(width: number, height: number) {
  writeFileSync(join(dir, "app.html"), app);
  writeFileSync(
    join(dir, "frame.html"),
    `<!doctype html>
<html>
  <body style="margin: 0">
    <iframe src="app.html" style="border: 0; width: ${width}px; height: ${height}px"></iframe>
    <script>
      const frame = document.querySelector("iframe");
      frame.addEventListener("load", () => {
        const view = frame.contentWindow;
        const doc = view.document;
        const box = (element) => {
          const { top, bottom, left, right } = element.getBoundingClientRect();
          return { top, bottom, left, right };
        };
        const one = (selector) => box(doc.querySelector(selector));
        const body = doc.querySelector(".item-card-body");
        const buttons = [...doc.querySelectorAll(".item-card-foot button")].map(
          (button) => {
            const at = box(button);
            const hit = doc.elementFromPoint(
              (at.left + at.right) / 2,
              (at.top + at.bottom) / 2,
            );
            return { ...at, text: button.textContent, hit: button.contains(hit) };
          },
        );
        const result = document.createElement("pre");
        result.id = "layout";
        result.textContent = JSON.stringify({
          width: view.innerWidth,
          height: view.innerHeight,
          tabs: one(".phone-tabs"),
          emptySlotsHidden: [...doc.querySelectorAll(".workspace-menu-slot, .workspace-menu-divider")].every(el=>view.getComputedStyle(el).display==="none"),
          exit: one(".command-feedback button"),
          truncated: [...doc.querySelectorAll(".command-reply-title")].some(el=>el.scrollWidth>el.clientWidth && view.getComputedStyle(el).textOverflow==="ellipsis"),
          commandBar: one(".attention-footer"),
          sheet: one(".attention-stream[data-card]"),
          body: { scrollHeight: body.scrollHeight, clientHeight: body.clientHeight },
          buttons,
        });
        document.body.append(result);
      });
    </script>
  </body>
</html>`,
  );
  return new Promise<Layout>((resolve, reject) => {
    execFile(
      browser!,
      [
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--allow-file-access-from-files",
        "--virtual-time-budget=5000",
        "--dump-dom",
        pathToFileURL(join(dir, "frame.html")).href,
      ],
      { timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        const json = /<pre id="layout">([^<]*)<\/pre>/.exec(stdout)?.[1];
        if (json) resolve(JSON.parse(json.replaceAll("&amp;", "&")) as Layout);
        else reject(error ?? new Error("The page reported no layout"));
      },
    );
  });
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
  60_000,
);
