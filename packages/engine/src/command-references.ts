import {
  COMMAND_SUGGESTION_LIMIT,
  sameReply,
  SUGGESTION_TEXT_LIMIT,
} from "@heedwork/core";
import type { CommandSuggestion } from "@heedwork/core";

/** An open item as a command reply may name it. */
export interface ItemName {
  id: string;
  title: string;
  short_title?: string | null;
  project: string;
}

/** Shorter names would match ordinary words in a reply. */
const MIN_NAME_LENGTH = 3;

/**
 * The name the radar and lists show for each item: its short title, with the
 * project in brackets when another open item shows the same name.
 */
export function displayNames(items: readonly ItemName[]) {
  const shown = (item: ItemName) => item.short_title?.trim() || item.title;
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = shown(item).toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(
    items.map((item) => {
      const name = shown(item);
      return [
        item.id,
        (counts.get(name.toLowerCase()) ?? 0) > 1
          ? `${name} (${item.project})`
          : name,
      ] as const;
    }),
  );
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrites the items a reply names by full title to their short names, and
 * lists the items it names, in the order it names them. A name already in
 * its short form counts too, when only one item shows it.
 */
export function shortenReferences(
  text: string,
  items: readonly ItemName[],
): { text: string; ids: string[] } {
  const names = displayNames(items);
  const candidates: { id: string; pattern: string; name: string }[] = [];
  const shortOwners = new Map<string, string[]>();
  for (const item of items) {
    const name = names.get(item.id)!;
    const short = item.short_title?.trim();
    if (short) {
      const owners = shortOwners.get(short.toLowerCase()) ?? [];
      owners.push(item.id);
      shortOwners.set(short.toLowerCase(), owners);
    }
    for (const pattern of new Set([item.title.trim(), name]))
      if (pattern.length >= MIN_NAME_LENGTH)
        candidates.push({ id: item.id, pattern, name });
  }
  for (const [short, owners] of shortOwners) {
    if (owners.length !== 1) continue;
    const id = owners[0];
    if (short.length >= MIN_NAME_LENGTH)
      candidates.push({ id, pattern: short, name: names.get(id)! });
  }
  // The longest names first, so a title is never read as a shorter one.
  candidates.sort((a, b) => b.pattern.length - a.pattern.length);
  const found: { start: number; end: number; id: string; name: string }[] = [];
  for (const { id, pattern, name } of candidates) {
    const expression = new RegExp(
      `(?<![\\p{L}\\p{N}])${escape(pattern)}(?![\\p{L}\\p{N}])`,
      "giu",
    );
    for (const match of text.matchAll(expression)) {
      const start = match.index;
      const end = start + match[0].length;
      if (found.some((other) => start < other.end && other.start < end))
        continue;
      // A name the reply already gives its project keeps the project once.
      const bracket = name.endsWith(")") ? name.slice(name.indexOf(" (")) : "";
      const replacement =
        bracket &&
        text.slice(end).toLowerCase().startsWith(bracket.toLowerCase())
          ? name.slice(0, -bracket.length)
          : name;
      found.push({ start, end, id, name: replacement });
    }
  }
  found.sort((a, b) => a.start - b.start);
  let result = "";
  let at = 0;
  for (const { start, end, name } of found) {
    result += text.slice(at, start) + name;
    at = end;
  }
  result += text.slice(at);
  return { text: result, ids: [...new Set(found.map(({ id }) => id))] };
}

/** Whether the request asks for tomorrow's plan, as the quick prompt does. */
export function isPlanTomorrow(request: string) {
  return /^\s*plan\s+(for\s+)?tomorrow\b/i.test(request);
}

export const SCHEDULE_PROPOSAL_LABEL = "Schedule these for tomorrow";

function listNames(names: readonly string[]) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * The replies for a plan: first, always, one that schedules exactly the
 * proposed items for tomorrow, then the model's other options, such as a
 * smaller set. A model option that schedules the same items is the first
 * one in other words and is dropped.
 */
export function planReplies(
  proposed: readonly string[],
  items: readonly ItemName[],
  suggestions: readonly CommandSuggestion[],
): CommandSuggestion[] {
  if (!proposed.length) return [...suggestions];
  const names = displayNames(items);
  const text = `schedule ${listNames(proposed.map((id) => names.get(id)!))} for tomorrow`;
  if (text.length > SUGGESTION_TEXT_LIMIT) return [...suggestions];
  const primary = { label: SCHEDULE_PROPOSAL_LABEL, text };
  const wanted = [...proposed].sort().join(" ");
  const rest = suggestions.filter(
    (option) =>
      !sameReply(option.label, primary.label) &&
      !sameReply(option.text, primary.text) &&
      shortenReferences(option.text, items).ids.sort().join(" ") !== wanted,
  );
  return [primary, ...rest].slice(0, COMMAND_SUGGESTION_LIMIT);
}

/** The candidate IDs are display hints, not operations. Only open items count.
 * Older providers may name the items or supply just the projects as choices.
 */
export function clarificationTargets(
  items: readonly ItemName[],
  request: string,
  question: string,
  options: string[] = [],
  ids: string[] = [],
) {
  const byId = new Map(items.map((item) => [item.id, item]));
  const targets = new Set(ids.filter((id) => byId.has(id)));
  if (targets.size) return [...targets];

  const text = [question, ...options].join("\n").toLowerCase();
  const named = shortenReferences(text, items);
  for (const id of named.ids) {
    const match = byId.get(id)!;
    targets.add(id);
    // A bare "Which Review?" identifies both reviews, not just the first.
    if (text.includes("(" + match.project.toLowerCase() + ")")) continue;
    for (const item of items) {
      if (item.title.toLowerCase() === match.title.toLowerCase())
        targets.add(item.id);
    }
  }
  if (targets.size || options.length < 2) return [...targets];

  // "snooze client repo" + Goforex / Trading Game / Both: infer only
  // a repeated name matching the request in multiple offered projects.
  const choices = new Set(options.map((option) => option.toLowerCase()));
  const groups = new Map<string, ItemName[]>();
  for (const item of items) {
    if (!choices.has(item.project.toLowerCase())) continue;
    const name = (item.short_title?.trim() || item.title).toLowerCase();
    const prefix = name.match(/[\p{L}\p{N}]+/gu)?.slice(0, 2);
    if (
      !prefix ||
      prefix.length < 2 ||
      !request.toLowerCase().includes(prefix.join(" "))
    )
      continue;
    const group = groups.get(name) ?? [];
    group.push(item);
    groups.set(name, group);
  }
  for (const group of groups.values()) {
    if (new Set(group.map((item) => item.project)).size > 1)
      for (const item of group) targets.add(item.id);
  }
  return [...targets];
}
