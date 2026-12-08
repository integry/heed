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
