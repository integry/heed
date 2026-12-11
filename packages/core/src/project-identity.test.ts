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
  PROJECT_COLOR_HEX,
  SIMILAR_COLOR_DIFFERENCE,
  colorDifference,
  INBOX_COLOR_HEX,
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
    "red",
    "olive",
    "plum",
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

it("keeps every pair of palette colours at least ΔE 20 apart in both themes", () => {
  expect(PROJECT_COLORS).toHaveLength(10);
  for (const theme of ["dark", "light"] as const)
    for (const a of PROJECT_COLORS)
      for (const b of PROJECT_COLORS)
        if (a !== b)
          expect(
            colorDifference(
              PROJECT_COLOR_HEX[theme][a],
              PROJECT_COLOR_HEX[theme][b],
            ),
            `${theme} ${a} / ${b}`,
          ).toBeGreaterThanOrEqual(SIMILAR_COLOR_DIFFERENCE);
});

it("keeps Inbox's neutral badge ΔE 20 from every palette colour", () => {
  // Live 0.4.47: Inbox's dark slate badge and solv.chat's grey (slate) read
  // as one colour.
  for (const theme of ["dark", "light"] as const)
    for (const color of PROJECT_COLORS)
      expect(
        colorDifference(
          PROJECT_COLOR_HEX[theme][color],
          INBOX_COLOR_HEX[theme],
        ),
        `${theme} ${color} / inbox`,
      ).toBeGreaterThanOrEqual(SIMILAR_COLOR_DIFFERENCE);
});

it("keeps every pair of colours in use ΔE 20 apart across the workspace", () => {
  // The live 0.4.47 workspace in one map: Inbox, shown, hidden and empty
  // projects, Polar red, Goforex rose and solv.chat slate among them.
  const projects = [
    { id: "inbox", name: "Inbox", color: null, sort: 0 },
    { id: "digvin", name: "dig.vin", color: "blue", sort: 1 },
    { id: "trading", name: "Trading Game", color: "green", sort: 2 },
    { id: "goforex", name: "Goforex", color: "rose", sort: 3 },
    { id: "mcptest", name: "mcptest", color: null, sort: 4 },
    { id: "heed", name: "Heed", color: "violet", sort: 5 },
    { id: "propr", name: "ProPR", color: "clay", sort: 6 },
    { id: "solv", name: "solv.chat", color: "slate", sort: 7 },
    { id: "polar", name: "Polar", color: "red", sort: 8, hidden: 1 },
    { id: "old", name: "Old", color: null, sort: 9, hidden: 1 },
  ];
  const resolved = resolveProjectColors(projects);
  const hexes = (theme: "dark" | "light") => [
    INBOX_COLOR_HEX[theme],
    ...[...resolved.values()].map((color) => PROJECT_COLOR_HEX[theme][color]),
  ];
  for (const theme of ["dark", "light"] as const) {
    const list = hexes(theme);
    for (const [index, a] of list.entries())
      for (const b of list.slice(index + 1))
        expect(
          colorDifference(a, b),
          `${theme} ${a} / ${b}`,
        ).toBeGreaterThanOrEqual(SIMILAR_COLOR_DIFFERENCE);
  }
  // Existing projects keep their picks.
  expect(resolved.get("goforex")).toBe("rose");
  expect(resolved.get("polar")).toBe("red");
  expect(resolved.get("solv")).toBe("slate");
  expect(resolved.has("inbox")).toBe(false);
});

it("keeps amber and teal free for status", () => {
  // --attention and --live from packages/web/src/tokens.css.
  const status = {
    dark: ["#ffb347", "#5fd6c4"],
    light: ["#a65000", "#0f7f72"],
  };
  for (const theme of ["dark", "light"] as const)
    for (const color of PROJECT_COLORS)
      for (const reserved of status[theme])
        expect(
          colorDifference(PROJECT_COLOR_HEX[theme][color], reserved),
          `${theme} ${color} / ${reserved}`,
        ).toBeGreaterThanOrEqual(15);
});

it("compares colours with CIEDE2000", () => {
  expect(colorDifference("#000000", "#000000")).toBe(0);
  expect(colorDifference("#ffffff", "#000000")).toBeCloseTo(100, 0);
});

it("assigns the least-used colour, using all ten before repeating", () => {
  const used: string[] = [];
  for (let n = 0; n < 10; n++) used.push(nextProjectColor(used));
  expect(used).toEqual([...PROJECT_COLORS]);
  expect(nextProjectColor(used)).toBe("blue");
  expect(nextProjectColor([...used, "blue"])).toBe("violet");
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
  expect(colors.get("c")).toBe("violet");
  expect(colors.get("e")).toBe("green");
  expect(colors.get("f")).toBe("rose");
  // Later duplicates, then Auto, take the first unused colours in display
  // order.
  expect(colors.get("b")).toBe("clay");
  expect(colors.get("g")).toBe("cyan");
  expect(colors.get("d")).toBe("red");
  expect(new Set(colors.values()).size).toBe(7);
  // The result does not depend on the input order.
  expect(resolveProjectColors([...projects].reverse())).toEqual(colors);
  expect(projectColor(projects[2], colors)).toBe("clay");
  expect(projectIdentity(projects[0], colors)).toBe(null);
  expect(projectIdentity({ ...projects[4], code: "DL" }, colors)).toEqual({
    color: "red",
    code: "DL",
  });
});

/** The live workspace's seven projects with colliding stored colours. */
const REAL_PROJECTS = [
  { id: "inbox", name: "Inbox", color: null, sort: 0, hidden: 0 },
  { id: "go", name: "Goforex", color: "rose", sort: 1, hidden: 0 },
  { id: "mc", name: "mcptest", color: "sky", sort: 2, hidden: 0 },
  { id: "he", name: "Heed", color: "blue", sort: 3, hidden: 0 },
  { id: "pr", name: "ProPR", color: null, sort: 4, hidden: 0 },
  { id: "sc", name: "solv.chat", color: "rose", sort: 5, hidden: 0 },
  { id: "dv", name: "dig.vin", color: "#c33d7b", sort: 6, hidden: 0 },
  { id: "tg", name: "Trading Game", color: "violet", sort: 7, hidden: 0 },
];

it("gives the real workspace's seven projects seven distinct colours", () => {
  const colors = resolveProjectColors(REAL_PROJECTS);
  const shown = REAL_PROJECTS.slice(1).map(({ id }) => colors.get(id)!);
  expect(new Set(shown).size).toBe(7);
  // Goforex keeps rose; solv.chat, which also stored rose, does not.
  expect(colors.get("go")).toBe("rose");
  expect(colors.get("sc")).not.toBe("rose");
  // Green is no longer left unused while two projects share a colour.
  expect(shown).toContain("green");
  for (const theme of ["dark", "light"] as const)
    for (const a of shown)
      for (const b of shown)
        if (a !== b)
          expect(
            colorDifference(
              PROJECT_COLOR_HEX[theme][a],
              PROJECT_COLOR_HEX[theme][b],
            ),
          ).toBeGreaterThanOrEqual(20);
});

it("keeps hidden projects from taking a shown project's colour", () => {
  // Hidden projects with stored colours, sorted before the shown ones, used
  // to keep green and rose and leave two shown projects sharing one.
  const projects = [
    { id: "old1", name: "Archive", color: "green", sort: 0, hidden: 1 },
    { id: "old2", name: "Attic", color: "rose", sort: 0, hidden: 1 },
    { id: "old3", name: "Aside", color: "clay", sort: 0, hidden: 1 },
    { id: "old4", name: "Away", color: "cyan", sort: 0, hidden: 1 },
    ...REAL_PROJECTS,
  ];
  const colors = resolveProjectColors(projects);
  const shown = REAL_PROJECTS.slice(1).map(({ id }) => colors.get(id)!);
  expect(new Set(shown).size).toBe(7);
  expect(colors.get("go")).toBe("rose");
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
  // a keeps violet and c's indigo keeps blue; b and f are duplicates.
  expect(repairs).toEqual([
    { id: "b", color: "rose" },
    { id: "f", color: "green" },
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
  const projects = Array.from({ length: 12 }, (_, n) => ({
    id: `p${n}`,
    name: `P${n}`,
    color: "violet",
    sort: n,
  }));
  const colors = resolveProjectColors(projects);
  expect(projects.map(({ id }) => colors.get(id)!)).toEqual([
    "violet",
    "blue",
    "rose",
    "green",
    "clay",
    "cyan",
    "red",
    "olive",
    "plum",
    "slate",
    // Then the least used again, the pick winning a tie.
    "violet",
    "blue",
  ]);
});

it("spreads Auto projects over the palette before repeating", () => {
  const projects = Array.from({ length: 12 }, (_, n) => ({
    id: `p${n}`,
    name: `P${n}`,
    color: n === 0 ? "blue" : null,
    sort: n,
  }));
  const colors = [...resolveProjectColors(projects).values()];
  expect(new Set(colors.slice(0, 10)).size).toBe(10);
  expect(colors.slice(10)).toEqual(["blue", "violet"]);
});

it("reaches a fixed point with Auto and more projects than colours", () => {
  const projects = Array.from({ length: 12 }, (_, n) => ({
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
  expect(new Set(ids.map((id) => after.get(id))).size).toBe(10);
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
      hidden: next() % 5 === 0 ? 1 : 0,
    }));
    const resolved = resolveProjectColors(projects);
    // Shown projects never share while a colour is unused.
    const shown = projects
      .filter(({ hidden }) => !hidden)
      .map(({ id }) => resolved.get(id));
    if (shown.length <= PROJECT_COLORS.length)
      expect(new Set(shown).size).toBe(shown.length);
    const repairs = projectColorRepairs(projects);
    const repaired = projects.map((project) => ({
      ...project,
      color:
        repairs.find(({ id }) => id === project.id)?.color ?? project.color,
    }));
    expect(resolveProjectColors(repaired)).toEqual(resolved);
    expect(projectColorRepairs(repaired)).toEqual([]);
  }
});
