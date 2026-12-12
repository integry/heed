import type { RadarBand } from "@heedwork/core";

/**
 * Typed commands that only change what the screen shows. They run in the
 * browser with no model call and no chat exchange; anything else, including
 * every command that changes work, goes on to the command interpreter.
 */
export type ViewCommand =
  | { type: "size"; large: boolean }
  | { type: "zoom"; band: RadarBand | null }
  | { type: "open"; query: string }
  | { type: "history" }
  | { type: "hidden" }
  | { type: "settings" }
  | { type: "guidance" }
  | { type: "review" }
  | { type: "reply"; agent: string }
  | { type: "close" };

/** The view commands, as documented in the architecture spec (2.0). */
export const VIEW_COMMANDS = [
  "larger view",
  "normal view",
  "zoom into today",
  "zoom out",
  "reset view",
  "open <item>",
  "show history",
  "show hidden",
  "settings",
  "guidance",
  "review rolled over",
  "reply to <agent>",
  "close",
] as const;

const bands: Record<string, RadarBand> = {
  today: "today",
  "this week": "this-week",
  "this-week": "this-week",
  later: "later",
  backlog: "backlog",
};

export function parseViewCommand(raw: string): ViewCommand | null {
  const text = raw
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
  if (!text) return null;
  if (text === "larger view" || text === "normal view")
    return { type: "size", large: text === "larger view" };
  const zoom = /^(?:zoom|focus)(?: in)?(?: into| to| on)? (?:the )?(.+)$/.exec(
    text,
  );
  if (zoom && bands[zoom[1]]) return { type: "zoom", band: bands[zoom[1]] };
  if (
    /^(?:zoom out|reset(?: the)? (?:view|radar|zoom)|reset|fit(?: radar| the field)?|show everything|whole radar)$/.test(
      text,
    )
  )
    return { type: "zoom", band: null };
  if (/^(?:show |open )?history$/.test(text)) return { type: "history" };
  if (/^(?:show |open )?(?:hidden|hidden items)$/.test(text))
    return { type: "hidden" };
  if (/^(?:show |open )?settings$/.test(text)) return { type: "settings" };
  if (/^(?:show |open |edit )?guidance$/.test(text))
    return { type: "guidance" };
  if (/^(?:review(?: rolled[ -]over)?|review rollovers?)$/.test(text))
    return { type: "review" };
  if (/^(?:close|close (?:it|this|card|the card|dialog|panel))$/.test(text))
    return { type: "close" };
  const reply = /^reply to (.+)$/.exec(text);
  if (reply) return { type: "reply", agent: reply[1] };
  // Matched on the raw line so the query keeps its case, but the verb is
  // case-insensitive like every other view command: phones capitalise the
  // first letter and speech transcribes "Open …".
  const open = /^(?:open|show me) (.+)$/i.exec(raw.trim().replace(/\s+/g, " "));
  if (open && !/^chat$/i.test(open[1]))
    return { type: "open", query: open[1].replace(/^"(.+)"$/, "$1") };
  return null;
}

interface Titled {
  id: string;
  title: string;
  short_title?: string | null;
  status?: string;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

/**
 * The item an "open <item>" names: its title or short title, exactly, as a
 * prefix, as a substring, or with every typed word starting a word of the
 * title, in that order of preference. Open items win ties, then the shorter
 * title. Nothing when no title is close.
 */
export function matchItem<T extends Titled>(
  query: string,
  items: Iterable<T>,
): T | undefined {
  const wanted = query.trim().toLowerCase().replace(/^the /, "");
  const tokens = words(wanted);
  if (!tokens.length) return undefined;
  let best: { item: T; score: number } | undefined;
  for (const item of items) {
    let score = 0;
    for (const name of [item.title, item.short_title]) {
      if (!name) continue;
      const lower = name.toLowerCase();
      const titleWords = words(lower);
      const value =
        lower === wanted
          ? 4
          : lower.startsWith(wanted)
            ? 3
            : lower.includes(wanted)
              ? 2
              : tokens.every((token) =>
                    titleWords.some((word) => word.startsWith(token)),
                  )
                ? 1
                : 0;
      score = Math.max(score, value);
    }
    if (!score) continue;
    // Unfinished work (queued, active, blocked) beats a done or cancelled
    // duplicate, the same rule as the agents menu's isOpen.
    const open = item.status !== "done" && item.status !== "cancelled";
    const ranked = score * 2 + (open ? 1 : 0);
    if (
      !best ||
      ranked > best.score ||
      (ranked === best.score && item.title.length < best.item.title.length)
    )
      best = { item, score: ranked };
  }
  return best?.item;
}
