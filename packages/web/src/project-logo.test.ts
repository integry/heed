import { describe, expect, it } from "vitest";
import {
  LOGO_BADGE,
  logoBadgeSize,
  logoNaturalSize,
  opaqueBounds,
  projectLogoBadgeSize,
  sizedSvg,
} from "./project-logo";
import { rimBadgeWidth } from "./radar-labels";

describe("sizedSvg", () => {
  it("sizes an SVG that only has a viewBox", () => {
    expect(
      sizedSvg(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 80"/>',
      ),
    ).toBe(
      '<svg width="300" height="80" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 80"/>',
    );
  });

  it("leaves an SVG with its own width alone", () => {
    const svg = '<svg width="40" viewBox="0 0 300 80"></svg>';
    expect(sizedSvg(svg)).toBe(svg);
  });

  it("leaves an SVG without a usable viewBox alone", () => {
    expect(sizedSvg("<svg></svg>")).toBe("<svg></svg>");
    expect(sizedSvg('<svg viewBox="0 0 0 10"></svg>')).toBe(
      '<svg viewBox="0 0 0 10"></svg>',
    );
  });
});

function dataUrl(type: string, bytes: number[]) {
  const padded = [
    ...bytes,
    ...Array<number>(Math.max(0, 48 - bytes.length)).fill(0),
  ];
  return `data:${type};base64,${btoa(String.fromCharCode(...padded))}`;
}
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));
const le32 = (n: number) => [
  n & 255,
  (n >> 8) & 255,
  (n >> 16) & 255,
  n >>> 24,
];
const be32 = (n: number) => le32(n).reverse();

function png(width: number, height: number) {
  return dataUrl("image/png", [
    0x89,
    ...ascii("PNG\r\n"),
    0x1a,
    0x0a,
    ...be32(13),
    ...ascii("IHDR"),
    ...be32(width),
    ...be32(height),
  ]);
}

function webp(chunk: string, payload: number[]) {
  return dataUrl("image/webp", [
    ...ascii("RIFF"),
    ...le32(100),
    ...ascii("WEBP"),
    ...ascii(chunk),
    ...le32(payload.length),
    ...payload,
  ]);
}

describe("logo badges", () => {
  it("reads the size of PNG and WebP logos from their headers", () => {
    expect(logoNaturalSize(png(144, 48))).toEqual({ width: 144, height: 48 });
    // Lossy: frame tag, start code, then 14-bit sizes.
    expect(
      logoNaturalSize(webp("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, 48, 0, 48, 0])),
    ).toEqual({ width: 48, height: 48 });
    // Extended (what canvas writes for images with alpha): 24-bit sizes - 1.
    expect(
      logoNaturalSize(webp("VP8X", [0x10, 0, 0, 0, 95, 0, 0, 47, 0, 0])),
    ).toEqual({ width: 96, height: 48 });
    // Lossless: 14-bit width - 1 and height - 1, packed.
    const bits = (120 - 1) | ((40 - 1) << 14);
    expect(logoNaturalSize(webp("VP8L", [0x2f, ...le32(bits)]))).toEqual({
      width: 120,
      height: 40,
    });
    expect(
      logoNaturalSize(
        "data:image/svg+xml;charset=utf-8," +
          encodeURIComponent('<svg width="60" height="20"></svg>'),
      ),
    ).toEqual({ width: 60, height: 20 });
    expect(logoNaturalSize("data:image/jpeg;base64,/9j/4AAQ")).toBe(null);
    expect(logoNaturalSize("not a logo")).toBe(null);
  });

  it("fits logos 18 px tall and at most 48 px wide", () => {
    expect(LOGO_BADGE).toEqual({ height: 18, maxWidth: 48 });
    expect(logoBadgeSize({ width: 48, height: 48 })).toEqual({
      width: 18,
      height: 18,
    });
    expect(logoBadgeSize({ width: 96, height: 48 })).toEqual({
      width: 36,
      height: 18,
    });
    // A wide wordmark stops at 48 px and keeps its aspect (contain).
    expect(logoBadgeSize({ width: 144, height: 48 })).toEqual({
      width: 48,
      height: 16,
    });
    expect(logoBadgeSize(null)).toEqual({ width: 48, height: 18 });
    expect(projectLogoBadgeSize(png(48, 48))).toEqual({
      width: 18,
      height: 18,
    });
  });

  it("leaves no gap between a rim logo and the name", () => {
    // The name starts one badge spacing after the logo's drawn width.
    expect(rimBadgeWidth("HE", png(48, 48))).toBe(18);
    expect(rimBadgeWidth("HE", png(144, 48))).toBe(48);
    expect(rimBadgeWidth("HE")).toBe(26);
  });
});

it("finds a logo's visible pixels inside its transparent margins", () => {
  // A 6 × 3 image, transparent but for a 2 × 2 block at its right.
  const pixels = new Uint8ClampedArray(6 * 3 * 4);
  for (const [x, y] of [
    [3, 1],
    [4, 1],
    [3, 2],
    [4, 2],
  ])
    pixels[(y * 6 + x) * 4 + 3] = 255;
  expect(opaqueBounds(pixels, 6, 3)).toEqual({
    x: 3,
    y: 1,
    width: 2,
    height: 2,
  });
  // A faint haze is not visible; an empty image has no bounds.
  pixels.fill(0);
  pixels[3] = 5;
  expect(opaqueBounds(pixels, 6, 3)).toBeNull();
});
