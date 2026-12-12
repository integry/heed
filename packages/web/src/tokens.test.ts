import { readFileSync } from "node:fs";

import {
  INBOX_COLOR_HEX,
  PROJECT_COLOR_HEX,
  PROJECT_COLORS,
} from "@heedwork/core";
import { describe, expect, it } from "vitest";

const css = readFileSync(`${import.meta.dirname}/tokens.css`, "utf8");

/** The custom properties declared in one block of tokens.css. */
function tokens(block: string) {
  const values = new Map<string, string>();
  for (const [, name, value] of block.matchAll(/(--[\w-]+):\s*([^;]+);/g))
    values.set(name!, value!.trim());
  return values;
}

const lightStart = css.indexOf("@media (prefers-color-scheme: light)");
const dark = tokens(css.slice(0, lightStart));
const light = new Map([...dark, ...tokens(css.slice(lightStart))]);

function hex(theme: Map<string, string>, name: string) {
  const value = theme.get(name);
  if (!value?.match(/^#[0-9a-f]{6}$/i))
    throw new Error(`${name} is not a hex colour: ${value}`);
  return value;
}

function luminance(colour: string) {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const channel = parseInt(colour.slice(start, start + 2), 16) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string) {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

describe("light theme surfaces", () => {
  it("puts crisp white cards on the beige page, over a lighter radar panel", () => {
    expect(hex(light, "--card")).toBe("#ffffff");
    expect(hex(light, "--page")).toBe("#f3efe6");
    expect(hex(light, "--surface")).toBe("#f8f5ee");
    const page = luminance(hex(light, "--page"));
    const surface = luminance(hex(light, "--surface"));
    expect(surface).toBeGreaterThan(page);
    expect(luminance(hex(light, "--card"))).toBeGreaterThan(surface);
  });

  it("draws the radar bands and lines darker than the panel", () => {
    const surface = luminance(hex(light, "--surface"));
    for (const name of [
      "--ring-today",
      "--ring-week",
      "--ring-later",
      "--ring-backlog",
      "--line",
      "--ring",
    ])
      expect(luminance(hex(light, name))).toBeLessThan(surface);
    expect(luminance(hex(light, "--ring-week"))).toBeLessThan(
      luminance(hex(light, "--ring-today")),
    );
  });

  it("gives primary buttons a dark fill with white text", () => {
    expect(light.get("--primary")).toBe("var(--text)");
    expect(hex(light, "--primary-ink")).toBe("#ffffff");
    expect(
      contrast(hex(light, "--text"), hex(light, "--primary-ink")),
    ).toBeGreaterThan(12);
  });

  it("keeps Done today legible against dark rail and card surfaces", () => {
    for (const surface of ["--surface", "--card", "--page"]) {
      expect(
        contrast(hex(dark, "--done"), hex(dark, surface)),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps secondary text at WCAG AA on every surface", () => {
    for (const theme of [light, dark])
      for (const text of ["--muted", "--faint"])
        for (const background of [
          "--page",
          "--surface",
          "--card",
          "--ring-today",
          "--ring-week",
          "--ring-later",
          "--ring-backlog",
        ])
          expect(
            contrast(hex(theme, text), hex(theme, background)),
            `${text} on ${background}`,
          ).toBeGreaterThanOrEqual(4.5);
  });
});

describe("dark theme surfaces", () => {
  it("lifts cards a shade above the panel", () => {
    expect(luminance(hex(dark, "--card"))).toBeGreaterThan(
      luminance(hex(dark, "--surface")),
    );
  });

  // Live 0.4.51: Backlog and This week/Later drew within 2 of the panel's
  // rgb(20,29,48), so only Today read as a ring.
  const bands = [
    "--ring-backlog",
    "--ring-later",
    "--ring-week",
    "--ring-today",
  ];

  it("steps the radar bands up from a dark Backlog to Today", () => {
    const fills = bands.map((name) => hex(dark, name));
    expect(new Set(fills).size).toBe(bands.length);
    for (let index = 1; index < bands.length; index++) {
      expect(
        luminance(fills[index]!),
        `${bands[index]} above ${bands[index - 1]}`,
      ).toBeGreaterThan(luminance(fills[index - 1]!));
      expect(
        contrast(fills[index]!, fills[index - 1]!),
        `${bands[index]} against ${bands[index - 1]}`,
      ).toBeGreaterThanOrEqual(1.07);
    }
  });

  it("sets Backlog, the outermost band, apart from the panel", () => {
    const surface = hex(dark, "--surface");
    expect(
      contrast(hex(dark, "--ring-backlog"), surface),
    ).toBeGreaterThanOrEqual(1.07);
    expect(luminance(hex(dark, "--ring-backlog"))).toBeLessThan(
      luminance(surface),
    );
  });

  it("keeps the ring strokes visible on every band", () => {
    for (const band of [...bands, "--surface"])
      expect(
        contrast(hex(dark, "--line"), hex(dark, band)),
        band,
      ).toBeGreaterThanOrEqual(1.7);
  });
});

it("gives each light band its own shade beside its neighbours", () => {
  const order = [
    "--ring-backlog",
    "--ring-later",
    "--ring-week",
    "--ring-today",
  ];
  for (let index = 1; index < order.length; index++)
    expect(hex(light, order[index]!)).not.toBe(hex(light, order[index - 1]!));
});

it("compares project colours as tokens.css draws them", () => {
  // Core resolves colours by how alike they look, from its own copy.
  for (const color of PROJECT_COLORS) {
    expect(hex(dark, `--project-${color}`).toLowerCase()).toBe(
      PROJECT_COLOR_HEX.dark[color],
    );
    expect(hex(light, `--project-${color}`).toLowerCase()).toBe(
      PROJECT_COLOR_HEX.light[color],
    );
  }
  expect(hex(dark, "--project-inbox").toLowerCase()).toBe(INBOX_COLOR_HEX.dark);
  expect(hex(light, "--project-inbox").toLowerCase()).toBe(
    INBOX_COLOR_HEX.light,
  );
});

/** `color-mix(in srgb, a share, b)`, as the radar mixes a bubble's fill. */
function mix(a: string, share: number, b: string) {
  const channel = (colour: string, start: number) =>
    parseInt(colour.slice(start, start + 2), 16);
  return `#${[1, 3, 5]
    .map((start) =>
      Math.round(channel(a, start) * share + channel(b, start) * (1 - share))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

it("keeps a bubble's inside token legible on every project fill in both themes", () => {
  // The token is drawn in --text on the project colour mixed 24% (Today) or
  // 16% (outer rings) into the card: at least WCAG AA for its small type.
  for (const theme of [dark, light])
    for (const color of PROJECT_COLORS)
      for (const share of [0.24, 0.16]) {
        const fill = mix(
          hex(theme, `--project-${color}`),
          share,
          hex(theme, "--card"),
        );
        expect(
          contrast(hex(theme, "--text"), fill),
          `${color} ${share}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
});

describe("segmented control", () => {
  it("raises the active pill visibly above its track in both themes", () => {
    for (const theme of [light, dark]) {
      const pill = hex(theme, "--segment-active");
      const track = hex(theme, "--ring-soft");
      // Lighter than the track, not merely different, and clearly so.
      expect(luminance(pill)).toBeGreaterThan(luminance(track));
      expect(contrast(pill, track)).toBeGreaterThan(1.25);
      // Quiet: never the solid text or primary fill.
      expect(pill).not.toBe(hex(theme, "--text"));
      // The active label stays readable on the pill.
      expect(contrast(hex(theme, "--text"), pill)).toBeGreaterThan(7);
    }
    expect(hex(light, "--segment-active")).toBe(hex(light, "--card"));
  });
});
