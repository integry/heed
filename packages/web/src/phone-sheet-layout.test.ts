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
import { build } from "vite";
import { goal, liveProjects, snapshot } from "./workspace-fixtures";
import type { CanvasItem } from "@heedwork/core";
import { PHONE_HOLD_MS } from "./use-canvas-drag";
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
        <header class="attention-header"><button>Menu</button><span class="wordmark">heed</span><button class="phone-switch">List</button></header>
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
        body.scrollTop = body.scrollHeight;
        return {
          clearance:
            one(".item-card-foot").top - box(body.lastElementChild!).bottom,
          width: window.innerWidth,
          height: window.innerHeight,
          header: one(".attention-header"),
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
  [320, 640],
  [360, 740],
  [390, 844],
])(
  "keeps the sheet's actions visible and uncovered at %i×%i",
  async (width, height) => {
    const layout = await measure(width, height);
    expect(layout).toMatchObject({ width, height });
    expect(layout.clearance).toBeGreaterThanOrEqual(27);
    expect(layout.emptySlotsHidden).toBe(true);
    expect(layout.truncated).toBe(true);
    expect(layout.exit.right).toBeLessThanOrEqual(width);
    expect(layout.exit.left).toBeGreaterThan(0);
    // The sheet fits between the List | Radar switch and the command bar...
    expect(layout.sheet.top).toBeGreaterThanOrEqual(layout.header.bottom);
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

const outDir = join(dir, "radar");
beforeAll(async () => {
  if (!browser) return;
  await build({
    root: import.meta.dirname,
    configFile: false,
    logLevel: "silent",
    define: { "import.meta.env.HEED_VERSION": JSON.stringify("test") },
    build: { outDir, minify: false, copyPublicDir: false },
  });
}, 60000);

const longHiddenTitle =
  "Review the proposed production deployment and verify every customer’s settings";

async function heavyDay(
  page: import("playwright-core").Page,
  acknowledge = false,
  delaySnapshot?: (send: () => void) => void,
  includeRolledOver = true,
  command = false,
) {
  const projects = [
    "inbox",
    "goforex",
    "heed",
    "digvin",
    "trading",
    "solv",
  ].map((id, sort) => ({
    ...liveProjects.find((p) => p.id === id)!,
    sort,
  }));
  const items: CanvasItem[] = Array.from({ length: 20 }, (_, i) => ({
    ...goal,
    id: "t" + i,
    title: i === 0 ? "Russian proofreading" : "Task " + i,
    project_id:
      projects[i < 4 ? 1 : i < 10 ? 2 : i < 14 ? 3 : i < 17 ? 4 : 5].id,
    priority: (i % 10) + 1,
    progress: { done: 0, total: 0 },
    ...(i >= 8 &&
      i < 13 && {
        handoff: 1,
        handoff_note: "Approve?",
        ...(command && { agent_name: "Claude Code (background worker)" }),
      }),
  }));
  if (delaySnapshot) {
    Object.assign(items[0], {
      status: "active",
      agent_name: "Codex",
      title:
        "Investigate the production regression in checkout, authorization and webhook delivery across regions",
      last_heartbeat_at: "2024-04-03T11:59:30Z",
    });
    for (const item of items.slice(8, 13)) {
      item.agent_name = "Claude";
      item.title =
        "Approve the release strategy for affected projects and verify the resulting deployment";
    }
    items.push(
      {
        ...goal,
        id: "done",
        status: "done",
        completed_at: "2024-04-03T10:00:00Z",
        completed_band: "today",
      },
      { ...goal, id: "hidden", hidden: 1, title: longHiddenTitle },
      ...Array.from({ length: includeRolledOver ? 12 : 0 }, (_, i) => ({
        ...goal,
        id: "rolled-" + i,
        scheduled_on: "2024-03-27",
      })),
    );
  }
  const time = new Date("2024-04-03T12:00:00Z");
  if (command) await page.clock.install({ time });
  else await page.clock.setFixedTime(time);
  await page.route("**/*", (route) => {
    const { pathname, host } = new URL(route.request().url());
    if (host !== "localhost") return route.abort();
    if (command && pathname === "/api/command")
      return route.fulfill({
        json: {
          summary: "Which project?",
          needsClarification: true,
          options: ["Billing", "Invoices"],
          mentions: items.map(({ id }) => id),
          changes: [],
        },
      });
    if (pathname.startsWith("/api/"))
      return route.fulfill({
        json:
          pathname === "/api/me"
            ? {
                workspaceId: "default",
                user: { id: "user-1", email: "test@example.test", name: null },
                capabilities: { command, transcription: false },
              }
            : [],
      });
    if (pathname !== "/" && !pathname.startsWith("/assets/"))
      return route.abort();
    return route.fulfill({
      path: join(outDir, pathname === "/" ? "index.html" : pathname),
    });
  });
  const moves: unknown[] = [];
  let seq = 1;
  await page.routeWebSocket("**/ws**", (ws) => {
    ws.onMessage((raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type !== "UPDATE_ITEM") return;
      moves.push(msg.input);
      if (!acknowledge) return;
      const item = items.find((i) => i.id === msg.input.item_id)!;
      if (msg.input.project) item.project_id = msg.input.project;
      if (msg.input.scheduled_on) item.scheduled_on = msg.input.scheduled_on;
      if (msg.input.priority) item.priority = msg.input.priority;
      ws.send(JSON.stringify({ type: "ITEM_UPSERT", seq: ++seq, item }));
      ws.send(
        JSON.stringify({ type: "ACK", seq: ++seq, requestId: msg.requestId }),
      );
    });
    const send = () =>
      ws.send(JSON.stringify({ ...snapshot, items, projects }));
    if (delaySnapshot) delaySnapshot(send);
    else send();
  });
  await page.goto("http://localhost/");

  return moves;
}

it.skipIf(!browser).each([761, 1120, 1220, 1280, 1400])(
  "keeps the live desktop headline and all counts visible at %ipx without shifting the radar",
  async (width) => {
    const page = await chrome!.newPage({
      viewport: { width, height: 850 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      let send: (() => void) | undefined;
      await heavyDay(page, false, (start) => (send = start));
      await expect.poll(() => Boolean(send)).toBe(true);
      const frame = page.locator(".radar-frame");
      const loading = await frame.boundingBox();
      send!();
      await page
        .getByText("12 rolled over", { exact: false })
        .first()
        .waitFor();
      expect(await frame.boundingBox()).toEqual(loading);
      const layout = await page.evaluate(() => {
        const headline =
          document.querySelector<HTMLElement>(".needs-headline")!;
        const counts = document.querySelector<HTMLElement>(".day-counts")!;
        const pill = document.querySelector<HTMLElement>(".agent-pill")!;
        return {
          headlineWidth: headline.clientWidth,
          headlineVisible: headline.scrollWidth <= headline.clientWidth,
          headlineText: headline.textContent,
          counts: counts.textContent,
          countsFit: counts.scrollWidth <= counts.clientWidth,
          overlapsPill: [headline, counts].some((el) => {
            const a = el.getBoundingClientRect();
            const b = pill.getBoundingClientRect();
            return (
              a.left < b.right &&
              b.left < a.right &&
              a.top < b.bottom &&
              b.top < a.bottom
            );
          }),
          bodyFits: document.body.scrollWidth <= innerWidth,
          longActiveTask: pill.textContent?.includes("webhook delivery"),
        };
      });
      expect(layout).toMatchObject({
        headlineVisible: true,
        countsFit: true,
        overlapsPill: false,
        bodyFits: true,
        longActiveTask: true,
      });
      expect(layout.headlineWidth).toBeGreaterThan(300);
      expect(layout.headlineText).toMatch(
        /Claude asks about .+, and 4 more need you/,
      );
      expect(layout.counts).toMatch(/1 done.*1 hidden.*12 rolled over/);
    } finally {
      await page.close();
    }
  },
  90000,
);

it.skipIf(!browser).each([1280, 1400])(
  "wraps the hidden title and keeps its popover on screen when Hidden is the last count at %ipx",
  async (width) => {
    const page = await chrome!.newPage({
      viewport: { width, height: 850 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      let send: (() => void) | undefined;
      await heavyDay(page, false, (start) => (send = start), false);
      await expect.poll(() => Boolean(send)).toBe(true);
      send!();
      const hidden = page.getByRole("button", {
        name: "1 hidden",
        exact: true,
      });
      await hidden.click();
      const popup = page.getByRole("dialog", { name: "Hidden", exact: true });
      const title = popup.getByRole("button", {
        name: longHiddenTitle,
        exact: true,
      });
      expect(await title.isVisible()).toBe(true);
      expect(
        await popup.evaluate((el) => {
          const { left, right } = el.getBoundingClientRect();
          return (
            el.scrollWidth <= el.clientWidth && left >= 0 && right <= innerWidth
          );
        }),
      ).toBe(true);
      expect(
        await popup
          .getByRole("button", { name: "Show " + longHiddenTitle })
          .isVisible(),
      ).toBe(true);
    } finally {
      await page.close();
    }
  },
  90000,
);

it.skipIf(!browser).each([
  [1400, 850],
  [1280, 760],
  [390, 844],
])(
  "fits every action and files a project once with Undo at %i×%i",
  async (width, height) => {
    if (!chrome) throw new Error("Chrome was not started");
    const phone = width === 390;
    const page = await chrome.newPage({
      viewport: { width, height },
      isMobile: phone,
      hasTouch: phone,
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      const moves = await heavyDay(page, true);
      const hit = (target: import("playwright-core").Locator) =>
        phone ? target.tap() : target.click();
      const button = (name: string) =>
        page.getByRole("button", { name, exact: true });
      await hit(page.locator(".needs-headline:visible").first());
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const more = page.locator(".item-card-more > button");
      await hit(more);
      const menu = page.locator(".item-card-more .item-card-menu");
      expect(
        await menu.getByRole("menuitem", { name: /^Delete/ }).count(),
      ).toBe(2);
      expect(
        await menu.evaluate(
          (el) =>
            el.clientHeight === el.scrollHeight &&
            [...el.querySelectorAll("button")].every((button) => {
              const r = button.getBoundingClientRect();
              return (
                r.top >= 0 &&
                r.bottom <= innerHeight &&
                r.left >= 0 &&
                r.right <= innerWidth &&
                button.contains(
                  document.elementFromPoint(
                    r.x + r.width / 2,
                    r.y + r.height / 2,
                  ),
                )
              );
            }),
        ),
      ).toBe(true);
      await page.keyboard.press("Escape");
      expect(await more.evaluate((el) => document.activeElement === el)).toBe(
        true,
      );
      const chip = page.locator(".item-card-project > button");
      expect(
        (await chip.locator(".item-project-caret").innerText()).trim(),
      ).toBe("▾");
      await hit(chip);
      const rows = page.getByRole("menuitemradio");
      expect(await rows.last().getAttribute("aria-label")).toBe("Inbox");
      const current = await page
        .getByRole("menuitemradio", { checked: true })
        .getAttribute("aria-label");
      await hit(page.getByRole("menuitemradio", { checked: true }));
      expect(moves).toHaveLength(0);
      await hit(chip);
      const destination = current === "Heed" ? "Goforex" : "Heed";
      await hit(page.getByRole("menuitemradio", { name: destination }));
      const strip = page.locator(".phone-outcome");
      if (phone) {
        const summary = strip.getByText("→ " + destination, { exact: true });
        await summary.waitFor();
        expect(
          await strip
            .getByRole("button", {
              name: new RegExp("Moved .* to " + destination),
            })
            .isVisible(),
        ).toBe(true);
        expect(
          await strip.evaluate((el) => ({
            color: getComputedStyle(el).backgroundColor,
            fullWidth: el.clientWidth === el.parentElement!.clientWidth,
          })),
        ).toEqual({ color: "rgb(32, 43, 64)", fullWidth: true });
        expect(
          await strip
            .getByRole("button", { name: "Dismiss result" })
            .isVisible(),
        ).toBe(true);
        await hit(summary);
      }
      await page
        .getByText(new RegExp("Moved .* to " + destination))
        .first()
        .waitFor();
      if (!phone) {
        expect(await strip.count()).toBe(0);
        // The shortcuts row stays in place, so the view note floats with
        // the other command replies instead of replacing the row.
        expect(
          await page
            .locator(".command-overlay")
            .getByRole("region", { name: "View" })
            .isVisible(),
        ).toBe(true);
        expect(
          await page.getByRole("group", { name: "Quick prompts" }).isVisible(),
        ).toBe(true);
      }
      expect(moves).toHaveLength(1);
      expect(moves[0]).toEqual({
        item_id: expect.any(String),
        project: destination.toLowerCase(),
      });
      await hit(button("Undo"));
      await expect.poll(() => moves.length).toBe(2);
      expect(moves[1]).toEqual({
        item_id: expect.any(String),
        project: liveProjects.find((p) => p.name === current)!.id,
      });
    } finally {
      await page.close();
    }
  },
  90000,
);

// A single touchmove followed by a stationary release catches a geometry
// change that a second move would mask by recomputing the target.
it.skipIf(!browser)(
  "drops into the project and ring announced before the phone finish targets appear",
  async () => {
    if (!chrome) throw new Error("Chrome was not started");
    const page = await chrome.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      const moves = await heavyDay(page);
      const bubble = page.locator('[data-radar-bubble="t0"]');
      await bubble.waitFor({ state: "attached" });
      await page.getByRole("button", { name: "Radar", exact: true }).click();
      await bubble.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const chart = page.locator(".radar-chart");
      const before = await chart.boundingBox();
      const start = await bubble.evaluate((e) => {
        const m = (e as SVGGraphicsElement).getScreenCTM()!;
        return { x: m.e, y: m.f };
      });
      // Just inside the Heed/Today cell. A footer in flow used to shrink the
      // chart by 91px and put the same point in dig.vin / This week.
      const point = await page
        .locator(".radar-band")
        .first()
        .evaluate((e) => {
          const p = new DOMPoint(
            400 + Math.cos(0.62) * 225,
            380 + Math.sin(0.62) * 225,
          ).matrixTransform((e as SVGGraphicsElement).getScreenCTM()!);
          return { x: p.x, y: p.y };
        });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [start],
      });
      await page.waitForTimeout(PHONE_HOLD_MS + 150);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [point],
      });
      await page.locator('[data-drop-finish="done"]').waitFor();
      expect(await page.locator(".radar-drop-label").textContent()).toBe(
        "Heed · Today",
      );
      expect(await chart.boundingBox()).toEqual(before);
      expect(moves).toHaveLength(0);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
      await expect.poll(() => moves.length).toBe(1);
      expect(moves[0]).toMatchObject({ item_id: "t0", project: "heed" });
      expect(moves[0]).not.toHaveProperty("scheduled_on");
    } finally {
      await page.close();
    }
  },
  90000,
);

async function undoViewChange(page: import("playwright-core").Page) {
  const line = page.getByRole("textbox", { name: "Workspace command" });
  await line.fill("zoom into today");
  await line.press("Enter");
  const toast = page.getByRole("region", { name: "View", exact: true });
  await toast.getByText("Zoomed into Today").waitFor();
  // A real click fails if the old reply or the idle chip covers the view Undo.
  await toast.getByRole("button", { name: "Undo" }).click();
  await toast.waitFor({ state: "detached" });
  await page
    .locator(".command-conversation")
    .getByRole("button", { name: "Undo" })
    .click({ trial: true });
}

it.skipIf(!browser).each([
  [1400, 850],
  [1920, 1080],
])(
  "floats heavy-day replies without resizing either column at %i×%i",
  async (width, height) => {
    if (!chrome) throw new Error("Chrome was not started");
    const page = await chrome.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      page.setDefaultTimeout(5000);
      const moves = await heavyDay(page, true, undefined, true, true);
      const radar = page.locator(".radar-chart");
      const rail = page.locator(".attention-stream");
      const line = page.getByRole("textbox", { name: "Workspace command" });
      const card = page.locator(".command-conversation");
      const boxes = () =>
        Promise.all([radar.boundingBox(), rail.boundingBox()]);
      await page.locator('[data-radar-bubble="t0"]').waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const before = await boxes();
      await line.fill("move Russian proofreading to tomorrow");
      await line.press("Enter");
      await card.getByText(/^Moved/).waitFor();
      expect(moves).toHaveLength(1);
      expect(await boxes()).toEqual(before);
      const box = (await card.boundingBox())!;
      const bar = (await page.locator(".command-controls").boundingBox())!;
      const shortcutStrip = page.getByRole("group", { name: "Quick prompts" });
      expect(
        (await shortcutStrip.boundingBox())!.y - (box.y + box.height),
      ).toBeCloseTo(8);
      expect(box.width).toBe(Math.min(640, bar.width));
      expect(box.height).toBeLessThanOrEqual(110);
      await undoViewChange(page);
      expect(await boxes()).toEqual(before);
      await card.hover();
      await page.clock.fastForward(6500);
      expect(await card.isVisible()).toBe(true);
      await card.getByRole("button", { name: "Dismiss" }).focus();
      await page.mouse.move(0, 0);
      await page.clock.fastForward(6500);
      expect(await card.isVisible()).toBe(true);
      await line.focus();
      await page.clock.fastForward(6500);
      await page.locator(".chat-idle").waitFor();
      expect(await boxes()).toEqual(before);
      await line.fill("Plan the launch");
      await line.press("Enter");
      await card.getByText("Which project?").waitFor();
      expect(await boxes()).toEqual(before);
      await card.getByText(/1 earlier/).click();
      await card.getByText(/^Moved/).waitFor();
      expect((await card.boundingBox())!.height).toBeLessThanOrEqual(260);
      expect(await boxes()).toEqual(before);
      const highlighted = radar.locator(".radar-node[data-highlighted]");
      await highlighted.first().waitFor();
      const bounds = await highlighted.evaluateAll((nodes) =>
        nodes.map((node) => node.getBoundingClientRect().toJSON()),
      );
      const open = (await card.boundingBox())!;
      expect(open.y + open.height).toBeLessThanOrEqual(
        (await shortcutStrip.boundingBox())!.y,
      );
      expect(
        await shortcutStrip
          .getByRole("button", { name: "plan tomorrow", exact: true })
          .isVisible(),
      ).toBe(true);
      for (const rect of bounds)
        if (rect.left < open.x + open.width && rect.right > open.x)
          expect(rect.bottom).toBeLessThanOrEqual(open.y);
      await radar.dblclick({ position: { x: 10, y: 10 } });
      expect(await line.inputValue()).toBe("");
      await card.waitFor({ state: "detached" });
      expect(await boxes()).toEqual(before);
      await line.click();
      await card.getByText("Which project?").waitFor();
      expect(await boxes()).toEqual(before);
      await card.getByRole("button", { name: "Cancel" }).click();
      await card.waitFor({ state: "detached" });
      expect(await boxes()).toEqual(before);
    } finally {
      await page.close();
    }
  },
  30000,
);

it.skipIf(!browser).each([
  [761, 750],
  [770, 740],
  [813, 780],
  [1024, 670],
])(
  "keeps the radar toolbar clickable when a reply becomes an idle chip at %i×%i",
  async (width, height) => {
    if (!chrome) throw new Error("Chrome was not started");
    const page = await chrome.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      page.setDefaultTimeout(5000);
      await heavyDay(page, true, undefined, true, true);
      await page
        .getByRole("button", {
          name: "reply to Claude Code (background worker)",
        })
        .waitFor();
      const chart = page.locator(".radar-chart");
      await page.locator('[data-radar-bubble="t0"]').waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const rail = page.locator(".attention-stream");
      const boxes = () =>
        Promise.all([chart.boundingBox(), rail.boundingBox()]);
      const before = await boxes();
      const line = page.getByRole("textbox", { name: "Workspace command" });
      await line.fill("move Russian proofreading to tomorrow");
      await line.press("Enter");
      await page
        .locator(".command-conversation")
        .getByText(/^Moved/)
        .waitFor();
      await undoViewChange(page);
      expect(await boxes()).toEqual(before);
      await page.mouse.move(0, 0);
      await page.clock.fastForward(6500);
      const chip = page.locator(".chat-idle");
      await chip.waitFor();
      expect(await boxes()).toEqual(before);
      const hittable = await page
        .locator(".radar-footer button:visible")
        .evaluateAll((buttons) =>
          buttons.map((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return button.contains(
              document.elementFromPoint(x + width / 2, y + height / 2),
            );
          }),
        );
      expect(hittable.length).toBeGreaterThanOrEqual(5);
      expect(hittable.every(Boolean)).toBe(true);
      const undo = chip.getByRole("button", { name: "Undo" });
      await undo.focus();
      expect(
        await undo.evaluate((button) => document.activeElement === button),
      ).toBe(true);
      await undo.press("Escape");
      await chip.waitFor({ state: "detached" });
      expect(await boxes()).toEqual(before);
      await line.fill("Plan the launch");
      await line.press("Enter");
      const reply = page.locator(".command-conversation");
      await reply.getByText("Which project?").waitFor();
      expect(await boxes()).toEqual(before);
      await reply.getByRole("button", { name: "Cancel" }).click();
      await reply.waitFor({ state: "detached" });
      expect(await boxes()).toEqual(before);
    } finally {
      await page.close();
    }
  },
  30000,
);
