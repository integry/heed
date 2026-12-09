import { expect, it } from "vitest";
import {
  defaultProjectCode,
  itemShape,
  nextProjectColor,
  normalizeProjectColor,
  PROJECT_COLORS,
  ProjectCodeSchema,
  projectColor,
  projectIdentity,
  readTags,
  projectColorRepairs,
  resolveProjectColors,
  similarProjectColors,
  PROJECT_COLOR_HEX,
  colorDifference,
  type ProjectColor,
} from "./project-identity.js";

it("derives a two-letter badge from the project name", () => {
  expect(defaultProjectCode("Goforex")).toBe("GO");
  expect(defaultProjectCode("Trading game")).toBe("TG");
  expect(defaultProjectCode("GoForex")).toBe("GF");
  expect(defaultProjectCode("mcp-test")).toBe("MT");
  expect(ProjectCodeSchema.parse(" gfx ")).toBe("GFX");
  expect(ProjectCodeSchema.safeParse("toolong").success).toBe(false);
});

it("gives new projects the least-used colour and Inbox no identity", () => {
  expect(nextProjectColor([])).toBe("blue");
  expect(nextProjectColor(["blue", "violet", null, "#123456"])).toBe("rose");
  // A stored name from the earlier palette counts as its new colour.
  expect(nextProjectColor(["sky", "violet"])).toBe("rose");
  expect(projectColor({ id: "p1", name: "A", color: "green" })).toBe("green");
  expect(projectColor({ id: "p1", name: "A", color: "#00ff00" })).toEqual(
    projectColor({ id: "p1", name: "B", color: null }),
  );
  expect(projectIdentity({ id: "inbox", name: "Inbox", color: null })).toBe(
    null,
  );
  expect(
    projectIdentity({ id: "p2", name: "Propr", color: "rose", code: "PX" }),
  ).toEqual({ color: "rose", code: "PX" });
});

it("maps the earlier palette's colour names to the nearest current one", () => {
  expect(PROJECT_COLORS).toEqual([
    "blue",
    "violet",
    "rose",
    "green",
    "clay",
    "cyan",
    "slate",
  ]);
  expect(normalizeProjectColor("sky")).toBe("blue");
  expect(normalizeProjectColor("indigo")).toBe("blue");
  expect(normalizeProjectColor("lime")).toBe("green");
  expect(normalizeProjectColor("violet")).toBe("violet");
  expect(normalizeProjectColor("rose")).toBe("rose");
  expect(normalizeProjectColor("clay")).toBe("clay");
  expect(normalizeProjectColor("toString")).toBe(null);
  expect(normalizeProjectColor(null)).toBe(null);
  expect(projectColor({ id: "p1", name: "A", color: "sky" })).toBe("blue");
  expect(projectColor({ id: "p1", name: "A", color: "lime" })).toBe("green");
  expect(
    projectIdentity({ id: "p2", name: "Propr", color: "indigo", code: "PX" }),
  ).toEqual({ color: "blue", code: "PX" });
});

it("picks a shape from the first shaped tag", () => {
  expect(
    itemShape(["Call", "review"], { review: "diamond", call: "square" }),
  ).toBe("square");
  expect(itemShape(["misc"], { call: "square" })).toBe("circle");
  expect(itemShape(["call"], undefined)).toBe("circle");
  expect(readTags('["call", 3]')).toEqual(["call"]);
  expect(readTags("not json")).toEqual([]);
});

// Light-theme values from packages/web/src/tokens.css.
const LIGHT_HEX: Record<string, string> = {
  blue: "#2a6fd6",
  violet: "#7b4fe0",
  rose: "#c33d7b",
  green: "#367f22",
  clay: "#a4552f",
  cyan: "#0b7d98",
  slate: "#5b6478",
};

function lab(hex: string) {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const f = (t: number) =>
    t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116;
  const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047);
  const y = f(r * 0.2126 + g * 0.7152 + b * 0.0722);
  const z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

it("keeps every palette colour more than ΔE 15 from the others", () => {
  // So a near-duplicate colour is the same palette colour.
  for (const a of PROJECT_COLORS)
    for (const b of PROJECT_COLORS) {
      if (a === b) continue;
      const [l1, a1, b1] = lab(LIGHT_HEX[a]);
      const [l2, a2, b2] = lab(LIGHT_HEX[b]);
      expect(Math.hypot(l1 - l2, a1 - a2, b1 - b2)).toBeGreaterThan(15);
    }
});

it("assigns the least-used colour, using all seven before repeating", () => {
  const used: string[] = [];
  for (let n = 0; n < 7; n++) used.push(nextProjectColor(used));
  expect(new Set(used).size).toBe(7);
  // Unlike every colour in use first: blue, then rose rather than violet,
  // which looks like blue.
  expect(used.slice(0, 4)).toEqual(["blue", "rose", "green", "clay"]);
  for (const a of used.slice(0, 4))
    for (const b of used.slice(0, 4))
      if (a !== b)
        expect(similarProjectColors(a as ProjectColor, b as ProjectColor)).toBe(
          false,
        );
  // Repeats start with the colours that look like no other.
  expect(nextProjectColor(used)).toBe("rose");
  expect(nextProjectColor([...used, "rose"])).toBe("green");
});

it("resolves duplicate, Auto and legacy colours to distinct ones", () => {
  const projects = [
    { id: "inbox", name: "Inbox", color: null, sort: 0 },
    { id: "a", name: "Alpha", color: "sky", sort: 1 },
    { id: "b", name: "Beta", color: "indigo", sort: 2 },
    { id: "c", name: "Gamma", color: "violet", sort: 3 },
    { id: "d", name: "Delta", color: null, sort: 4 },
    { id: "e", name: "Eps", color: "lime", sort: 5 },
    { id: "f", name: "Zeta", color: "rose", sort: 6 },
    { id: "g", name: "Eta", color: "rose", sort: 7 },
  ];
  const colors = resolveProjectColors(projects);
  expect(colors.has("inbox")).toBe(false);
  // The first project to name a colour keeps it, legacy names included.
  expect(colors.get("a")).toBe("blue");
  // Violet looks like blue, but once the distinct colours are taken a
  // project's own pick wins among the ones left.
  expect(colors.get("c")).toBe("violet");
  expect(colors.get("e")).toBe("green");
  // Later duplicates, then Auto, take the least-used colours, in sort order,
  // the most distinct first.
  expect(colors.get("b")).toBe("clay");
  expect(colors.get("d")).toBe("cyan");
  // Eta, last, would take slate beside Alpha's blue across the wrap: it
  // trades with Zeta, whose rose was the same pick.
  expect(colors.get("g")).toBe("rose");
  expect(colors.get("f")).toBe("slate");
  expect(new Set(colors.values()).size).toBe(7);
  expect(
    alikeNeighbours(projects.slice(1).map(({ id }) => colors.get(id)!)),
  ).toBe(0);
  // The result does not depend on the input order.
  expect(resolveProjectColors([...projects].reverse())).toEqual(colors);
  expect(projectColor(projects[2], colors)).toBe("clay");
  expect(projectIdentity(projects[0], colors)).toBe(null);
  expect(projectIdentity({ ...projects[4], code: "DL" }, colors)).toEqual({
    color: "cyan",
    code: "DL",
  });
});

it("gives old violet and indigo projects two different colours", () => {
  // Trading Game and dig.vin: both read as violet before the fix.
  for (const [first, second] of [
    ["violet", "indigo"],
    ["indigo", "violet"],
    ["violet", "violet"],
  ]) {
    const projects = [
      { id: "tg", name: "Trading Game", color: "blue", sort: 0 },
      { id: "x", name: "Other", color: first, sort: 1 },
      { id: "dv", name: "dig.vin", color: second, sort: 2 },
    ];
    const colors = resolveProjectColors(projects);
    expect(new Set(colors.values()).size).toBe(3);
    expect(colors.get("tg")).toBe("blue");
  }
  expect(
    resolveProjectColors([
      { id: "tg", name: "Trading Game", color: "violet", sort: 0 },
      { id: "dv", name: "dig.vin", color: "indigo", sort: 1 },
    ]),
  ).toEqual(
    new Map([
      ["tg", "violet"],
      // Blue looks like violet: the first distinct colour instead.
      ["dv", "rose"],
    ]),
  );
});

it("writes back only moved palette names, once, and leaves hex alone", () => {
  const projects = [
    { id: "a", name: "A", color: "violet", sort: 0 },
    { id: "b", name: "B", color: "violet", sort: 1 },
    { id: "c", name: "C", color: "indigo", sort: 2 },
    { id: "d", name: "D", color: "#123456", sort: 3 },
    { id: "e", name: "E", color: null, sort: 4 },
    { id: "f", name: "F", color: "sky", sort: 5 },
  ];
  const repairs = projectColorRepairs(projects);
  // a keeps violet; b is a duplicate, and c's indigo and f's sky map to
  // blue, which looks like violet.
  expect(repairs).toEqual([
    { id: "b", color: "cyan" },
    { id: "c", color: "green" },
    { id: "f", color: "clay" },
  ]);
  const repaired = projects.map((project) => ({
    ...project,
    color: repairs.find(({ id }) => id === project.id)?.color ?? project.color,
  }));
  expect(resolveProjectColors(repaired)).toEqual(
    resolveProjectColors(projects),
  );
  expect(projectColorRepairs(repaired)).toEqual([]);
});

it("repeats in a stable order once every colour is used", () => {
  const projects = Array.from({ length: 9 }, (_, n) => ({
    id: `p${n}`,
    name: `P${n}`,
    color: "violet",
    sort: n,
  }));
  const colors = resolveProjectColors(projects);
  // Every colour once, no neighbours alike, then the repeats, most distinct
  // first.
  const shown = projects.map(({ id }) => colors.get(id)!);
  expect(shown).toEqual([
    "violet",
    "cyan",
    "green",
    "blue",
    "rose",
    "clay",
    "slate",
    "rose",
    "green",
  ]);
  expect(alikeNeighbours(shown)).toBe(0);
});

it("spreads Auto projects over the palette before repeating", () => {
  const projects = Array.from({ length: 9 }, (_, n) => ({
    id: `p${n}`,
    name: `P${n}`,
    color: n === 0 ? "blue" : null,
    sort: n,
  }));
  const colors = [...resolveProjectColors(projects).values()];
  expect(new Set(colors.slice(0, 7)).size).toBe(7);
  expect(alikeNeighbours(colors)).toBe(0);
  expect(colors.slice(7)).toEqual(["rose", "green"]);
});

it("reaches a fixed point with Auto and more projects than colours", () => {
  const projects = Array.from({ length: 9 }, (_, n) => ({
    id: `p${n}`,
    name: `P${n}`,
    color: n === 1 ? null : "blue",
    sort: n,
  }));
  const ids = projects.map(({ id }) => id);
  const colors = resolveProjectColors(projects);
  const repairs = projectColorRepairs(projects);
  expect(repairs.map(({ id }) => id)).not.toContain("p1");
  const repaired = projects.map((project) => ({
    ...project,
    color: repairs.find(({ id }) => id === project.id)?.color ?? project.color,
  }));
  const after = resolveProjectColors(repaired);
  expect(ids.map((id) => after.get(id))).toEqual(
    ids.map((id) => colors.get(id)),
  );
  expect(projectColorRepairs(repaired)).toEqual([]);
  // Every named project now stores the colour it shows.
  for (const project of repaired)
    if (project.color) expect(after.get(project.id)).toBe(project.color);
  expect(new Set(ids.slice(0, 8).map((id) => after.get(id))).size).toBe(7);
});

it("repairs to a fixed point for many mixes of names, Auto and hex", () => {
  const values = [null, "#123456", ...PROJECT_COLORS, "indigo", "sky", "lime"];
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
  for (let run = 0; run < 300; run += 1) {
    const projects = Array.from({ length: 3 + (next() % 14) }, (_, n) => ({
      id: `p${n}`,
      name: `P${n}`,
      color: values[next() % values.length],
      sort: n,
    }));
    const repairs = projectColorRepairs(projects);
    const repaired = projects.map((project) => ({
      ...project,
      color:
        repairs.find(({ id }) => id === project.id)?.color ?? project.color,
    }));
    expect(resolveProjectColors(repaired)).toEqual(
      resolveProjectColors(projects),
    );
    expect(projectColorRepairs(repaired)).toEqual([]);
  }
});

it("compares colours as drawn: CIEDE2000 under 20 in either theme is alike", () => {
  // Reference pairs from Sharma, Wu and Dalal's CIEDE2000 test data, in sRGB.
  expect(colorDifference("#000000", "#000000")).toBe(0);
  expect(colorDifference("#ffffff", "#000000")).toBeCloseTo(100, 0);
  // The dark theme's blue and cyan, which read as the same blue.
  expect(
    colorDifference(PROJECT_COLOR_HEX.dark.blue, PROJECT_COLOR_HEX.dark.cyan),
  ).toBeLessThan(20);
  expect(similarProjectColors("blue", "cyan")).toBe(true);
  expect(similarProjectColors("blue", "blue")).toBe(true);
  expect(similarProjectColors("rose", "green")).toBe(false);
  expect(similarProjectColors("cyan", "blue")).toBe(
    similarProjectColors("blue", "cyan"),
  );
});

it("gives two projects that resolve to similar blues two distinct colours", () => {
  // Goforex and mcptest, side by side: blue and cyan read as one blue.
  for (const [first, second] of [
    ["blue", "cyan"],
    ["cyan", "blue"],
    ["blue", "slate"],
    ["sky", "cyan"],
    ["blue", null],
  ]) {
    const projects = [
      { id: "inbox", name: "Inbox", color: null, sort: 0 },
      { id: "gf", name: "Goforex", color: first, sort: 1 },
      { id: "mc", name: "mcptest", color: second, sort: 2 },
      { id: "dv", name: "dig.vin", color: "green", sort: 3 },
    ];
    const colors = resolveProjectColors(projects);
    expect(similarProjectColors(colors.get("gf")!, colors.get("mc")!)).toBe(
      false,
    );
    // The first keeps its pick; the stored colour of the second is repaired
    // once, to what is shown.
    expect(colors.get("gf")).toBe(normalizeProjectColor(first));
    const repairs = projectColorRepairs(projects);
    const repaired = projects.map((project) => ({
      ...project,
      color:
        repairs.find(({ id }) => id === project.id)?.color ?? project.color,
    }));
    expect(resolveProjectColors(repaired)).toEqual(colors);
    expect(projectColorRepairs(repaired)).toEqual([]);
  }
});

it("keeps neighbouring slices apart while unused colours remain", () => {
  // Seven projects that all name a blue: every one gets a colour unlike its
  // neighbours' for as long as the palette allows, and no two share one.
  const names = ["blue", "cyan", "slate", "violet", "sky", "indigo", null];
  const projects = names.map((color, n) => ({
    id: `p${n}`,
    name: `P${n}`,
    color,
    sort: n,
  }));
  for (let count = 2; count <= 7; count++) {
    const some = projects.slice(0, count);
    const resolved = resolveProjectColors(some);
    const colors = some.map(({ id }) => resolved.get(id)!);
    expect(new Set(colors).size).toBe(count);
    expect(alikeNeighbours(colors)).toBe(0);
    // Blue is kept, and only rose, green and clay look unlike it: up to four
    // projects every one looks different.
    if (count <= 4)
      for (const a of colors)
        for (const b of colors)
          if (a !== b) expect(similarProjectColors(a, b)).toBe(false);
  }
});

/** Neighbouring slices, around the circle, whose colours look alike. */
function alikeNeighbours(colors: readonly ProjectColor[]) {
  return colors.length < 3
    ? 0
    : colors.filter((color, index) =>
        similarProjectColors(color, colors[(index + 1) % colors.length]),
      ).length;
}
