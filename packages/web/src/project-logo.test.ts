import { describe, expect, it } from "vitest";
import {
  LOGO_BADGE,
  PROJECT_BADGE,
  projectBadgeWidth,
  logoBadgeSize,
  logoNaturalSize,
  isMonochromeMark,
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

  it("fits logos 12 px tall and at most 40 px wide inside the pill", () => {
    expect(PROJECT_BADGE).toMatchObject({
      height: 18,
      minWidth: 26,
      maxWidth: 48,
    });
    expect(LOGO_BADGE).toEqual({ height: 12, maxWidth: 40 });
    expect(logoBadgeSize({ width: 48, height: 48 })).toEqual({
      width: 12,
      height: 12,
    });
    expect(logoBadgeSize({ width: 96, height: 48 })).toEqual({
      width: 24,
      height: 12,
    });
    // A wide wordmark stops at 40 px and keeps its aspect (contain).
    expect(logoBadgeSize({ width: 160, height: 32 })).toEqual({
      width: 40,
      height: 8,
    });
    expect(logoBadgeSize(null)).toEqual({ width: 40, height: 12 });
    expect(projectLogoBadgeSize(png(48, 48))).toEqual({
      width: 12,
      height: 12,
    });
  });

  it("gives code and logo badges the same slot width", () => {
    // A narrow logo and a short code both take the minimum width, so rows
    // and rim labels line up.
    expect(projectBadgeWidth("PR", png(48, 48))).toBe(26);
    expect(projectBadgeWidth("PR", png(10, 48))).toBe(26);
    expect(projectBadgeWidth("TG")).toBe(26);
    expect(projectBadgeWidth("PR", png(48, 48))).toBe(projectBadgeWidth("TG"));
    // Wider ones grow, the logo to its panel plus the inset, up to 48 px.
    expect(projectBadgeWidth("PR", png(144, 48))).toBe(44);
    expect(projectBadgeWidth("PR", png(480, 48))).toBe(48);
    expect(projectBadgeWidth("ABCD")).toBeCloseTo(36.4);
    // The rim uses the same width.
    expect(rimBadgeWidth("HE", png(48, 48))).toBe(26);
    expect(rimBadgeWidth("HE", png(144, 48))).toBe(44);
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

describe("isMonochromeMark", () => {
  const size = 16;
  const paint = (
    fill: (x: number, y: number) => [number, number, number, number],
  ) => {
    const pixels = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) pixels.set(fill(x, y), (y * size + x) * 4);
    return pixels;
  };
  const symbol = (x: number, y: number) => x >= 4 && x < 12 && y >= 4 && y < 12;

  it("rejects a symbol on an opaque background", () => {
    // Dark on white, every pixel opaque: an ink filter would flatten it.
    expect(
      isMonochromeMark(
        paint((x, y) =>
          symbol(x, y) ? [16, 32, 64, 255] : [255, 255, 255, 255],
        ),
        size,
        size,
      ),
    ).toBe(false);
    // Light on a dark opaque background, too.
    expect(
      isMonochromeMark(
        paint((x, y) => (symbol(x, y) ? [250, 250, 250, 255] : [0, 0, 0, 255])),
        size,
        size,
      ),
    ).toBe(false);
  });

  it("accepts a one-colour symbol on a transparent background", () => {
    expect(
      isMonochromeMark(
        paint((x, y) => (symbol(x, y) ? [16, 32, 64, 255] : [0, 0, 0, 0])),
        size,
        size,
      ),
    ).toBe(true);
  });

  it("rejects a transparent mark whose solid pixels contrast", () => {
    // A dark disc with a white letter in it, on transparency.
    expect(
      isMonochromeMark(
        paint((x, y) =>
          !symbol(x, y)
            ? [0, 0, 0, 0]
            : x >= 6 && x < 10
              ? [255, 255, 255, 255]
              : [10, 10, 10, 255],
        ),
        size,
        size,
      ),
    ).toBe(false);
  });

  it("rejects a mark with a thin contrasting detail", () => {
    // A tightly cropped dark disc with a one-pixel white cross: the cross is
    // under 2% of the solid pixels, and the disc's corners are transparent.
    const side = 64;
    const centre = side / 2;
    const pixels = new Uint8ClampedArray(side * side * 4);
    let solid = 0;
    let cross = 0;
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) {
        const inside =
          (x + 0.5 - centre) ** 2 + (y + 0.5 - centre) ** 2 <= centre ** 2;
        if (!inside) continue;
        solid++;
        const onCross =
          (x === centre && Math.abs(y - centre) <= 10) ||
          (y === centre && Math.abs(x - centre) <= 10);
        if (onCross) cross++;
        pixels.set(
          onCross ? [255, 255, 255, 255] : [20, 24, 32, 255],
          (y * side + x) * 4,
        );
      }
    expect(cross / solid).toBeLessThan(0.02);
    expect(isMonochromeMark(pixels, side, side)).toBe(false);
    // The same disc without the cross is a one-colour mark, even with a
    // stray light pixel.
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++)
        if (pixels[(y * side + x) * 4] === 255)
          pixels.set([20, 24, 32, 255], (y * side + x) * 4);
    pixels.set([255, 255, 255, 255], (centre * side + centre) * 4);
    expect(isMonochromeMark(pixels, side, side)).toBe(true);
  });

  it("rejects an empty image", () => {
    expect(
      isMonochromeMark(
        paint(() => [0, 0, 0, 0]),
        size,
        size,
      ),
    ).toBe(false);
  });
});
