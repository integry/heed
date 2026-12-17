import { areaKey, assignAreas, renameArea, type AreaProject } from "./areas.js";
import {
  shortcutEdit,
  defaultShortcuts,
  type ShortcutList,
} from "./shortcuts.js";
import { firstDayOfBand, workspaceCalendar } from "./derived-state.js";
import { ItemLinkUrlSchema } from "./item-links.js";
import { LockableFieldSchema } from "./item-operations.js";
import { INBOX_PROJECT_ID, RadarBandSchema, ScopeSchema } from "./workspace.js";
import type { RadarBand, Scope, Status } from "./workspace.js";
import type { WorkspaceMutation } from "./workspace-socket.js";
import type { AddPolicy } from "./suggestions.js";
import { z } from "zod";

type Named = { id: string; title: string };
type CommandItem = Named & {
  parent_id?: string | null;
  project_id?: string;
  priority?: number;
  handoff?: number | boolean;
  status?: Status;
};

export function hasOpenHandoff(
  item: Pick<CommandItem, "handoff" | "status">,
): boolean {
  return (
    Boolean(item.handoff) &&
    item.status !== "done" &&
    item.status !== "cancelled"
  );
}

export interface CommandContext {
  shortcuts?: ShortcutList;
  selected?: CommandItem | null;
  items: readonly CommandItem[];
  /** Current instant in milliseconds, converted to a calendar date in timezone. */
  today: number;
  timezone: string;
  replyTo?: CommandItem | null;
  projects?: readonly AreaProject[];
  lenses?: readonly { id: string; label: string }[];
  /** The workspace's "not wanted" rules, for removing one by name. */
  unwantedRules?: readonly { id: string; text: string }[];
}

const workspaceCommands = [
  "edit guidance",
  "sign out",
  "what needs me",
  "what is blocked",
  "enable notifications",
  "disable notifications",
  "test notification",
  "export workspace",
  "reset workspace",
  "history",
  "hidden items",
  "hide completed ghosts",
  "show completed ghosts",
  "hide finished items",
  "show finished items",
  "list projects",
  "list tokens",
  "connected apps",
  "shadow judge",
  "account",
  "model keys",
  "not wanted rules",
] as const;
type WorkspaceCommand = (typeof workspaceCommands)[number];

export type CommandIntent =
  | { type: "unknown" }
  | { type: "message"; text: string }
  | {
      type: "mutate";
      mutation: WorkspaceMutation;
      text: string;
      confirm?: true;
    }
  | {
      type: "zoom";
      band: RadarBand | null;
      /** Fit this project's part of the band in the view. */
      project?: { id: string; title: string };
    }
  | { type: "lens"; id: string }
  | { type: "select" | "details"; id: string }
  | {
      type: "token-label";
      scope: Scope;
      project?: { id: string; title: string };
    }
  | { type: "workspace"; command: WorkspaceCommand }
  | {
      type: "time";
      id: string;
      title: string;
      kind: "fixed" | "deadline";
      date: string;
      time: string;
    }
  | { type: "reopen-history"; name: string; reason: string }
  /** Delete the item and propose a rule against items like it. */
  | { type: "teach-unwanted"; id: string; title: string }
  | { type: "revoke"; kind: "token" | "app"; name: string }
  /**
   * How an agent connection takes new items. `name` is a token or app label
   * to resolve, or null for the workspace default; `policy` null follows it.
   */
  | { type: "add-policy"; name: string | null; policy: AddPolicy | null };

const weekdays = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const datePattern = `today|tomorrow|next week|${weekdays.join("|")}|\\d{4}-\\d{2}-\\d{2}`;
const dateSchema = z.iso.date();
const schedulePattern = new RegExp(
  `^(?:(?:move|reschedule|schedule) (?:(?!to |for )(.+?) )?(?:to |for )?)?(${datePattern})$`,
  "i",
);
const timePattern = new RegExp(
  `^(fixed|deadline) (${datePattern}) (\\d{2}:\\d{2})$`,
  "i",
);
const addSchedulePattern = `backlog|this[ -]week|later|${datePattern}`;
const trailingSchedulePattern = new RegExp(
  `^(.+?)\\s+(${addSchedulePattern})$`,
  "i",
);
const zoomCellPattern =
  /^zoom(?: in)?(?: into| to)? (.+?) (today|this[ -]week|later|backlog)$/;
const radarPrefillDelimiter = new RegExp(
  ` (${addSchedulePattern}):(?=\\s+.+$)`,
  "gi",
);
export const priorityLevels = { Low: 3, Normal: 5, High: 8 } as const;

export function priorityBand(priority: number): keyof typeof priorityLevels {
  return priority <= 3 ? "Low" : priority <= 6 ? "Normal" : "High";
}

const priorities = new Map([
  ["urgent", 10],
  ["high", priorityLevels.High],
  ["normal", priorityLevels.Normal],
  ["low", priorityLevels.Low],
]);

const shortWeekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const shortMonths = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * A command's date in plain words, as a reply names it: the words typed with
 * the day they mean ("tomorrow (Sat)", "Friday (Dec 18)", "next week (Mon,
 * Dec 14)"), or the day alone for a calendar date ("Fri, Dec 18").
 */
export function commandDateWords(
  text: string,
  date: string,
  dates: Pick<ReturnType<typeof workspaceCalendar>, "today" | "tomorrow">,
) {
  const day = new Date(`${date}T00:00:00Z`);
  const weekday = shortWeekdays[day.getUTCDay()];
  const monthDay = `${shortMonths[day.getUTCMonth()]} ${day.getUTCDate()}`;
  const name = text.toLowerCase();
  if (date === dates.today) return `today (${weekday})`;
  if (date === dates.tomorrow) return `tomorrow (${weekday})`;
  if (name === "next week") return `next week (${weekday}, ${monthDay})`;
  if (weekdays.includes(name))
    return `${name.charAt(0).toUpperCase()}${name.slice(1)} (${monthDay})`;
  return `${weekday}, ${monthDay}`;
}

function commandDate(
  text: string,
  dates: ReturnType<typeof workspaceCalendar>,
) {
  const name = text.toLowerCase();
  if (name === "today") return dates.today;
  if (name === "tomorrow") return dates.tomorrow;
  if (name === "next week") return dates.nextWeek;
  const weekday = weekdays.indexOf(name);
  if (weekday >= 0) {
    const current = new Date(dates.today + "T00:00:00Z").getUTCDay();
    return dates.dateAfter((weekday - current + 7) % 7);
  }
  return dateSchema.safeParse(text).data;
}

function resolveCommandName<T extends Named>(
  name: string,
  candidates: readonly T[],
): { matches: T[]; exact: boolean } {
  const query = name
    .trim()
    .replace(/^"(.+)"$/, "$1")
    .toLowerCase();
  if (!query) return { matches: [], exact: false };
  const exact = candidates.filter(({ title }) => title.toLowerCase() === query);
  if (exact.length) return { matches: exact, exact: true };
  const partial = candidates.filter(({ title }) =>
    title.toLowerCase().includes(query),
  );
  if (
    partial.length ||
    !query.startsWith("the ") ||
    name.trim().startsWith('"')
  )
    return { matches: partial, exact: false };
  return resolveCommandName(query.slice(4), candidates);
}

export function matchCommandName<T extends Named>(
  name: string,
  candidates: readonly T[],
) {
  return resolveCommandName(name, candidates).matches;
}

/**
 * The agent connections a spoken or typed name means: by label like any
 * command name, then ignoring "-", "_" and "." so "the deploy bot" finds
 * "deploy-bot".
 */
export function matchConnectionName<T extends { id: string; title: string }>(
  name: string,
  connections: readonly T[],
): T[] {
  const direct = matchCommandName(name, connections);
  if (direct.length) return direct;
  const loose = (text: string) =>
    text
      .replace(/[-_.]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const ids = new Set(
    matchCommandName(
      loose(name),
      connections.map(({ id, title }) => ({ id, title: loose(title) })),
    ).map(({ id }) => id),
  );
  return connections.filter(({ id }) => ids.has(id));
}

function withName<T extends Named>(
  name: string,
  candidates: readonly T[],
  run: (item: T) => CommandIntent,
): CommandIntent {
  return withMatches(name, matchCommandName(name, candidates), run);
}

function withMatches<T extends Named>(
  name: string,
  matches: readonly T[],
  run: (item: T) => CommandIntent,
): CommandIntent {
  if (matches.length === 1) return run(matches[0]);
  return {
    type: "message",
    text: matches.length
      ? `“${name}” matches ${matches.map(({ title }) => title).join(", ")}. Use a more specific name.`
      : `No match for “${name}”.`,
  };
}

function mutate(
  mutation: WorkspaceMutation,
  text: string,
  confirm = false,
): CommandIntent {
  return {
    type: "mutate",
    mutation,
    text,
    ...(confirm ? { confirm: true } : {}),
  };
}

function itemAddition(context: CommandContext) {
  const dates = workspaceCalendar(context.today, context.timezone);
  const projects = (context.projects ?? []).map(({ id, name }) => ({
    id,
    title: name,
  }));
  const schedule = (word: string) => {
    const label = word.toLowerCase().replace(/^this-week$/, "this week");
    if (label === "backlog") return { label, date: null };
    if (label === "this week")
      return {
        label,
        date: firstDayOfBand("this-week", context.today, context.timezone),
      };
    if (label === "later") return { label, date: dates.laterStart };
    const date = commandDate(label, dates);
    if (date !== undefined)
      return { label: commandDateWords(label, date, dates), date };
  };
  const create = (
    title: string,
    target?: Named,
    when?: ReturnType<typeof schedule>,
  ) => {
    const { label, date } = when ?? { label: "today", date: dates.today };
    if (label === "this week" && date === null)
      return {
        type: "message" as const,
        text: "No dates are available in This week. Choose another date.",
      };
    const project = target?.title ?? "Inbox";
    const destination =
      label === "backlog" ? `${project} backlog` : `${project} for ${label}`;
    return mutate(
      {
        type: "ADD_ITEM",
        input: {
          title,
          project: target?.id ?? INBOX_PROJECT_ID,
          scheduled_on: date,
        },
      },
      `Added “${title}” to ${destination}.`,
    );
  };
  const inProject = (
    title: string,
    name: string,
    matches: readonly Named[],
    when?: ReturnType<typeof schedule>,
  ) => withMatches(name, matches, (target) => create(title, target, when));
  const matchProject = (name: string) => resolveCommandName(name, projects);

  return { matchProject, schedule, create, inProject };
}

// Keep verb particles in titles like "Turn the lights on tomorrow".
// "on" introduces a weekday or calendar date, not a relative date.
function beforeSchedule(name: string, word: string) {
  const onDate = weekdays.includes(word.toLowerCase()) || /^\d/.test(word);
  return name.replace(onDate ? /\s+(?:on|for)$/i : /\s+for$/i, "");
}

function addItemIntent(title: string, context: CommandContext) {
  const { matchProject, schedule, create, inProject } = itemAddition(context);
  for (const separator of title.matchAll(/(?<=\s)(to|in|into|for)\s+/gi)) {
    const name = title.slice(separator.index + separator[0].length).trim();
    const itemTitle = title.slice(0, separator.index).trimEnd();
    if (!itemTitle) continue;

    // Let a full project name include words like "backlog" or "later".
    const { matches, exact } = matchProject(name);
    if (exact) return inProject(itemTitle, name, matches);

    const placed = trailingSchedulePattern.exec(name);
    if (placed) {
      const [, projectName, band] = placed;
      const when = schedule(band);
      // Prefer a complete project name (including a final "on" or "for").
      const full = matchProject(projectName);
      const target = full.exact
        ? projectName
        : beforeSchedule(projectName, band);
      const projectMatch = target === projectName ? full : matchProject(target);
      if (when && projectMatch.matches.length)
        return inProject(itemTitle, target, projectMatch.matches, when);
    }
    if (/^(?:to|in)$/i.test(separator[1])) {
      const when = schedule(name);
      if (when) return create(itemTitle, undefined, when);
    }

    if (matches.length) return inProject(itemTitle, name, matches);
  }
  // Project destinations take precedence, including exact names ending in
  // a date. Otherwise leave the rest of the title (e.g. "talk to Anna") alone.
  // "Review backlog" is a title; use "in backlog" to unschedule.
  const dated = trailingSchedulePattern.exec(title);
  if (dated && dated[2].toLowerCase() !== "backlog") {
    const when = schedule(dated[2]);
    if (!when)
      return { type: "message" as const, text: "Enter a valid calendar date." };
    return create(beforeSchedule(dated[1], dated[2]), undefined, when);
  }
  return create(title);
}

function radarPrefillIntent(text: string, context: CommandContext) {
  const delimiters = [...text.matchAll(radarPrefillDelimiter)];
  if (!delimiters.length) return;

  const { matchProject, schedule, inProject } = itemAddition(context);
  let longestExact: CommandIntent | undefined;
  let partial: CommandIntent | undefined;
  for (const delimiter of delimiters) {
    const name = text.slice(0, delimiter.index).trim();
    const when = schedule(delimiter[1]);
    if (!name || !when) continue;

    const { matches, exact } = matchProject(name);
    if (!matches.length) continue;

    const title = text.slice(delimiter.index + delimiter[0].length).trimStart();
    // Keep scanning for a longer exact name that includes a band delimiter.
    if (exact) longestExact = inProject(title, name, matches, when);
    else partial ??= inProject(title, name, matches, when);
  }
  return longestExact ?? partial;
}

function answer(item: CommandItem, text: string) {
  return mutate(
    { type: "ANSWER_HANDOFF", input: { item_id: item.id, text } },
    `Answered “${item.title}”.`,
  );
}

const builtInLenses = ["radar", "board", "treemap", "list", "dependencies"].map(
  (id) => ({ id, label: id }),
);

export const COMMAND_HELP =
  "I didn’t catch that. Try “add <title>”, “done <item>”, “move <item> to friday” or “make <item> high priority”.";

/**
 * "X needs Y first", "Y has to be done before X" and "X waits on Y" all make
 * X wait on Y, whichever projects they are in.
 */
function dependencyPhrase(
  text: string,
): { dependent: string; prerequisite: string } | undefined {
  let match = /^(.+?) (?:needs|need|requires) (.+?) (?:done )?first\.?$/i.exec(
    text,
  );
  if (match) return { dependent: match[1], prerequisite: match[2] };
  match =
    /^(.+?) (?:has to|have to|must|needs to|need to|should) (?:be done|be finished|finish|come) before (.+?)\.?$/i.exec(
      text,
    );
  if (match) return { dependent: match[2], prerequisite: match[1] };
  match =
    /^(.+?) (?:waits|wait|is waiting|has to wait) (?:on|for) (.+?)\.?$/i.exec(
      text,
    );
  if (match) return { dependent: match[1], prerequisite: match[2] };
}

/**
 * Links two existing items named in a dependency phrase. Runs before the
 * command prefixes so titles such as “Add Google Analytics” or “Select vendor”
 * still link instead of being read as “add …” or “select …”. Returns nothing
 * when either side names no existing item, so ordinary commands still apply.
 */
function dependencyIntent(
  text: string,
  context: CommandContext,
): CommandIntent | undefined {
  const edge = dependencyPhrase(text);
  if (!edge) return undefined;
  const named = (name: string) =>
    /^(?:it|this)$/i.test(name)
      ? context.selected
        ? [context.selected]
        : []
      : matchCommandName(name, context.items);
  const dependents = named(edge.dependent);
  const prerequisites = named(edge.prerequisite);
  // Unknown names read as new work for the model, not a failed link.
  if (dependents.length && prerequisites.length) {
    const ambiguous = [
      [edge.dependent, dependents],
      [edge.prerequisite, prerequisites],
    ].find(([, matches]) => matches.length > 1) as
      [string, CommandItem[]] | undefined;
    if (ambiguous)
      return {
        type: "message",
        text: `“${ambiguous[0]}” matches ${ambiguous[1].map(({ title }) => title).join(", ")}. Use a more specific name.`,
      };
    const [dependent] = dependents;
    const [prerequisite] = prerequisites;
    if (dependent.id === prerequisite.id)
      return { type: "message", text: "An item can’t wait on itself." };
    return mutate(
      {
        type: "SET_DEPENDENCY",
        input: {
          item_id: dependent.id,
          blocked_by_id: prerequisite.id,
          action: "add",
        },
      },
      `“${dependent.title}” now waits on “${prerequisite.title}”.`,
    );
  }
}

/**
 * “put Heed next to Propr”, “move Clients before Goforex”, “move Clients
 * after Goforex”, “put Zupaflow first” and “put Zupaflow last” place a project
 * in the sector order. Returns nothing unless every name matches a project, so
 * the same words about items still reach the other commands and the model.
 */
function projectPlacementIntent(
  text: string,
  context: CommandContext,
): CommandIntent | undefined {
  const projects = (context.projects ?? []).map(({ id, name }) => ({
    id,
    title: name,
  }));
  const named = (name: string) => matchCommandName(name, projects);
  const ends = /^(?:put|move) (?:project )?(.+?) (first|last)\.?$/i.exec(text);
  const next =
    /^(?:put|move) (?:project )?(.+?) (next to|beside|before|after) (?:project )?(.+?)\.?$/i.exec(
      text,
    );
  const subject = ends?.[1] ?? next?.[1];
  if (!subject || !named(subject).length) return undefined;
  if (next && !named(next[3]).length) return undefined;
  const place = (project: Named) => {
    if (project.id === INBOX_PROJECT_ID)
      return {
        type: "message" as const,
        text: "Inbox keeps its place on the radar.",
      };
    if (ends) {
      const first = ends[2].toLowerCase() === "first";
      return mutate(
        {
          type: "MOVE_PROJECT",
          input: { project_id: project.id, index: first ? 0 : projects.length },
        },
        `Moved ${project.title} to the ${first ? "start" : "end"}.`,
      );
    }
    const relation = next![2].toLowerCase();
    return withMatches(next![3], named(next![3]), (reference) => {
      if (reference.id === project.id)
        return {
          type: "message",
          text: "Choose another project to place it next to.",
        };
      if (reference.id === INBOX_PROJECT_ID)
        return {
          type: "message",
          text: "Inbox keeps its place. Choose another project.",
        };
      const before = relation === "before";
      return mutate(
        {
          type: "MOVE_PROJECT",
          input: before
            ? { project_id: project.id, before: reference.id }
            : { project_id: project.id, after: reference.id },
        },
        `Moved ${project.title} ${relation === "beside" ? "next to" : relation} ${reference.title}.`,
      );
    });
  };
  return withMatches(subject, named(subject), place);
}

const everyAgent = /^(?:all |every |the )?(?:agents?|connections?|everyone)$/i;
const addPolicyPatterns: [RegExp, AddPolicy | null][] = [
  [
    /^(?:let |make )?(.+?) (?:can |may |should |must )?only suggest(?: (?:new )?(?:items|things|work))?$/i,
    "suggest",
  ],
  [
    /^(?:let |allow )?(.+?) (?:to )?(?:can |may |should )?add(?: (?:new )?(?:items|things|work))? freely$/i,
    "free",
  ],
  [/^ignore (?:all )?new (?:items|things|work) from (.+)$/i, "ignore"],
  [
    /^(?:don[’']?t|do not) (?:take|accept) new (?:items|things|work) from (.+)$/i,
    "ignore",
  ],
  [
    /^(?:let |make )?(.+?) (?:use|follow)s? the (?:workspace )?default(?: (?:add(?:ing)? )?policy)?$/i,
    null,
  ],
];

/**
 * “Codex can only suggest new items”, “let the deploy bot add freely”,
 * “ignore new items from ChatGPT”, “let Codex follow the default”: the add
 * policy of one agent connection. “agents can only suggest” and the like set
 * the workspace default. The browser resolves the name against its tokens
 * and connected apps.
 */
function addPolicyIntent(text: string): CommandIntent | undefined {
  const command = text.replace(/[.!]+$/, "").trim();
  for (const [pattern, policy] of addPolicyPatterns) {
    const match = pattern.exec(command);
    if (!match) continue;
    const name = match[1].trim();
    if (everyAgent.test(name))
      return policy
        ? { type: "add-policy", name: null, policy }
        : { type: "unknown" };
    return { type: "add-policy", name, policy };
  }
  return undefined;
}

const unwantedSubject =
  /^(?:(?:please )?(?:don[’']?t|do not|never|stop|quit) (?:ever )?add(?:ing)?|no more) (.+?)(?: again| anymore| any more| ever again)?[.!]*$/i;
const thisKind =
  /^(?:(?:things|stuff|items|ones|anything|something) like (?:this|that|it)|this(?: kind| sort| type)?(?: of (?:thing|stuff|item))?|that|it)$/i;

/**
 * “don't add vehicle research stuff again”, “stop adding X” and “never add
 * things like this” (with an item selected) teach Heed what agents must not
 * add. “show not-wanted rules” lists them and “remove the not-wanted rule
 * about X” drops one.
 */
function unwantedIntent(
  text: string,
  context: CommandContext,
): CommandIntent | undefined {
  if (
    /^(?:show|list|what are)(?: me)?(?: the| my)? (?:not[- ]wanted|unwanted|don[’']?t[- ]add) (?:rules|list)$/i.test(
      text.replace(/[?.!]+$/, ""),
    )
  )
    return { type: "workspace", command: "not wanted rules" };
  let match =
    /^(?:remove|delete|drop|forget)(?: the)? (?:not[- ]wanted|unwanted) rule(?: (?:about|for|on|called))? (.+?)[.!]*$/i.exec(
      text,
    );
  if (match) {
    const rules = (context.unwantedRules ?? []).map(({ id, text }) => ({
      id,
      title: text,
    }));
    const name = match[1];
    return withName(name, rules, ({ id, title }) =>
      mutate(
        { type: "REMOVE_UNWANTED_RULE", input: { rule_id: id } },
        `Removed the not-wanted rule “${title}”.`,
      ),
    );
  }
  match = unwantedSubject.exec(text);
  if (!match) return undefined;
  const subject = match[1].trim().replace(/^(?:any|the|those|these) /i, "");
  if (thisKind.test(subject)) {
    const selected = context.selected;
    return selected
      ? { type: "teach-unwanted", id: selected.id, title: selected.title }
      : {
          type: "message",
          text: "Select the item you don’t want, then say it again.",
        };
  }
  const rule = subject.charAt(0).toUpperCase() + subject.slice(1);
  if ([...rule].length > 200)
    return { type: "message", text: "Describe it in at most 200 characters." };
  return mutate(
    { type: "ADD_UNWANTED_RULE", input: { text: rule } },
    `Agents won’t add items like “${rule}”.`,
  );
}

// Names on either side may themselves contain "in" or "to". Prefer
// the longest exact subject, especially for a prefilled project name.
function areaParts(
  text: string,
  separator: RegExp,
  known: (subject: string) => boolean,
): [string, string] | undefined {
  for (const match of [...text.matchAll(separator)].reverse()) {
    const subject = text.slice(0, match.index).trim();
    const name = text.slice(match.index + match[0].length).trim();
    if (name && known(subject)) return [subject, name];
  }
}

function areaIntent(
  raw: string,
  context: CommandContext,
): CommandIntent | undefined {
  const projects = context.projects ?? [];
  const text = raw.replace(/\.$/, "");
  const rename = /^rename area (.+)$/i.exec(text);
  const remove = /^remove area (.+)$/i.exec(text);
  if (rename || remove) {
    const parts =
      rename &&
      areaParts(rename[1], / to /gi, (candidate) =>
        projects.some((p) => p.area && areaKey(p.area) === areaKey(candidate)),
      );
    if (rename && !parts)
      return {
        type: "message",
        text: "Choose an existing Area and a new name.",
      };
    const area = parts ? parts[0] : remove![1];
    const input = renameArea(projects, area, parts?.[1] ?? null);
    return mutate(
      { type: "SET_AREAS", input },
      parts
        ? "Renamed " + area + " to " + parts[1] + "."
        : "Removed area " + area + ".",
    );
  }
  const create = /^create (?:a |an )?(.+?) area for (.+)$/i.exec(text);
  const move = /^(put|move) (.+)$/i.exec(text);
  if (!move && !create) return;
  const exact = (name: string) =>
    projects.filter((p) => p.name.toLowerCase() === name.trim().toLowerCase());
  const resolve = (target: string) => {
    const single = exact(target);
    return single.length
      ? [single]
      : target.split(/\s+and\s+|,\s*/i).map(exact);
  };
  const pair =
    move &&
    areaParts(move[2], / (?:in|into|to) /gi, (candidate) =>
      resolve(candidate).every((matches) => matches.length > 0),
    );
  if (!create && !pair) return;
  const target = create?.[2] ?? pair![0],
    area = create?.[1] ?? pair![1];
  // An item and a project can share a name; keep scheduled item moves working.
  if (
    move?.[1].toLowerCase() === "move" &&
    context.items.some((i) => i.title.toLowerCase() === target.toLowerCase()) &&
    (itemAddition(context).schedule(area) || exact(area).length)
  )
    return;
  const matches = resolve(target);
  if (matches.some((m) => m.length !== 1))
    return { type: "message", text: "Use the exact name of each project." };
  const group = [...new Set(matches.flat())];
  const input = assignAreas(
    projects,
    group.map((p) => ({ id: p.id, area })),
  );
  return mutate(
    { type: "SET_AREAS", input },
    "Moved " +
      group.map((p) => p.name).join(" and ") +
      " to " +
      input.rows[0].after +
      ".",
  );
}

export function interpretCommand(
  raw: string,
  context: CommandContext,
): CommandIntent {
  const text = raw.trim();
  if (!text) return { type: "unknown" };
  const { replyTo, selected } = context;
  if (replyTo && hasOpenHandoff(replyTo)) return answer(replyTo, text);
  const selectedHandoff =
    !replyTo && selected && hasOpenHandoff(selected) ? selected : undefined;
  const reply = /^reply(?: with)? (.+)$/i.exec(text);
  if (reply && selectedHandoff) return answer(selectedHandoff, reply[1]);
  try {
    if (/^group my projects into /i.test(text)) return { type: "unknown" };
    const area = areaIntent(text, context);
    if (area) return area;
    const change = shortcutEdit(text, context.shortcuts ?? defaultShortcuts);
    if (change) {
      const { before, after, summary } = change;
      return mutate(
        { type: "SET_SHORTCUTS", input: { before, after } },
        summary,
      );
    }
  } catch (error) {
    return { type: "message", text: (error as Error).message };
  }
  const dependency = dependencyIntent(text, context);
  if (dependency) return dependency;
  const addPolicy = addPolicyIntent(text);
  if (addPolicy) return addPolicy;
  const unwanted = unwantedIntent(text, context);
  if (unwanted) return unwanted;

  const command = text.replace(/\?$/, "").toLowerCase();
  const dates = () => workspaceCalendar(context.today, context.timezone);
  const item = (
    name: string | undefined,
    run: (target: CommandItem) => CommandIntent,
  ) =>
    name && !/^it$/i.test(name)
      ? withName(name, context.items, run)
      : context.selected
        ? run(context.selected)
        : {
            type: "message" as const,
            text: "Select an item or include its name.",
          };
  const patch = (
    name: string | undefined,
    input: Omit<
      Extract<WorkspaceMutation, { type: "UPDATE_ITEM" }>["input"],
      "item_id"
    >,
    // The reply naming the change; "Updated “X”." when there are no plainer words.
    reply: (title: string) => string = (title) => `Updated “${title}”.`,
  ) =>
    item(name, ({ id, title }) =>
      mutate(
        { type: "UPDATE_ITEM", input: { item_id: id, ...input } },
        reply(title),
      ),
    );
  const project = (
    name: string,
    run: (id: string, title: string) => CommandIntent,
  ) =>
    withName(
      name,
      (context.projects ?? []).map(({ id, name }) => ({ id, title: name })),
      ({ id, title }) => run(id, title),
    );

  const workspace = workspaceCommands.find(
    (candidate) => candidate === command,
  );
  if (workspace) return { type: "workspace", command: workspace };
  if (command === "export")
    return { type: "workspace", command: "export workspace" };
  if (/^(?:fit(?: radar| the field)?|zoom out|show everything)$/.test(command))
    return { type: "zoom", band: null };
  if (command === "show this week by day")
    return { type: "zoom", band: "this-week" };
  const zoom = /^zoom(?: in)?(?: into| to)? (.+)$/.exec(command);
  if (zoom) {
    const band = RadarBandSchema.safeParse(zoom[1].replace(/ /g, "-"));
    if (band.success) return { type: "zoom", band: band.data };
    const cell = zoomCellPattern.exec(command);
    const cellBand =
      cell && RadarBandSchema.safeParse(cell[2].replace(/ /g, "-"));
    if (cell && cellBand?.success)
      return project(cell[1], (id, title) => ({
        type: "zoom",
        band: cellBand.data,
        project: { id, title },
      }));
  }

  const lensName = command
    .replace(/^(?:switch(?: lens)? to|lens) /, "")
    .replace(/ lens$/, "");
  const lens = (context.lenses ?? builtInLenses).find(
    ({ id, label }) =>
      id.toLowerCase() === lensName || label.toLowerCase() === lensName,
  );
  if (lens) return { type: "lens", id: lens.id };

  let match: RegExpExecArray | null;
  const marked = /^mark (.+) done$/i.exec(text);
  if (marked)
    return item(marked[1], ({ id, title }) =>
      mutate(
        { type: "SET_STATUS", input: { item_id: id, status: "done" } },
        `Marked “${title}” done.`,
      ),
    );
  if (
    (match =
      /^(?:new|(?:create|make) an?) (?:(report|steer) )?token(?:\?|(?: in ("[^"]+"|[^"].*?))?(?: for (?:my )?(.+))?)$/i.exec(
        text,
      ))
  ) {
    const [, scopeName, projectName, rawLabel] = match;
    const scope = ScopeSchema.parse(scopeName?.toLowerCase() ?? "report");
    // The natural-language qualifier in "for my CI bot that can only
    // report" describes access, not part of the name. Never infer Steer.
    const label =
      scope === "report"
        ? rawLabel?.replace(/\s+that can only report[.?!]?$/i, "").trim()
        : rawLabel;
    const create = (defaultProject?: {
      id: string;
      title: string;
    }): CommandIntent =>
      label
        ? mutate(
            {
              type: "CREATE_TOKEN",
              input: {
                label,
                scope,
                ...(defaultProject && {
                  default_project_id: defaultProject.id,
                }),
              },
            },
            "Token created.",
          )
        : { type: "token-label", scope, project: defaultProject };
    return projectName
      ? project(projectName, (id, title) => create({ id, title }))
      : create();
  }
  if ((match = /^add child (.+?)(?: under (.+))?$/i.exec(text))) {
    const [, title, parent] = match;
    return item(parent, ({ id }) =>
      mutate(
        { type: "ADD_ITEM", input: { title, parent_id: id } },
        `Added “${title}”.`,
      ),
    );
  }
  if ((match = /^add\s+(.+)$/i.exec(text)))
    return addItemIntent(match[1], context);
  if ((match = /^(?:select|find) (.+)$/i.exec(text)))
    return item(match[1], ({ id }) => ({ type: "select", id }));
  if ((match = /^item details(?: (.+))?$/i.exec(text)))
    return item(match[1], ({ id }) => ({ type: "details", id }));

  if (
    // "unblock on <prerequisite>" removes a dependency, handled further down.
    !/^unblock on /i.test(text) &&
    (match =
      /^(done|mark done|reopen|cancel|show|unhide|hide|delete|clear handoff|unblock|unschedule)(?: (?!project )(.+))?$/i.exec(
        text,
      ))
  ) {
    const [, verb, target] = match;
    const action = verb.toLowerCase();
    const [name, reason] =
      action === "reopen"
        ? (target ?? "").split(/(?:^| )because (.+)/i)
        : [target];
    if (
      action === "reopen" &&
      name &&
      !/^it$/i.test(name) &&
      !matchCommandName(name, context.items).length
    )
      return {
        type: "reopen-history",
        name,
        reason: reason || "Reopened by user.",
      };
    return item(name || undefined, ({ id, title }) => {
      const item_id = id;
      if (action === "reopen")
        return mutate(
          {
            type: "REOPEN_ITEM",
            input: { item_id, reason: reason || "Reopened by user." },
          },
          `Reopened “${title}”.`,
        );
      if (action === "done" || action === "mark done" || action === "cancel")
        return mutate(
          {
            type: "SET_STATUS",
            input: {
              item_id,
              status: action === "cancel" ? "cancelled" : "done",
            },
          },
          action === "cancel"
            ? `Marked “${title}” won’t do.`
            : `Marked “${title}” done.`,
        );
      if (action === "clear handoff")
        return mutate(
          { type: "CLEAR_HANDOFF", input: { item_id } },
          `Cleared “${title}”: no input needed.`,
        );
      if (action === "unblock")
        return mutate(
          { type: "UNBLOCK_ITEM", input: { item_id } },
          `Unblocked “${title}”.`,
        );
      if (action === "delete")
        return mutate(
          { type: "DELETE_ITEM", input: { item_id } },
          `Deleted “${title}” and any children.`,
          true,
        );
      const input =
        action === "unschedule"
          ? { scheduled_on: null }
          : { hidden: action === "hide" };
      return mutate(
        { type: "UPDATE_ITEM", input: { item_id, ...input } },
        action === "unschedule"
          ? `Unscheduled “${title}”.`
          : action === "hide"
            ? `Hid “${title}”.`
            : `Showed “${title}”.`,
      );
    });
  }

  const schedule = schedulePattern.exec(text);
  if (schedule) {
    const date = commandDate(schedule[2], dates());
    return date
      ? patch(
          schedule[1],
          { scheduled_on: date },
          (title) =>
            `Moved “${title}” to ${commandDateWords(schedule[2], date, dates())}.`,
        )
      : { type: "message", text: "Enter a valid calendar date." };
  }

  if ((match = /^(raise|lower|deprioritize) (.+)$/i.exec(text))) {
    const [, verb, name] = match;
    return item(name, ({ id, title, priority = priorityLevels.Normal }) => {
      const current = priorityBand(priority);
      const next =
        verb.toLowerCase() === "raise"
          ? current === "Low"
            ? "Normal"
            : "High"
          : verb.toLowerCase() === "lower" && current === "High"
            ? "Normal"
            : "Low";
      if (current === next)
        return {
          type: "message",
          text: `“${title}” is already ${current.toLowerCase()} priority.`,
        };
      return mutate(
        {
          type: "UPDATE_ITEM",
          input: { item_id: id, priority: priorityLevels[next] },
        },
        `Set “${title}” to ${next.toLowerCase()} priority.`,
      );
    });
  }

  if (
    (match =
      /^(?:make (.+?) |(?:set )?priority (?:to )?)?(urgent|high|normal|low|10|[1-9])$/i.exec(
        text,
      ) ??
      /^(?:(?:make |set )?(.+?) (?:to )?)?(urgent|high|normal|low) priority$/i.exec(
        text,
      ) ??
      /^(.+?) priority (urgent|high|normal|low)$/i.exec(text) ??
      /^(.+?) is (urgent)$/i.exec(text)) &&
    (match[1] || !/^\d+$/.test(text)) &&
    !/^(?:rename|note|ask|link|unlink|tags|criteria|unlock) /i.test(text)
  ) {
    const [, name, value] = match;
    const priority = priorities.get(value.toLowerCase()) ?? Number(value);
    return patch(
      name,
      { priority },
      (title) =>
        `Set “${title}” to ${/^\d+$/.test(value) ? `priority ${priority}` : `${value.toLowerCase()} priority`}.`,
    );
  }

  if (
    (match =
      /^(rename(?! project )|note|ask|link|unlink|tags|criteria|unlock) (.+)$/i.exec(
        text,
      ))
  ) {
    const [, verb, value] = match;
    switch (verb.toLowerCase()) {
      case "rename":
        return patch(
          undefined,
          { title: value },
          (title) => `Renamed “${title}” to “${value}”.`,
        );
      case "link": {
        const url = ItemLinkUrlSchema.safeParse(value);
        return url.success
          ? patch(
              undefined,
              { links: [{ url: url.data }] },
              (title) => `Added a link to “${title}”.`,
            )
          : { type: "message", text: url.error.issues[0].message };
      }
      case "unlink":
        return patch(
          undefined,
          { remove_link: value },
          (title) => `Removed a link from “${title}”.`,
        );
      case "tags":
        return patch(undefined, {
          tags:
            value.toLowerCase() === "clear"
              ? []
              : value
                  .split(",")
                  .map((part) => part.trim())
                  .filter(Boolean),
        });
      case "criteria":
        return patch(undefined, {
          acceptance:
            value.toLowerCase() === "clear"
              ? []
              : value.split("|").map((part) => part.trim()),
        });
      case "unlock": {
        const field = LockableFieldSchema.safeParse(
          value.toLowerCase().replace(/ /g, "_"),
        );
        return field.success
          ? patch(undefined, { unlock: field.data })
          : {
              type: "message",
              text: "Unlock priority, scheduled_on, sort_key, layout_pos, or acceptance.",
            };
      }
      case "note":
        return item(undefined, ({ id, title }) =>
          mutate(
            {
              type: "SET_NOTE",
              input: {
                item_id: id,
                note: value.toLowerCase() === "clear" ? null : value,
              },
            },
            `Updated the note on “${title}”.`,
          ),
        );
      case "ask":
        return item(undefined, ({ id, title }) =>
          mutate(
            { type: "FLAG_HANDOFF", input: { item_id: id, note: value } },
            `Marked “${title}” as needing my input.`,
          ),
        );
    }
  }

  if (command === "flexible")
    return patch(
      undefined,
      { time_type: "flexible", time_at: null },
      (title) => `Made “${title}” flexible.`,
    );
  if ((match = timePattern.exec(text))) {
    const [, kind, day, time] = match;
    const date = commandDate(day, dates());
    return date
      ? item(undefined, ({ id, title }) => ({
          type: "time",
          id,
          title,
          kind: kind.toLowerCase() === "fixed" ? "fixed" : "deadline",
          date,
          time,
        }))
      : { type: "message", text: "Enter a valid calendar date." };
  }
  if ((match = /^(block|unblock) on (.+)$/i.exec(text))) {
    const [, action, name] = match;
    return item(undefined, ({ id, title }) =>
      withName(name, context.items, (blocker) =>
        mutate(
          {
            type: "SET_DEPENDENCY",
            input: {
              item_id: id,
              blocked_by_id: blocker.id,
              action: action.toLowerCase() === "block" ? "add" : "remove",
            },
          },
          `Updated dependencies for “${title}”.`,
        ),
      ),
    );
  }

  if ((match = /^(?:set )?timezone (.+)$/i.exec(text)))
    return mutate(
      { type: "SET_TIMEZONE", input: { timezone: match[1] } },
      `Workspace timezone set to ${match[1]}.`,
    );
  if ((match = /^new project (.+)$/i.exec(text)))
    return mutate(
      { type: "CREATE_PROJECT", input: { name: match[1] } },
      `Created project “${match[1]}”.`,
    );
  const placement = projectPlacementIntent(text, context);
  if (placement) return placement;
  // Shorthand only claims an exact, known project suffix. Longer requests
  // (e.g. “move X to Today and add a note”) still go to the assistant.
  const explicitMove = /^(?:move (?:(.+) )?to project|project) (.+)$/i.exec(
    text,
  );
  const destinationProject =
    !explicitMove && command.startsWith("move ")
      ? context.projects
          ?.filter(({ name }) =>
            text.toLowerCase().endsWith(" to " + name.toLowerCase()),
          )
          .sort((a, b) => b.name.length - a.name.length)[0]
      : undefined;
  if (explicitMove || destinationProject) {
    const name = explicitMove?.[2] ?? destinationProject!.name;
    const target = explicitMove
      ? explicitMove[1]
      : text.slice(5, -(" to " + name).length).trim() || undefined;
    return project(name, (id, destination) =>
      item(target, (source) => {
        if (source.parent_id)
          return {
            type: "message",
            text: "Sub-items inherit their parent’s project. Move the parent instead.",
          };
        if (source.project_id === id)
          return {
            type: "message",
            text: `“${source.title}” is already in ${destination}.`,
          };
        return mutate(
          { type: "UPDATE_ITEM", input: { item_id: source.id, project: id } },
          `Moved “${source.title}” to ${destination}.`,
        );
      }),
    );
  }
  if ((match = /^(hide|show|delete) project (.+)$/i.exec(text))) {
    const [, verb, name] = match;
    const action = verb.toLowerCase();
    return project(name, (id, title) =>
      action === "delete"
        ? mutate(
            { type: "DELETE_PROJECT", input: { project_id: id } },
            `Deleted project “${title}”.`,
            true,
          )
        : mutate(
            {
              type: "UPDATE_PROJECT",
              project_id: id,
              input: { hidden: action === "hide" ? 1 : 0 },
            },
            `${action === "hide" ? "Hid" : "Showed"} project “${title}”.`,
          ),
    );
  }
  if ((match = /^rename project (.+?) to (.+)$/i.exec(text))) {
    const [, name, next] = match;
    return project(name, (id, title) =>
      mutate(
        { type: "UPDATE_PROJECT", project_id: id, input: { name: next } },
        `Renamed “${title}” to “${next}”.`,
      ),
    );
  }
  if ((match = /^colou?r project (.+?) (#[0-9a-f]{6}|clear)$/i.exec(text))) {
    const [, name, color] = match;
    return project(name, (id, title) =>
      mutate(
        {
          type: "UPDATE_PROJECT",
          project_id: id,
          input: { color: color.toLowerCase() === "clear" ? null : color },
        },
        `Updated project “${title}”.`,
      ),
    );
  }
  if ((match = /^move project (.+?) (up|down)$/i.exec(text))) {
    const [, name, direction] = match;
    return project(name, (id, title) =>
      mutate(
        {
          type: "MOVE_PROJECT",
          input: {
            project_id: id,
            direction: direction.toLowerCase() === "up" ? "up" : "down",
          },
        },
        `Moved project “${title}”.`,
      ),
    );
  }
  if ((match = /^revoke (token|app) (.+)$/i.exec(text)))
    return {
      type: "revoke",
      kind: match[1].toLowerCase() === "token" ? "token" : "app",
      name: match[2],
    };

  const prefill = radarPrefillIntent(text, context);
  if (prefill) return prefill;
  if (selectedHandoff) return answer(selectedHandoff, text);
  return { type: "unknown" };
}
