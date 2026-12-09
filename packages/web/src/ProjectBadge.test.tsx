import { readFileSync } from "node:fs";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ProjectBadge } from "./ProjectBadge";
import { RadarProjectBadge, radarProjectBadgeWidth } from "./RadarBubble";
import { projectBadgeWidth, setLogoMark } from "./project-logo";

/** A PNG data URL with only the header's size, as `logoNaturalSize` reads. */
function png(width: number, height: number) {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;
}

const logo = png(48, 48);
const css = (name: string) =>
  readFileSync(`${import.meta.dirname}/${name}`, "utf8");

it("draws a logo badge as a solid pill in the project colour, like a code badge", () => {
  const { container } = render(
    <>
      <ProjectBadge
        project={{ name: "ProPR", code: "PR", color: "rose", logo }}
      />
      <ProjectBadge project={{ name: "Goforex", code: "GO", color: "blue" }} />
    </>,
  );
  const [withLogo, withCode] = container.querySelectorAll<HTMLElement>(
    ".attention-project-badge",
  );
  // The pill itself carries the colour; the logo sits straight on it, with
  // no light panel between.
  expect(withLogo.dataset.project).toBe("rose");
  expect(withLogo.children).toHaveLength(1);
  const image = withLogo.firstElementChild!;
  expect(image.tagName).toBe("IMG");
  expect(image.className).toBe("attention-project-logo");
  // As wide as a code badge.
  expect(parseFloat(withLogo.style.width)).toBe(projectBadgeWidth("GO"));
  expect(withCode.dataset.project).toBe("blue");
});

it("draws a radar logo badge as the same pill, with no panel", () => {
  for (const rim of [false, true]) {
    const { container } = render(
      <svg>
        <RadarProjectBadge
          project={{ code: "PR", color: "rose", logo }}
          scale={1}
          rim={rim}
        />
        <RadarProjectBadge
          project={{ code: "GO", color: "blue" }}
          scale={1}
          rim={rim}
        />
      </svg>,
    );
    const [withLogo, withCode] = container.querySelectorAll(
      ".radar-project-badge",
    );
    const pill = (badge: Element) => badge.querySelectorAll("rect");
    expect(pill(withLogo)).toHaveLength(1);
    expect(withLogo.querySelector("image")?.getAttribute("class")).toBe(
      "radar-project-logo",
    );
    // Same size and shape as the code badge beside it.
    for (const attribute of ["width", "height", "rx"])
      expect(pill(withLogo)[0].getAttribute(attribute)).toBe(
        pill(withCode)[0].getAttribute(attribute),
      );
  }
  expect(radarProjectBadgeWidth({ code: "PR", logo }, 1)).toBeCloseTo(
    radarProjectBadgeWidth({ code: "PR" }, 1),
  );
});

it("draws one-colour marks in the badge's ink in both themes", () => {
  const tokens = css("tokens.css");
  const light = tokens.indexOf("@media (prefers-color-scheme: light)");
  const filter = (block: string) =>
    /--project-logo-filter:\s*([^;]+);/.exec(block)?.[1];
  // Dark ink on the dark theme's light pills, white on the light theme's.
  expect(filter(tokens.slice(0, light))).toBe("brightness(0)");
  expect(filter(tokens.slice(light))).toBe("brightness(0) invert(1)");
  expect(css("attention.css")).toMatch(
    /\.attention-project-logo\[data-mark\] \{[^}]*filter: var\(--project-logo-filter\)/,
  );
  expect(css("radar.css")).toMatch(
    /\.radar-project-badge \.radar-project-logo\[data-mark\] \{[^}]*filter: var\(--project-logo-filter\)/,
  );
  // No light panel is left anywhere.
  expect(css("attention.css")).not.toMatch(/background: #fff/);
  expect(css("radar.css")).not.toMatch(/logo-panel/);
});

it("filters only logos that are one-colour marks, in no badge else", () => {
  // Every rule that flattens a logo to one colour, through the variable or
  // a literal filter, applies to marks only, so a logo on an opaque
  // background is never turned into a solid block.
  for (const sheet of ["attention.css", "radar.css"]) {
    const rules =
      css(sheet).match(
        /[^{}]*\{[^}]*filter:\s*(?:var\(--project-logo-filter\)|brightness)[^}]*\}/g,
      ) ?? [];
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) expect(rule).toMatch(/logo\[data-mark\]/);
  }
});

/** An RGBA buffer: `paint(x, y)` gives each pixel's colour and alpha. */
function pixelsOf(
  width: number,
  height: number,
  paint: (x: number, y: number) => [number, number, number, number],
) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      pixels.set(paint(x, y), (y * width + x) * 4);
  return pixels;
}

/** Makes jsdom "decode" every image to `pixels`, as a browser canvas would. */
function decodeImagesAs(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
) {
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
    width,
  );
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(
    height,
  );
  Object.defineProperty(HTMLImageElement.prototype, "decode", {
    configurable: true,
    value: () => Promise.resolve(),
  });
  const getImageData = vi.fn(() => ({ data: pixels, width, height }));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage() {},
    getImageData,
  } as unknown as CanvasRenderingContext2D);
  return getImageData;
}

afterEach(() => {
  vi.restoreAllMocks();
  delete (HTMLImageElement.prototype as { decode?: unknown }).decode;
});

function renderBadges(logo: string) {
  return render(
    <>
      <ProjectBadge
        project={{ name: "Acme", code: "AC", color: "rose", logo }}
      />
      <svg>
        <RadarProjectBadge
          project={{ code: "AC", color: "rose", logo }}
          scale={1}
        />
        <RadarProjectBadge
          project={{ code: "AC", color: "rose", logo }}
          scale={1}
          rim
        />
      </svg>
    </>,
  );
}

const logoImages = (container: HTMLElement) => [
  ...container.querySelectorAll(".attention-project-logo, .radar-project-logo"),
];

it("keeps an opaque logo's own colours in list, bubble and rim badges", async () => {
  // A dark square symbol on a white, fully opaque background: an ink filter
  // would turn the whole rectangle one colour.
  const pixels = pixelsOf(12, 12, (x, y) =>
    x >= 3 && x < 9 && y >= 3 && y < 9
      ? [20, 20, 20, 255]
      : [255, 255, 255, 255],
  );
  const read = decodeImagesAs(pixels, 12, 12);
  const opaque = `${png(12, 12)}#opaque`;
  const { container } = renderBadges(opaque);
  const images = logoImages(container);
  expect(images).toHaveLength(3);
  // Checked, and still drawn in its own colours.
  await waitFor(() => expect(read).toHaveBeenCalled());
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  for (const image of logoImages(container))
    expect(image.hasAttribute("data-mark")).toBe(false);
});

it("draws a transparent one-colour mark in the badge's ink", async () => {
  // A dark symbol with transparent surroundings: drawn as a mark.
  const pixels = pixelsOf(12, 12, (x, y) =>
    x >= 3 && x < 9 && y >= 3 && y < 9 ? [20, 20, 20, 255] : [0, 0, 0, 0],
  );
  decodeImagesAs(pixels, 12, 12);
  const transparent = `${png(12, 12)}#mark`;
  const { container } = renderBadges(transparent);
  await waitFor(() => {
    for (const image of logoImages(container))
      expect(image.getAttribute("data-mark")).toBe("true");
  });
  expect(logoImages(container)).toHaveLength(3);
});

it("draws an unchecked logo in its own colours until it is known to be a mark", () => {
  const unchecked = `${png(12, 12)}#unchecked`;
  const { container } = renderBadges(unchecked);
  for (const image of logoImages(container))
    expect(image.hasAttribute("data-mark")).toBe(false);
  act(() => setLogoMark(unchecked, true));
  for (const image of logoImages(container))
    expect(image.getAttribute("data-mark")).toBe("true");
});

it("keeps a mounted badge's check when many other logos are checked", () => {
  const kept = `${png(12, 12)}#kept`;
  const { container } = renderBadges(kept);
  act(() => setLogoMark(kept, true));
  // Far more logos than the cache holds are checked while it stays mounted.
  act(() => {
    for (let index = 0; index < 450; index++)
      setLogoMark(`${png(12, 12)}#other-${index}`, false);
  });
  for (const image of logoImages(container))
    expect(image.getAttribute("data-mark")).toBe("true");
  // A remount still finds the check, so it is not decoded again.
  const read = decodeImagesAs(new Uint8ClampedArray(12 * 12 * 4), 12, 12);
  const again = renderBadges(kept);
  for (const image of logoImages(again.container))
    expect(image.getAttribute("data-mark")).toBe("true");
  expect(read).not.toHaveBeenCalled();
});
