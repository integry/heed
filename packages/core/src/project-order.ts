import { INBOX_PROJECT_ID } from "./workspace.js";
import type { Project } from "./workspace.js";
import type { MoveProjectInput } from "./workspace-socket.js";

type OrderedProject = Pick<Project, "id" | "name" | "sort" | "hidden">;

/** Projects in display order: by sort, then by name for older tied values. */
export function sortProjects<T extends OrderedProject>(
  projects: Iterable<T>,
): T[] {
  return [...projects].sort(
    (a, b) => a.sort - b.sort || a.name.localeCompare(b.name),
  );
}

const placeable = (project: OrderedProject) =>
  project.hidden === 0 && project.id !== INBOX_PROJECT_ID;

/**
 * Applies a project move and returns only the projects whose sort changes,
 * with their new sort, in display order. An empty result means the project is
 * already there.
 *
 * Positions count visible projects other than Inbox. Inbox keeps its sector:
 * as many visible projects precede it afterwards as before. A hidden project
 * travels with the visible project it follows, so it stays next to it. When
 * the current sort values are distinct the moved projects trade those values;
 * older tied values are renumbered densely around Inbox's value.
 */
export function moveProjectOrder<T extends OrderedProject>(
  projects: Iterable<T>,
  move: MoveProjectInput,
): T[] {
  const ordered = sortProjects(projects);
  if (move.project_id === INBOX_PROJECT_ID)
    throw new Error("Inbox cannot be reordered");
  const mover = ordered.find(({ id }) => id === move.project_id);
  if (!mover) throw new Error("Project not found");

  let anchor: { id: string; side: "before" | "after" } | { index: number };
  if ("direction" in move) {
    const at = ordered.indexOf(mover);
    const neighbour =
      move.direction === "up"
        ? ordered.slice(0, at).findLast(placeable)
        : ordered.slice(at + 1).find(placeable);
    if (!neighbour) return [];
    anchor = {
      id: neighbour.id,
      side: move.direction === "up" ? "before" : "after",
    };
  } else if ("index" in move) {
    anchor = { index: move.index };
  } else {
    const id = "before" in move ? move.before : move.after;
    if (id === mover.id)
      throw new Error("A project cannot be placed next to itself");
    if (id === INBOX_PROJECT_ID)
      throw new Error(
        "Inbox cannot be a position. Place the project next to another project.",
      );
    const reference = ordered.find((project) => project.id === id);
    if (!reference) throw new Error("Project not found");
    if (reference.hidden)
      throw new Error("A project cannot be placed next to a hidden project");
    anchor = { id, side: "before" in move ? "before" : "after" };
  }

  // Each group starts with a visible project and carries the hidden projects
  // that follow it. Hidden projects before the first visible one lead.
  const groups: T[][] = [];
  for (const project of ordered) {
    if (project === mover && project.hidden) continue;
    if (project.hidden && groups.length) groups.at(-1)!.push(project);
    else groups.push([project]);
  }
  const head = groups[0]?.[0].hidden ? groups.shift()! : [];
  const inboxAt = groups.findIndex(([lead]) => lead.id === INBOX_PROJECT_ID);
  const inbox = inboxAt >= 0 ? groups.splice(inboxAt, 1)[0] : undefined;
  const moving = mover.hidden
    ? [mover]
    : groups.splice(
        groups.findIndex(([lead]) => lead === mover),
        1,
      )[0];
  const position =
    "index" in anchor
      ? Math.min(Math.max(0, anchor.index), groups.length)
      : groups.findIndex(([lead]) => lead.id === anchor.id) +
        (anchor.side === "after" ? 1 : 0);
  groups.splice(position, 0, moving);
  if (inbox) {
    // inboxAt counts the visible groups before Inbox; skip a lone hidden mover.
    let slot = 0;
    let seen = 0;
    while (slot < groups.length && (seen < inboxAt || groups[slot][0].hidden)) {
      if (!groups[slot][0].hidden) seen += 1;
      slot += 1;
    }
    groups.splice(slot, 0, inbox);
  }
  const next = [...head, ...groups.flat()];
  if (next.every((project, index) => project === ordered[index])) return [];

  const sorts = ordered.map(({ sort }) => sort);
  const distinct = new Set(sorts).size === sorts.length;
  const inboxIndex = next.findIndex(({ id }) => id === INBOX_PROJECT_ID);
  const base = inboxIndex >= 0 ? next[inboxIndex].sort - inboxIndex : 0;
  return next.flatMap((project, index) => {
    const sort = distinct ? sorts[index] : base + index;
    return sort === project.sort ? [] : [{ ...project, sort }];
  });
}
