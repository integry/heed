import { describe, expect, it } from "vitest";
import { moveProjectOrder, sortProjects } from "./project-order.js";
import type { MoveProjectInput } from "./workspace-socket.js";

type Row = { id: string; name: string; sort: number; hidden: 0 | 1 };

function rows(spec: string, sorts?: number[]): Row[] {
  // "a b* inbox c": a star marks a hidden project.
  return spec.split(" ").map((token, index) => {
    const id = token.replace("*", "");
    return {
      id,
      name: id,
      sort: sorts?.[index] ?? index,
      hidden: token.endsWith("*") ? 1 : 0,
    };
  });
}

function order(projects: Row[], move: MoveProjectInput) {
  const changed = new Map(
    moveProjectOrder(projects, move).map((project) => [project.id, project]),
  );
  return sortProjects(projects.map((row) => changed.get(row.id) ?? row))
    .map(({ id, hidden }) => (hidden ? `${id}*` : id))
    .join(" ");
}

describe("moveProjectOrder", () => {
  const four = rows("inbox a b c d");

  it.each<[MoveProjectInput, string]>([
    [{ project_id: "d", before: "a" }, "inbox d a b c"],
    [{ project_id: "a", after: "c" }, "inbox b c a d"],
    [{ project_id: "b", index: 0 }, "inbox b a c d"],
    [{ project_id: "b", index: 3 }, "inbox a c d b"],
    [{ project_id: "b", index: 99 }, "inbox a c d b"],
    [{ project_id: "c", direction: "up" }, "inbox a c b d"],
    [{ project_id: "c", direction: "down" }, "inbox a b d c"],
  ])("places a project by %o", (move, expected) => {
    expect(order(four, move)).toBe(expected);
  });

  it("keeps Inbox in its sector", () => {
    const projects = rows("a b inbox c d");
    expect(order(projects, { project_id: "d", index: 0 })).toBe(
      "d a inbox b c",
    );
    expect(order(projects, { project_id: "a", after: "d" })).toBe(
      "b c inbox d a",
    );
    expect(order(projects, { project_id: "c", direction: "up" })).toBe(
      "a c inbox b d",
    );
  });

  it("counts positions among visible projects and keeps hidden ones with their neighbour", () => {
    const projects = rows("inbox a h* b c");
    // h followed a, so it stays after a.
    expect(order(projects, { project_id: "a", index: 2 })).toBe(
      "inbox b c a h*",
    );
    expect(order(projects, { project_id: "c", after: "a" })).toBe(
      "inbox a h* c b",
    );
    expect(order(projects, { project_id: "c", before: "b" })).toBe(
      "inbox a h* c b",
    );
    expect(order(projects, { project_id: "b", index: 0 })).toBe(
      "inbox b a h* c",
    );
    // A hidden project can be placed too.
    expect(order(projects, { project_id: "h", after: "c" })).toBe(
      "inbox a b c h*",
    );
  });

  it("writes only the projects whose sort changes", () => {
    expect(
      moveProjectOrder(four, { project_id: "b", after: "c" }).map(
        ({ id, sort }) => [id, sort],
      ),
    ).toEqual([
      ["c", 2],
      ["b", 3],
    ]);
  });

  it("renumbers tied legacy values densely around Inbox", () => {
    const tied = rows("atlas inbox quill", [0, 0, 0]);
    expect(
      moveProjectOrder(tied, { project_id: "quill", direction: "up" }).map(
        ({ id, sort }) => [id, sort],
      ),
    ).toEqual([
      ["quill", -1],
      ["atlas", 1],
    ]);
  });

  it("changes nothing when the project is already there", () => {
    expect(moveProjectOrder(four, { project_id: "b", after: "a" })).toEqual([]);
    expect(moveProjectOrder(four, { project_id: "a", index: 0 })).toEqual([]);
    expect(
      moveProjectOrder(four, { project_id: "a", direction: "up" }),
    ).toEqual([]);
    expect(
      moveProjectOrder(four, { project_id: "d", direction: "down" }),
    ).toEqual([]);
  });

  it.each<[MoveProjectInput, string]>([
    [{ project_id: "inbox", index: 1 }, "Inbox cannot be reordered"],
    [{ project_id: "zz", index: 1 }, "Project not found"],
    [{ project_id: "a", after: "zz" }, "Project not found"],
    [
      { project_id: "a", after: "a" },
      "A project cannot be placed next to itself",
    ],
    [{ project_id: "a", before: "inbox" }, "Inbox cannot be a position"],
    [
      { project_id: "a", before: "h" },
      "A project cannot be placed next to a hidden project",
    ],
  ])("rejects %o", (move, message) => {
    expect(() => moveProjectOrder(rows("inbox a h* b"), move)).toThrow(message);
  });
});
