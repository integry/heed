import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { ProjectBadge } from "./ProjectBadge";
import { RadarProjectBadge, radarProjectBadgeWidth } from "./RadarBubble";
import { projectBadgeWidth } from "./project-logo";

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

it("draws logos in the badge's ink in both themes", () => {
  const tokens = css("tokens.css");
  const light = tokens.indexOf("@media (prefers-color-scheme: light)");
  const filter = (block: string) =>
    /--project-logo-filter:\s*([^;]+);/.exec(block)?.[1];
  // Dark ink on the dark theme's light pills, white on the light theme's.
  expect(filter(tokens.slice(0, light))).toBe("brightness(0)");
  expect(filter(tokens.slice(light))).toBe("brightness(0) invert(1)");
  expect(css("attention.css")).toMatch(
    /\.attention-project-logo \{[^}]*filter: var\(--project-logo-filter\)/,
  );
  expect(css("radar.css")).toMatch(
    /\.radar-project-badge \.radar-project-logo \{[^}]*filter: var\(--project-logo-filter\)/,
  );
  // No light panel is left anywhere.
  expect(css("attention.css")).not.toMatch(/background: #fff/);
  expect(css("radar.css")).not.toMatch(/logo-panel/);
});
