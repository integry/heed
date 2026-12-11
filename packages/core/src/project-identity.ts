import { z } from "zod";

/**
 * Project colours: a curated categorical set of ten hues, every pair at least
 * ΔE 20 apart (CIEDE2000) in both themes, so no two look alike. Amber and
 * teal are kept for status, so they are not here. Auto takes them in this
 * order.
 */
export const PROJECT_COLORS = [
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

/**
 * The palette as drawn, from `packages/web/src/tokens.css`: the dark theme's
 * values, then the light theme's. Kept here so colours are compared as the
 * person sees them, not by name.
 */
export const PROJECT_COLOR_HEX: Readonly<
  Record<"dark" | "light", Readonly<Record<ProjectColor, string>>>
> = {
  dark: {
    blue: "#3c9cff",
    violet: "#b196ff",
    rose: "#ff8dbd",
    green: "#63db6f",
    clay: "#e19c78",
    cyan: "#60cfea",
    red: "#fc4854",
    olive: "#c9c060",
    plum: "#ea18e4",
    slate: "#b4b4bd",
  },
  light: {
    blue: "#276fde",
    violet: "#9c45f0",
    rose: "#c93c7b",
    green: "#248427",
    clay: "#6c4833",
    cyan: "#006678",
    red: "#cc2124",
    olive: "#6f6606",
    plum: "#780c78",
    slate: "#636375",
  },
};

/**
 * Inbox's neutral badge as drawn (`--project-inbox` in
 * `packages/web/src/tokens.css`), dark theme then light. Inbox has no palette
 * colour, but its badge is a colour in use: every palette colour is at least
 * ΔE 20 from it in both themes, so no project's grey reads as Inbox's.
 */
export const INBOX_COLOR_HEX: Readonly<Record<"dark" | "light", string>> = {
  dark: "#5c6270",
  light: "#22252c",
};

/** CIELAB (D65) for an sRGB hex colour such as "#2a6fd6". */
function lab(hex: string): [number, number, number] {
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

/** The CIEDE2000 colour difference between two sRGB hex colours. */
export function colorDifference(first: string, second: string): number {
  const [l1, a1, b1] = lab(first);
  const [l2, a2, b2] = lab(second);
  const rad = Math.PI / 180;
  const chroma = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(chroma ** 7 / (chroma ** 7 + 25 ** 7)));
  const a1p = a1 * (1 + g);
  const a2p = a2 * (1 + g);
  const c1 = Math.hypot(a1p, b1);
  const c2 = Math.hypot(a2p, b2);
  const hue = (b: number, a: number) => {
    if (!b && !a) return 0;
    const h = Math.atan2(b, a) / rad;
    return h < 0 ? h + 360 : h;
  };
  const h1 = hue(b1, a1p);
  const h2 = hue(b2, a2p);
  let dh = h2 - h1;
  if (c1 * c2 === 0) dh = 0;
  else if (dh > 180) dh -= 360;
  else if (dh < -180) dh += 360;
  const dL = l2 - l1;
  const dC = c2 - c1;
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh / 2) * rad);
  const lMean = (l1 + l2) / 2;
  const cMean = (c1 + c2) / 2;
  let hMean = h1 + h2;
  if (c1 * c2 !== 0)
    hMean =
      Math.abs(h1 - h2) > 180
        ? (hMean + (hMean < 360 ? 360 : -360)) / 2
        : hMean / 2;
  const t =
    1 -
    0.17 * Math.cos((hMean - 30) * rad) +
    0.24 * Math.cos(2 * hMean * rad) +
    0.32 * Math.cos((3 * hMean + 6) * rad) -
    0.2 * Math.cos((4 * hMean - 63) * rad);
  const theta = 30 * Math.exp(-(((hMean - 275) / 25) ** 2));
  const rc = 2 * Math.sqrt(cMean ** 7 / (cMean ** 7 + 25 ** 7));
  const sl =
    1 + (0.015 * (lMean - 50) ** 2) / Math.sqrt(20 + (lMean - 50) ** 2);
  const sc = 1 + 0.045 * cMean;
  const sh = 1 + 0.015 * cMean * t;
  const rt = -Math.sin(2 * theta * rad) * rc;
  return Math.sqrt(
    (dL / sl) ** 2 +
      (dC / sc) ** 2 +
      (dH / sh) ** 2 +
      rt * (dC / sc) * (dH / sh),
  );
}

/**
 * Two colours less than this CIEDE2000 difference apart read as the same
 * one, such as two blues side by side on the radar. Every pair of palette
 * colours is at least this far apart in both themes.
 */
export const SIMILAR_COLOR_DIFFERENCE = 20;

type ResolvableProject = ProjectLike & {
  sort?: number;
  hidden?: number | boolean | null;
};

/**
 * Display order: shown projects by sort, then name, then ID, then hidden
 * ones in the same order. Hidden projects come last so they never take a
 * colour a shown project needs.
 */
function displayOrder(projects: Iterable<ResolvableProject>) {
  return [...projects]
    .filter((project) => project.id !== INBOX_ID)
    .sort(
      (a, b) =>
        Number(Boolean(a.hidden)) - Number(Boolean(b.hidden)) ||
        (a.sort ?? 0) - (b.sort ?? 0) ||
        a.name.localeCompare(b.name) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

/**
 * Every project's displayed colour, keyed by ID (Inbox has none). Every
 * place that draws a project colour uses this one map: radar slices,
 * bubbles, rim tags, list badges, the chat card and the treemap.
 *
 * Projects take distinct colours from the palette in display order (shown
 * projects by sort, then name; hidden ones after them). A stored palette
 * name, current or from the earlier palette, is the user's or an agent's
 * pick: the first project in that order to name a colour keeps it. The
 * others (later duplicates, then Auto (null) and any other value such as a
 * custom hex), in display order, take the first unused colour in palette
 * order. So no two projects share a colour while one is unused, and as
 * every pair of palette colours is at least ΔE 20 apart in both themes, no
 * two look alike. With more projects than colours, the least-used colour
 * repeats, in palette order, a project's own pick winning a tie. See
 * `projectColorRepairs` for writing a moved colour back once.
 */
export function resolveProjectColors(
  projects: Iterable<ResolvableProject>,
): Map<string, ProjectColor> {
  return resolveColors(projects).resolved;
}

/**
 * Whether two drawn colours read as one: closer than
 * `SIMILAR_COLOR_DIFFERENCE` in either theme. "inbox" is Inbox's neutral.
 */
function clash(first: ProjectColor | "inbox", second: ProjectColor | "inbox") {
  if (first === second) return true;
  return (["dark", "light"] as const).some((theme) => {
    const hex = (color: ProjectColor | "inbox") =>
      color === "inbox"
        ? INBOX_COLOR_HEX[theme]
        : PROJECT_COLOR_HEX[theme][color];
    return colorDifference(hex(first), hex(second)) < SIMILAR_COLOR_DIFFERENCE;
  });
}

const clashCache = new Map<string, boolean>();
function clashes(
  first: ProjectColor | "inbox",
  second: ProjectColor | "inbox",
) {
  const key = `${first}:${second}`;
  let result = clashCache.get(key);
  if (result === undefined) {
    result = clash(first, second);
    clashCache.set(key, result);
  }
  return result;
}

function resolveColors(projects: Iterable<ResolvableProject>) {
  const list = [...projects];
  const counts = new Map<ProjectColor, number>(
    PROJECT_COLORS.map((color) => [color, 0]),
  );
  const resolved = new Map<string, ProjectColor>();
  const ordered = displayOrder(list);
  // Inbox's neutral badge is a colour in use whenever the workspace has it.
  const inUse: (ProjectColor | "inbox")[] = list.some(
    ({ id }) => id === INBOX_ID,
  )
    ? ["inbox"]
    : [];
  /** Whether a colour reads apart from every colour already in use. */
  const free = (color: ProjectColor) =>
    inUse.every((used) => !clashes(color, used));
  const take = (id: string, color: ProjectColor) => {
    resolved.set(id, color);
    counts.set(color, counts.get(color)! + 1);
    inUse.push(color);
  };
  // Shown projects take their colours first, then hidden ones.
  for (const group of [false, true]) {
    const others: ResolvableProject[] = [];
    const unnamed: ResolvableProject[] = [];
    for (const project of ordered) {
      if (Boolean(project.hidden) !== group) continue;
      const mapped = normalizeProjectColor(project.color);
      if (!mapped) unnamed.push(project);
      else if (free(mapped)) take(project.id, mapped);
      else others.push(project);
    }
    for (const project of [...others, ...unnamed]) {
      const mapped = normalizeProjectColor(project.color);
      // A colour that reads apart from all in use, the project's own pick
      // first; with none left, the least used, as before.
      const apart = PROJECT_COLORS.filter(free);
      if (apart.length) {
        take(project.id, mapped && apart.includes(mapped) ? mapped : apart[0]);
        continue;
      }
      const fewest = Math.min(...counts.values());
      take(
        project.id,
        mapped && counts.get(mapped) === fewest
          ? mapped
          : PROJECT_COLORS.find((color) => counts.get(color) === fewest)!,
      );
    }
  }
  return { resolved, ordered };
}

/**
 * The stored colours to write back so they match what is shown: each project
 * whose stored palette name (current or earlier palette) resolves to a
 * different colour, because a project earlier in display order already had
 * it. Auto and custom values such as hex colours are left alone. A colour is
 * written back only where that leaves every project's colour as it is, so
 * writing them changes nothing on screen, and once written there is nothing
 * left to repair: each project is written at most once.
 */
export function projectColorRepairs(
  projects: Iterable<ResolvableProject>,
): { id: string; color: ProjectColor }[] {
  const list = [...projects];
  const { resolved, ordered } = resolveColors(list);
  const same = (next: ReadonlyMap<string, ProjectColor>) =>
    [...resolved].every(([id, color]) => next.get(id) === color);
  const stored = new Map(list.map((project) => [project.id, project.color]));
  const written = new Map<string, ProjectColor>();
  // Each pass may let a colour through that an earlier one could not take.
  for (let changed = true; changed;) {
    changed = false;
    for (const { id } of ordered) {
      const mapped = normalizeProjectColor(stored.get(id));
      const color = resolved.get(id)!;
      if (written.has(id) || !mapped || mapped === color) continue;
      const trial = list.map((project) =>
        project.id === id || written.has(project.id)
          ? { ...project, color: written.get(project.id) ?? color }
          : project,
      );
      if (!same(resolveColors(trial).resolved)) continue;
      written.set(id, color);
      changed = true;
    }
  }
  return ordered.flatMap(({ id }) =>
    written.has(id) ? [{ id, color: written.get(id)! }] : [],
  );
}

export function projectCode(project: CodedProject): string {
  return project.code || defaultProjectCode(project.name);
}

/** The colour for a new project: the least used, in palette order. */
export function nextProjectColor(used: readonly (string | null)[]) {
  const counts = new Map<ProjectColor, number>(
    PROJECT_COLORS.map((color) => [color, 0]),
  );
  for (const stored of used) {
    const color = normalizeProjectColor(stored);
    if (color) counts.set(color, counts.get(color)! + 1);
  }
  const fewest = Math.min(...counts.values());
  return PROJECT_COLORS.find((color) => counts.get(color) === fewest)!;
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
