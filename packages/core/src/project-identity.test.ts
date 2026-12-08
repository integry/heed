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
  resolveProjectColors,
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
  expect(nextProjectColor(used)).toBe("blue");
  expect(nextProjectColor([...used, "blue"])).toBe("violet");
});

it("resolves Auto and legacy colours to distinct ones and keeps explicit picks", () => {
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
  // Explicit current-palette picks are kept, even when they repeat.
  expect(colors.get("c")).toBe("violet");
  expect(colors.get("f")).toBe("rose");
  expect(colors.get("g")).toBe("rose");
  // sky keeps blue; indigo would duplicate it, so it takes the least used.
  expect(colors.get("a")).toBe("blue");
  expect(colors.get("b")).toBe("green");
  expect(colors.get("d")).toBe("clay");
  // lime's green is taken by then, so it moves too.
  expect(colors.get("e")).toBe("cyan");
  // The result does not depend on the input order.
  expect(resolveProjectColors([...projects].reverse())).toEqual(colors);
  expect(projectColor(projects[2], colors)).toBe("green");
  expect(projectIdentity(projects[0], colors)).toBe(null);
  expect(projectIdentity({ ...projects[4], code: "DL" }, colors)).toEqual({
    color: "clay",
    code: "DL",
  });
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
  expect(colors.slice(7)).toEqual(["blue", "violet"]);
});
