import { z } from "zod";

/**
 * Project colours: a categorical set whose hues stay clearly apart. Amber and
 * teal are kept for status, so they are not here.
 */
export const PROJECT_COLORS = [
  "blue",
  "violet",
  "rose",
  "green",
  "clay",
  "cyan",
  "slate",
] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];
export const ProjectColorSchema = z.enum(PROJECT_COLORS);

/** Colour names from the earlier palette, mapped to the nearest current one. */
export const LEGACY_PROJECT_COLORS: Readonly<Record<string, ProjectColor>> = {
  sky: "blue",
  indigo: "blue",
  lime: "green",
};

/** Bubble shapes for types of work, chosen by item tag. Circle is the default. */
export const ITEM_SHAPES = ["circle", "square", "diamond", "hexagon"] as const;
export type ItemShape = (typeof ITEM_SHAPES)[number];
export const ItemShapeSchema = z.enum(ITEM_SHAPES);
export const TagShapesSchema = z.record(z.string(), ItemShapeSchema);
export type TagShapes = z.infer<typeof TagShapesSchema>;
export const MAX_TAG_SHAPES = 20;

/** A project's badge: one to four letters or digits, shown in upper case. */
export const ProjectCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9]{1,4}$/, "Use one to four letters or digits")
  .transform((code) => code.toUpperCase());

// Inbox's fixed ID; spelled out to keep this module free of workspace imports.
const INBOX_ID = "inbox";

type ProjectLike = { id: string; name: string; color: string | null };
type CodedProject = ProjectLike & { code?: string | null };

function hash(value: string) {
  let result = 2166136261;
  for (const char of value)
    result = Math.imul(result ^ char.codePointAt(0)!, 16777619);
  return result >>> 0;
}

/** Two letters from the name: initials of its first two words, else its first two letters. */
export function defaultProjectCode(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  const code =
    words.length >= 2
      ? words[0][0] + words[1][0]
      : (words[0] ?? name).slice(0, 2);
  return code.toUpperCase();
}

export function isProjectColor(value: unknown): value is ProjectColor {
  return PROJECT_COLORS.includes(value as ProjectColor);
}

/** A stored colour name in the current palette, or null when it names none. */
export function normalizeProjectColor(value: unknown): ProjectColor | null {
  if (isProjectColor(value)) return value;
  return typeof value === "string" &&
    Object.hasOwn(LEGACY_PROJECT_COLORS, value)
    ? LEGACY_PROJECT_COLORS[value]
    : null;
}

/**
 * The project's colour. Pass the map from `resolveProjectColors` so that Auto
 * and legacy colours resolve against the other projects; without it, a
 * project without a valid colour gets a stable colour from its ID.
 */
export function projectColor(
  project: ProjectLike,
  resolved?: ReadonlyMap<string, ProjectColor>,
): ProjectColor {
  return (
    resolved?.get(project.id) ??
    normalizeProjectColor(project.color) ??
    PROJECT_COLORS[hash(project.id) % PROJECT_COLORS.length]
  );
}

type ResolvableProject = ProjectLike & { sort?: number };

/**
 * Every project's displayed colour, keyed by ID (Inbox has none). A colour in
 * the current palette is the user's or an agent's pick, or the least-used
 * colour stored when the project was created, and is kept. Auto (null),
 * earlier-palette names and unknown values are resolved in display order
 * (sort, then name): each keeps the colour it maps to while that colour is
 * among the least used, and otherwise takes the least-used colour, so they
 * spread over all seven colours before any repeats. The palette's colours are
 * all at least CIE ΔE 23 apart in the light theme, so a near-duplicate is a
 * colour already in use. Nothing is written back.
 */
export function resolveProjectColors(
  projects: Iterable<ResolvableProject>,
): Map<string, ProjectColor> {
  const counts = new Map<ProjectColor, number>(
    PROJECT_COLORS.map((color) => [color, 0]),
  );
  const resolved = new Map<string, ProjectColor>();
  const automatic: ResolvableProject[] = [];
  for (const project of projects) {
    if (project.id === INBOX_ID) continue;
    if (isProjectColor(project.color)) {
      resolved.set(project.id, project.color);
      counts.set(project.color, counts.get(project.color)! + 1);
    } else automatic.push(project);
  }
  automatic.sort(
    (a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name),
  );
  for (const project of automatic) {
    const fewest = Math.min(...counts.values());
    const mapped = normalizeProjectColor(project.color);
    const color =
      mapped && counts.get(mapped) === fewest
        ? mapped
        : PROJECT_COLORS.find((candidate) => counts.get(candidate) === fewest)!;
    resolved.set(project.id, color);
    counts.set(color, counts.get(color)! + 1);
  }
  return resolved;
}

export function projectCode(project: CodedProject): string {
  return project.code || defaultProjectCode(project.name);
}

/** The least-used colour, in palette order, for a new project. */
export function nextProjectColor(used: readonly (string | null)[]) {
  const counts = new Map<ProjectColor, number>(
    PROJECT_COLORS.map((color) => [color, 0]),
  );
  for (const stored of used) {
    const color = normalizeProjectColor(stored);
    if (color) counts.set(color, counts.get(color)! + 1);
  }
  return PROJECT_COLORS.reduce((best, color) =>
    counts.get(color)! < counts.get(best)! ? color : best,
  );
}

/** The shape for an item's tags: the first tag with a shape, else a circle. */
export function itemShape(
  tags: readonly string[],
  shapes: TagShapes | undefined,
): ItemShape {
  if (!shapes) return "circle";
  for (const tag of tags) {
    const shape = shapes[tag.trim().toLowerCase()];
    if (shape) return shape;
  }
  return "circle";
}

/** Reads an item's stored tags, which are a JSON array in a text column. */
export function readTags(tags: string): string[] {
  try {
    const value: unknown = JSON.parse(tags);
    return Array.isArray(value)
      ? value.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

/** A project's colour and badge, or null for Inbox, which has neither. */
export function projectIdentity(
  project: CodedProject,
  resolved?: ReadonlyMap<string, ProjectColor>,
): { color: ProjectColor; code: string } | null {
  return project.id === INBOX_ID
    ? null
    : { color: projectColor(project, resolved), code: projectCode(project) };
}
