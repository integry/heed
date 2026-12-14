import { z } from "zod";
import { INBOX_PROJECT_ID } from "./workspace.js";

export const AreaNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(24)
  .regex(/^[^\p{Cc}]+$/u);
export const AreaChangesSchema = z.strictObject({
  // Renames/removals are a whole-group operation, even when a stale
  // client has not received a newly assigned member yet.
  renameFrom: AreaNameSchema.optional(),
  rows: z
    .array(
      z.strictObject({
        id: z.string().min(1),
        before: AreaNameSchema.nullable(),
        after: AreaNameSchema.nullable(),
      }),
    )
    .min(1)
    .max(200),
});
export type AreaChanges = z.infer<typeof AreaChangesSchema>;
export type AreaProject = { id: string; name: string; area?: string | null };
export const areaKey = (name: string) => name.normalize("NFC").toLowerCase();
export function areaNames(projects: readonly AreaProject[]) {
  return [...new Set(projects.flatMap((p) => (p.area ? [p.area] : [])))];
}
export function assignAreas(
  projects: readonly AreaProject[],
  assignments: readonly { id: string; area: string | null }[],
): AreaChanges {
  const names = new Map(
    areaNames(projects).map((name) => [areaKey(name), name]),
  );
  const rows = assignments.map(({ id, area }) => {
    const project = projects.find((p) => p.id === id);
    if (!project || id === INBOX_PROJECT_ID)
      throw new Error("Choose a project other than Inbox.");
    let after = null;
    if (area !== null) {
      const result = AreaNameSchema.safeParse(area);
      if (!result.success)
        throw new Error("Choose an Area name between 1 and 24 characters.");
      const key = areaKey(result.data);
      after = names.get(key) ?? result.data;
      names.set(key, after);
    }
    return { id, before: project.area ?? null, after };
  });
  return AreaChangesSchema.parse({ rows });
}
export function renameArea(
  projects: readonly AreaProject[],
  area: string,
  name: string | null,
): AreaChanges {
  const group = projects.filter(
    (p) => p.area && areaKey(p.area) === areaKey(area.trim()),
  );
  if (!group.length) throw new Error("Area not found.");
  const after = name?.trim() ?? null;
  if (after !== null && !AreaNameSchema.safeParse(after).success)
    throw new Error("Choose an Area name between 1 and 24 characters.");
  if (
    after &&
    projects.some(
      (p) => p.area && !group.includes(p) && areaKey(p.area) === areaKey(after),
    )
  )
    throw new Error("An Area with that name already exists.");
  return AreaChangesSchema.parse({
    renameFrom: group[0].area!,
    rows: group.map((p) => ({ id: p.id, before: p.area!, after })),
  });
}
export function reverseAreas({ rows }: AreaChanges): AreaChanges {
  return {
    rows: rows.map(({ id, before, after }) => ({
      id,
      before: after,
      after: before,
    })),
  };
}
