import { bandsFor, needsMe, type Project } from "@heedwork/core";
import type { LensProps } from "./lenses";

export interface SplitGroup {
  key: string;
  name: string;
  projectIds: ReadonlySet<string>;
  needs: number;
  today: number;
  scale: number;
}
export function splitGroups({
  projects,
  filtered,
  items,
  now,
  timezone,
  maxGroups = 4,
}: Pick<LensProps, "projects" | "filtered" | "items" | "now" | "timezone"> & {
  maxGroups?: number;
}): SplitGroup[] {
  const open = [...filtered.values()].filter(
    (i) => i.status !== "cancelled" && i.status !== "done",
  );
  const bands = bandsFor(open, items, now, timezone);
  const active = projects
    .filter((p) => !p.hidden)
    .map((project) => {
      const rows = open.filter((row) => row.project_id === project.id);
      return {
        project,
        count: rows.length,
        needs: rows.filter((i) => needsMe(i, now)).length,
        today: rows.filter(
          (i) => needsMe(i, now) || bands.get(i.id) === "today",
        ).length,
      };
    })
    .filter((x) => x.count > 0);
  type Group = typeof active;
  const load = (group: Group) => group.reduce((n, p) => n + p.count, 0);
  const groups = new Map<string, Group>();
  const named = projects.some((p) => p.area);
  if (named) {
    for (const p of active) {
      const key = p.project.area ?? "";
      const group = groups.get(key) ?? [];
      group.push(p);
      groups.set(key, group);
    }
    if (groups.size > maxGroups) {
      const ordered = [...groups]
        .filter(([key]) => key)
        .sort((a, b) => load(b[1]) - load(a[1]));
      const other = groups.get("") ?? [];
      groups.clear();
      for (const [key, group] of ordered.slice(0, maxGroups - 1))
        groups.set(key, group);
      groups.set(
        "",
        other.concat(...ordered.slice(maxGroups - 1).map(([, g]) => g)),
      );
    }
  } else {
    const left: Group = [],
      right: Group = [];
    for (const p of active.sort(
      (a, b) => Number(b.needs > 0) - Number(a.needs > 0) || b.count - a.count,
    )) {
      if (p.needs) left.push(p);
      else (load(left) < load(right) ? left : right).push(p);
    }
    // When every project needs attention, or none do, still make two useful halves.
    if (!right.length && left.length > 1) {
      const sorted = left.splice(0);
      for (const p of sorted)
        (load(left) <= load(right) ? left : right).push(p);
    }
    if (left.length) groups.set("left", left);
    if (right.length) groups.set("right", right);
  }
  const average = load(active) / groups.size;
  return [...groups].map(([key, group]) => ({
    key: (named ? "area:" : "auto:") + key,
    name: named
      ? key ||
        "Other" +
          ([...new Set(group.map((x) => x.project.area).filter(Boolean))].length
            ? " · " +
              [
                ...new Set(group.map((x) => x.project.area).filter(Boolean)),
              ].join(", ")
            : "")
      : projects
          .filter((p) => group.some((x) => x.project.id === p.id))
          .map((p) => p.name)
          .join(", "),
    projectIds: new Set(group.map((x) => x.project.id)),
    needs: group.reduce((n, p) => n + p.needs, 0),
    today: group.reduce((n, p) => n + p.today, 0),
    scale: Math.min(1.25, Math.max(0.75, Math.sqrt(load(group) / average))),
  }));
}
export function phoneProjects(
  projects: ReadonlyMap<string, Project>,
  area: string | null,
) {
  return area
    ? new Map([...projects].filter(([, p]) => p.area === area))
    : projects;
}
