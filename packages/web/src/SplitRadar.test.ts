// @vitest-environment node
/// <reference types="node" />
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "playwright-core";
import { build } from "vite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { live044Snapshot, goal } from "./workspace-fixtures";

const executablePath = [
  process.env.CHROME_PATH,
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find((p) => p && existsSync(p));
const outDir = mkdtempSync(join(tmpdir(), "heed-split-"));
let browser: Browser;
beforeAll(async () => {
  if (!executablePath) return;
  await build({
    root: import.meta.dirname,
    configFile: false,
    logLevel: "silent",
    define: { "import.meta.env.HEED_VERSION": JSON.stringify("test") },
    build: { outDir, minify: false, copyPublicDir: false },
  });
  browser = await chromium.launch({ executablePath });
}, 60000);
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    rmSync(outDir, { force: true, recursive: true });
  }
});

it.skipIf(!executablePath).each([0, 2, 3, 4])(
  "splits a busy workspace with %i Areas without crowding the gutter",
  async (count) => {
    const page = await browser.newPage({
      viewport: { width: 1920, height: 1080 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    try {
      page.setDefaultTimeout(5000);
      const projects = live044Snapshot.projects.map((project) => ({
        ...project,
        area:
          !count || project.id === "inbox"
            ? null
            : count >= 3 && project.id === "solv"
              ? "Study"
              : count === 4 && project.id === "mcptest"
                ? "Learning"
                : ["propr", "mcptest", "solv"].includes(project.id)
                  ? "Work"
                  : "Personal",
      }));
      const items = structuredClone(live044Snapshot.items);
      items.push(
        ...Array.from({ length: 12 }, (_, i) => ({
          ...goal,
          id: `heavy-${i}`,
          title: [
            "Translate landing page to Latvian",
            "Choose a payment provider for Goforex",
            "Review runner changes",
            "Russian SVG proofreading",
          ][i % 4],
          project_id: ["goforex", "trading", "propr", "heed"][i % 4],
          handoff: (i < 4 ? 1 : 0) as 0 | 1,
          progress: { done: 0, total: 0 },
        })),
      );
      const moves: { item_id: string; project: string }[] = [];
      await page.clock.setFixedTime(new Date("2024-04-03T12:00:00Z"));
      await page.route("**/*", (route) => {
        const { host, pathname } = new URL(route.request().url());
        if (host !== "localhost") return route.abort();
        if (pathname.startsWith("/api/"))
          return route.fulfill({
            json:
              pathname === "/api/me"
                ? {
                    workspaceId: "default",
                    user: {
                      id: "user-1",
                      email: "test@example.test",
                      name: null,
                    },
                    capabilities: { command: false, transcription: false },
                  }
                : [],
          });
        if (pathname !== "/" && !pathname.startsWith("/assets/"))
          return route.abort();
        return route.fulfill({
          path: join(outDir, pathname === "/" ? "index.html" : pathname),
        });
      });
      let seq = 1;
      await page.routeWebSocket("**/ws**", (ws) => {
        ws.onMessage((raw) => {
          const msg = JSON.parse(String(raw));
          if (msg.type !== "UPDATE_ITEM") return;
          moves.push(msg.input);
          const item = items.find((i) => i.id === msg.input.item_id)!;
          if (msg.input.layout_pos)
            item.layout_pos = JSON.stringify(msg.input.layout_pos);
          if (msg.input.project) item.project_id = msg.input.project;
          ws.send(JSON.stringify({ type: "ITEM_UPSERT", seq: ++seq, item }));
          ws.send(
            JSON.stringify({
              type: "ACK",
              seq: ++seq,
              requestId: msg.requestId,
            }),
          );
        });
        ws.send(JSON.stringify({ ...live044Snapshot, projects, items }));
      });
      await page.goto("http://localhost/");
      const bubble = page.locator('[data-radar-bubble="russian"]');
      await bubble.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const toggle = page.getByRole("button", { name: "Split", exact: true });
      const rail = page.locator(".attention-stream");
      const before = await rail.boundingBox();
      expect(await toggle.getAttribute("aria-pressed")).toBe("false");
      await toggle.click();
      const panels = page.locator(".split-panel");
      await panels.nth(1).waitFor();
      expect(await rail.boundingBox()).toEqual(before);
      for (const [width, height] of [
        [1920, 1080],
        [2560, 1440],
      ]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );

        await expect
          .poll(() => panels.count())
          .toBe(width < 2560 ? 2 : count || 2);
        const diameters = await page
          .locator(".split-panel .radar-sphere-shade")
          .evaluateAll((nodes) =>
            nodes.map((n) => n.getBoundingClientRect().width),
          );
        await page.screenshot({ path: `/tmp/heed302-${width}-${count}.png` });
        expect(Math.min(...diameters)).toBeGreaterThanOrEqual(
          width === 1920 ? 600 : 520,
        );
        expect(
          await page.locator(".split-panel .radar-footer:visible").count(),
        ).toBe(0);
        expect(await page.locator(".split-controls").count()).toBe(1);

        expect(
          await page.locator(".radar-project-label").count(),
        ).toBeGreaterThanOrEqual(7);
        expect(
          await panels.evaluateAll((nodes) =>
            nodes.every((node) => {
              const bounds = node.getBoundingClientRect();
              return [...node.querySelectorAll(".radar-project-label")].every(
                (e) => {
                  const r = e.getBoundingClientRect();
                  return r.left >= bounds.left && r.right <= bounds.right;
                },
              );
            }),
          ),
        ).toBe(true);
      }
      // One toolbar owns every visible radar, without stealing keys from menus.
      await page.setViewportSize({ width: 1920, height: 1080 });
      await expect.poll(() => panels.count()).toBe(2);
      const shared = page.locator(".split-controls");
      const states = () =>
        panels.locator(".radar-chart").evaluateAll((nodes) =>
          nodes.map((node) => ({
            magnified: node.getAttribute("data-magnified") === "true",
            today: node.getAttribute("data-today-zoomed") === "true",
          })),
        );
      await shared.getByRole("button", { name: "Reset all radars" }).click();
      await page.keyboard.press("+");
      await expect
        .poll(async () => (await states()).every((state) => state.magnified))
        .toBe(true);
      await page.getByRole("button", { name: "Heed workspace menu" }).click();
      await page.keyboard.press("End");
      await page.keyboard.press("Home");
      await page.waitForTimeout(300);
      expect((await states()).every((state) => state.magnified)).toBe(true);
      await page.keyboard.press("Escape");
      await page.keyboard.press("Home");
      await expect
        .poll(async () => (await states()).every((state) => !state.magnified))
        .toBe(true);
      const command = page.getByRole("textbox", { name: "Workspace command" });
      await command.focus();
      await page.keyboard.press("+");
      expect((await states()).every((state) => !state.magnified)).toBe(true);
      await command.fill("");
      await command.blur();
      const todayControl = shared.getByRole("button", {
        name: "Today",
        exact: true,
      });
      await todayControl.click();
      await expect
        .poll(async () => (await states()).every((state) => state.today))
        .toBe(true);
      expect(await todayControl.getAttribute("aria-pressed")).toBe("true");
      const chart = await panels.first().locator(".radar-chart").boundingBox();
      await page.mouse.move(
        chart!.x + chart!.width / 2,
        chart!.y + chart!.height / 2,
      );
      await page.mouse.wheel(0, 150);
      await expect
        .poll(() => todayControl.getAttribute("aria-pressed"))
        .toBe("mixed");
      await todayControl.click();
      await expect
        .poll(async () => (await states()).every((state) => state.today))
        .toBe(true);
      expect(await todayControl.getAttribute("aria-pressed")).toBe("true");
      await todayControl.click();
      await expect
        .poll(async () => (await states()).every((state) => !state.magnified))
        .toBe(true);
      expect(await todayControl.getAttribute("aria-pressed")).toBe("false");
      const laterControl = shared.getByRole("button", {
        name: "Later",
        exact: true,
      });
      await laterControl.click();
      await expect
        .poll(() => laterControl.getAttribute("aria-pressed"))
        .toBe("true");
      await page.screenshot({
        path: `/tmp/heed302-shared-active-${count}.png`,
      });
      await shared.getByRole("button", { name: "Reset all radars" }).click();
      await page.setViewportSize({ width: 2560, height: 1440 });
      await panels.first().locator("header button").click();
      expect(await panels.count()).toBe(1);
      await page.keyboard.press("Escape");
      await panels.nth(1).waitFor();
      if (count === 2) {
        const point = await bubble.evaluate((e) => {
          const m = (e as SVGGraphicsElement).getScreenCTM()!;
          return { x: m.e, y: m.f };
        });
        const destination = await page
          .locator('[data-radar-bubble="twitter"]')
          .evaluate((e) => {
            const m = (e as SVGGraphicsElement).getScreenCTM()!;
            return { x: m.e, y: m.f };
          });
        await page.mouse.move(point.x, point.y);
        await page.mouse.down();
        await page.mouse.move(destination.x, destination.y, { steps: 10 });
        await page.locator(".split-drop").waitFor();
        expect(await page.locator(".split-drop").textContent()).toBe(
          "ProPR · Today",
        );
        await page.mouse.up();
        await expect.poll(() => moves.length).toBe(1);
        expect(moves[0]).toMatchObject({
          item_id: "russian",
          project: "propr",
        });
        await page.getByRole("button", { name: /Undo/ }).first().click();
        await expect.poll(() => moves.length).toBe(2);
        expect(moves[1]).toMatchObject({
          item_id: "russian",
          project: "goforex",
        });
      }
      if (count === 2) {
        await page.locator('[data-project-label="goforex"]').click();
        await page.getByRole("button", { name: /^Area · Personal/ }).click();
        await page.getByRole("button", { name: "New area…" }).click();
        expect(
          await page
            .getByRole("textbox", { name: "Workspace command" })
            .inputValue(),
        ).toBe("put Goforex in ");
      }
      await page.setViewportSize({ width: 1799, height: 900 });
      await toggle.waitFor({ state: "detached" });
      expect(await panels.count()).toBe(0);
      await page.setViewportSize({ width: 1800, height: 900 });
      await panels.nth(1).waitFor();
      expect(
        await page.evaluate(() => localStorage.getItem("heed.split")),
      ).toBe("true");
      await page.setViewportSize({ width: 390, height: 844 });
      await toggle.waitFor({ state: "detached" });
      expect(await panels.count()).toBe(0);
      if (count === 2) {
        await page.getByRole("button", { name: "Open menu" }).click();
        await page
          .getByRole("navigation", { name: "Area" })
          .getByRole("button", { name: "Work", exact: true })
          .click();
        await page.getByRole("button", { name: "Radar", exact: true }).click();
        await page.locator('[data-project-label="propr"]').click();
        await page.getByRole("button", { name: /^Area · Work/ }).click();
        expect(
          await page.locator(".area-picker").first().textContent(),
        ).toContain("Personal");
      }
    } finally {
      await page.close();
    }
  },
  90000,
);
