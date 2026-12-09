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
 * The palette as drawn, from `packages/web/src/tokens.css`: the dark theme's
 * values, then the light theme's. Kept here so colours are compared as the
 * person sees them, not by name.
 */
export const PROJECT_COLOR_HEX: Readonly<
  Record<"dark" | "light", Readonly<Record<ProjectColor, string>>>
> = {
  dark: {
    blue: "#6fa8ff",
    violet: "#b096ff",
    rose: "#ff86bd",
    green: "#8fd46a",
    clay: "#e39a77",
    cyan: "#5fd0ec",
    slate: "#a7b0c4",
  },
  light: {
    blue: "#2a6fd6",
    violet: "#7b4fe0",
    rose: "#c33d7b",
    green: "#367f22",
    clay: "#a4552f",
    cyan: "#0b7d98",
    slate: "#5b6478",
  },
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
 * Below this CIEDE2000 difference two colours read as the same one, such as
 * two blues side by side on the radar.
 */
export const SIMILAR_COLOR_DIFFERENCE = 20;

/** Pairs of palette colours that look alike in either theme. */
const SIMILAR = new Map<ProjectColor, ReadonlySet<ProjectColor>>(
  PROJECT_COLORS.map((color) => [
    color,
    new Set(
      PROJECT_COLORS.filter(
        (other) =>
          other !== color &&
          Object.values(PROJECT_COLOR_HEX).some(
            (theme) =>
              colorDifference(theme[color], theme[other]) <
              SIMILAR_COLOR_DIFFERENCE,
          ),
      ),
    ),
  ]),
);

/**
 * Whether two palette colours look alike as drawn: the same colour, or less
 * than `SIMILAR_COLOR_DIFFERENCE` apart (CIEDE2000) in the dark or the light
 * theme, such as blue and cyan.
 */
export function similarProjectColors(a: ProjectColor, b: ProjectColor) {
  return a === b || SIMILAR.get(a)!.has(b);
}

/**
 * Every project's displayed colour, keyed by ID (Inbox has none). Projects are
 * taken in display order (sort, then name, then ID), which is also the order
 * of their slices around the radar. Colours are compared as drawn: a colour
 * less than ΔE 20 (CIEDE2000, in either theme) from one in use counts as
 * taken, like the same colour (see `similarProjectColors`).
 *
 * A palette name, current or from the earlier palette, is the user's or an
 * agent's pick: a project keeps the colour its name maps to while no earlier
 * project's kept colour is the same or looks like it. The others (names that
 * collide, then Auto (null) and any other value such as a custom hex), in
 * display order, take the best colour left: unused if any is, then unlike
 * every colour in use if any is, then unlike the neighbouring slices'
 * colours, then like the fewest in use, in palette order, a project's own
 * mapped colour winning a tie. Last, neighbouring slices that still look
 * alike trade colours with other projects wherever that leaves fewer alike
 * neighbours, kept picks only once the others cannot. So no two projects
 * share a colour or look alike while an unused, distinct colour remains,
 * neighbours look alike only where no arrangement of the colours in use
 * avoids it, and with more projects than colours they repeat in a stable
 * order. See `projectColorRepairs` for writing a moved colour back once.
 */
export function resolveProjectColors(
  projects: Iterable<ResolvableProject>,
): Map<string, ProjectColor> {
  return resolveColors(projects).resolved;
}

function resolveColors(projects: Iterable<ResolvableProject>) {
  const counts = new Map<ProjectColor, number>(
    PROJECT_COLORS.map((color) => [color, 0]),
  );
  const resolved = new Map<string, ProjectColor>();
  const ordered = [...projects]
    .filter((project) => project.id !== INBOX_ID)
    .sort(
      (a, b) =>
        (a.sort ?? 0) - (b.sort ?? 0) ||
        a.name.localeCompare(b.name) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const slot = new Map(ordered.map(({ id }, index) => [id, index]));
  const take = (id: string, color: ProjectColor) => {
    resolved.set(id, color);
    counts.set(color, counts.get(color)! + 1);
  };
  // Picks kept: each unlike every earlier one.
  const kept = new Set<string>();
  const others: ResolvableProject[] = [];
  const unnamed: ResolvableProject[] = [];
  for (const project of ordered) {
    const mapped = normalizeProjectColor(project.color);
    if (!mapped) unnamed.push(project);
    else if (
      PROJECT_COLORS.every(
        (color) => !counts.get(color) || !similarProjectColors(mapped, color),
      )
    ) {
      kept.add(project.id);
      take(project.id, mapped);
    } else others.push(project);
  }
  /** How many colours in use look like `color`, the colour itself aside. */
  const alike = (color: ProjectColor) =>
    PROJECT_COLORS.reduce(
      (sum, other) =>
        other !== color && similarProjectColors(color, other)
          ? sum + counts.get(other)!
          : sum,
      0,
    );
  /** The neighbouring slices already coloured that look like `color`. */
  const besideAlike = (project: ResolvableProject, color: ProjectColor) => {
    if (ordered.length < 3) return 0;
    const at = slot.get(project.id)!;
    let sum = 0;
    for (const step of [-1, 1]) {
      const neighbour = ordered[(at + step + ordered.length) % ordered.length];
      const theirs = resolved.get(neighbour.id);
      if (theirs && similarProjectColors(color, theirs)) sum++;
    }
    return sum;
  };
  const better = (a: readonly number[], b: readonly number[]) => {
    for (let index = 0; index < a.length; index++)
      if (a[index] !== b[index]) return a[index] < b[index];
    return false;
  };
  for (const project of [...others, ...unnamed]) {
    const cost = (color: ProjectColor) => [
      counts.get(color)!,
      Math.min(1, alike(color)),
      besideAlike(project, color),
      alike(color),
    ];
    let best: ProjectColor = PROJECT_COLORS[0];
    let bestCost = cost(best);
    for (const color of PROJECT_COLORS.slice(1)) {
      const next = cost(color);
      if (better(next, bestCost)) [best, bestCost] = [color, next];
    }
    // The project's own pick wins whenever it is as good as the best.
    const mapped = normalizeProjectColor(project.color);
    take(project.id, mapped && !better(bestCost, cost(mapped)) ? mapped : best);
  }
  // Then neighbours that look alike trade colours wherever a swap leaves
  // fewer alike neighbours: first among the projects whose pick was not
  // kept, then, if any still look alike, with kept picks too.
  if (ordered.length > 3) {
    const at = (index: number) =>
      resolved.get(ordered[(index + ordered.length) % ordered.length].id)!;
    const clashes = (index: number) =>
      Number(similarProjectColors(at(index), at(index - 1))) +
      Number(similarProjectColors(at(index), at(index + 1)));
    const movable = ordered.flatMap(({ id }, index) =>
      kept.has(id) ? [] : [index],
    );
    const everyone = ordered.map((_, index) => index);
    for (const pool of [movable, everyone])
      for (let improved = true, rounds = 0; improved && rounds < 10; rounds++) {
        improved = false;
        for (const a of pool)
          for (const b of pool) {
            if (b <= a || at(a) === at(b)) continue;
            const before = clashes(a) + clashes(b);
            const [first, second] = [at(a), at(b)];
            resolved.set(ordered[a].id, second);
            resolved.set(ordered[b].id, first);
            if (clashes(a) + clashes(b) < before) improved = true;
            else {
              resolved.set(ordered[a].id, first);
              resolved.set(ordered[b].id, second);
            }
          }
      }
  }
  return { resolved, ordered, kept };
}

/**
 * The stored colours to write back so they match what is shown: each project
 * whose stored palette name (current or earlier palette) resolves to a
 * different colour, because an earlier project already had it or one like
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

/**
 * The colour for a new project: the least used, then one unlike every colour
 * in use (see `similarProjectColors`), then like the fewest, in palette order.
 */
export function nextProjectColor(used: readonly (string | null)[]) {
  const counts = new Map<ProjectColor, number>(
    PROJECT_COLORS.map((color) => [color, 0]),
  );
  for (const stored of used) {
    const color = normalizeProjectColor(stored);
    if (color) counts.set(color, counts.get(color)! + 1);
  }
  const alike = (color: ProjectColor) =>
    PROJECT_COLORS.reduce(
      (sum, other) =>
        other !== color && similarProjectColors(color, other)
          ? sum + counts.get(other)!
          : sum,
      0,
    );
  const cost = (color: ProjectColor) => [
    counts.get(color)!,
    Math.min(1, alike(color)),
    alike(color),
  ];
  return PROJECT_COLORS.reduce((best, color) => {
    const [a, b] = [cost(color), cost(best)];
    const index = a.findIndex((value, at) => value !== b[at]);
    return index >= 0 && a[index] < b[index] ? color : best;
  });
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
