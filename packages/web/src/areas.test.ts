import { expect, it } from "vitest";
import { splitGroups } from "./areas";
import { now, project, goal } from "./workspace-fixtures";
import { commandUndo } from "./command-undo";
function groups(names: (string | null)[], count = 1) {
  const projects = names.map((area, i) => ({
    ...project,
    id: String(i),
    area,
    name: "P" + i,
  }));
  const items = new Map(
    projects.flatMap((p, index) =>
      Array.from({ length: index === 0 ? count : 1 }, (_, j) => {
        const id = p.id + "-" + j;
        return [
          id,
          {
            ...goal,
            id,
            project_id: p.id,
            handoff: index === 0 ? (1 as const) : (0 as const),
          },
        ] as const;
      }),
    ),
  );
  return splitGroups({
    items,
    filtered: items,
    projects,
    now,
    timezone: "UTC",
  });
}
it("prioritizes needs on the left, limits the relative scale, and preserves Other", () => {
  expect(
    groups([null, null], 14).map((g) => [g.name, g.scale, g.needs]),
  ).toEqual([
    ["P0", 1.25, 14],
    ["P1", 0.75, 0],
  ]);
  expect(groups(["Work", "Work", "Personal", null]).map((g) => g.name)).toEqual(
    ["Work", "Personal", "Other"],
  );
  expect(
    groups(["Work", "B", "C", "D", "E", null], 3).map((g) => [
      g.name,
      g.projectIds.size,
    ]),
  ).toEqual([
    ["Work", 1],
    ["B", 1],
    ["C", 1],
    ["Other · D, E", 3],
  ]);
  expect(groups([null])).toHaveLength(1);
  expect(groups([])).toHaveLength(0);
});
it("reverses all rows including unassigned projects in one undo", () => {
  expect(
    commandUndo(
      {
        type: "SET_AREAS",
        input: {
          rows: [
            { id: "a", before: null, after: "Job" },
            { id: "b", before: "Work", after: "Job" },
          ],
        },
      },
      undefined,
    ),
  ).toEqual({
    type: "SET_AREAS",
    input: {
      rows: [
        { id: "a", before: "Job", after: null },
        { id: "b", before: "Job", after: "Work" },
      ],
    },
  });
});
