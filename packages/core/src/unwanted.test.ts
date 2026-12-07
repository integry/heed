import { describe, expect, it } from "vitest";
import { interpretCommand, type CommandContext } from "./interpret-command.js";
import {
  cleanRuleProposal,
  exactUnwantedMatch,
  normaliseUnwantedTitle,
  readUnwantedMark,
  strongestVerdict,
  unwantedDecision,
  unwantedRulesSentence,
} from "./unwanted.js";

const item = { id: "car", title: "Fahrzeugrecherche dokumentieren" };
const context: CommandContext = {
  items: [item],
  today: Date.parse("2026-12-07T12:00:00Z"),
  timezone: "Europe/Berlin",
  unwantedRules: [
    { id: "r1", text: "Vehicle research write-ups" },
    { id: "r2", text: "Marketing newsletters" },
  ],
};

describe("not-wanted phrases", () => {
  it.each([
    ["don't add vehicle research stuff again", "Vehicle research stuff"],
    ["Don’t add vehicle research stuff anymore.", "Vehicle research stuff"],
    ["do not add newsletter drafts", "Newsletter drafts"],
    ["stop adding SEO audits", "SEO audits"],
    ["never add any crypto price checks again", "Crypto price checks"],
    ["no more standup summaries", "Standup summaries"],
  ])("“%s” adds a rule", (text, rule) => {
    expect(interpretCommand(text, context)).toEqual({
      type: "mutate",
      mutation: { type: "ADD_UNWANTED_RULE", input: { text: rule } },
      text: `Agents won’t add items like “${rule}”.`,
    });
  });

  it.each([
    "never add things like this",
    "don't add things like this again",
    "stop adding stuff like this",
    "don't add this again",
  ])("“%s” deletes the selected item and teaches a rule", (text) => {
    expect(interpretCommand(text, { ...context, selected: item })).toEqual({
      type: "teach-unwanted",
      id: item.id,
      title: item.title,
    });
    expect(interpretCommand(text, context)).toEqual({
      type: "message",
      text: "Select the item you don’t want, then say it again.",
    });
  });

  it.each([
    "show not-wanted rules",
    "list the unwanted rules",
    "what are my not wanted rules?",
  ])("“%s” lists the rules", (text) => {
    expect(interpretCommand(text, context)).toEqual({
      type: "workspace",
      command: "not wanted rules",
    });
  });

  it("removes a rule by part of its text", () => {
    expect(
      interpretCommand("remove the not-wanted rule about vehicle", context),
    ).toEqual({
      type: "mutate",
      mutation: { type: "REMOVE_UNWANTED_RULE", input: { rule_id: "r1" } },
      text: "Removed the not-wanted rule “Vehicle research write-ups”.",
    });
    expect(interpretCommand("delete unwanted rule gardening", context)).toEqual(
      { type: "message", text: "No match for “gardening”." },
    );
  });

  it("leaves ordinary adds alone", () => {
    expect(interpretCommand("add vehicle research", context)).toMatchObject({
      type: "mutate",
      mutation: { type: "ADD_ITEM" },
    });
  });
});

describe("rule matching", () => {
  const rules = [
    {
      id: "r1",
      text: "Vehicle research",
      example_title: "Fahrzeugrecherche dokumentieren",
      external_key: null,
    },
    {
      id: "r2",
      text: "Bots",
      example_title: null,
      external_key: "repo#bot",
    },
  ];

  it("matches normalised titles and exact external keys", () => {
    expect(
      normaliseUnwantedTitle("  Fahrzeug-Recherche: DOKUMENTIEREN! "),
    ).toBe("fahrzeug recherche dokumentieren");
    expect(normaliseUnwantedTitle("Café")).toBe("cafe");
    expect(
      exactUnwantedMatch(rules, { title: "fahrzeugrecherche dokumentieren." }),
    ).toMatchObject({ id: "r1" });
    expect(
      exactUnwantedMatch(rules, { title: "Other", external_key: "repo#bot" }),
    ).toMatchObject({ id: "r2" });
    expect(
      exactUnwantedMatch(rules, { title: "Other", external_key: "repo#bo" }),
    ).toBeUndefined();
  });

  it("decides on the highest known probability", () => {
    expect(unwantedDecision(0.8)).toBe("refuse");
    expect(unwantedDecision(0.79)).toBe("mark");
    expect(unwantedDecision(0.5)).toBe("mark");
    expect(unwantedDecision(0.49)).toBe("add");
    expect(
      strongestVerdict(
        [
          { rule_id: "r1", probability: 0.3 },
          { rule_id: "unknown", probability: 0.99 },
          { rule_id: "r2", probability: 0.6 },
        ],
        new Set(["r1", "r2"]),
      ),
    ).toEqual({ rule_id: "r2", probability: 0.6 });
  });

  it("bounds the sentence agents read", () => {
    expect(unwantedRulesSentence([])).toBe("");
    const many = Array.from({ length: 23 }, (_, index) => ({
      text: `Rule ${index}`,
    }));
    const sentence = unwantedRulesSentence(many);
    expect(sentence).toMatch(
      /^The user does not want items like these; never add them:\n- Rule 0\n/,
    );
    expect(sentence).toMatch(/- Rule 19\n\(and 3 more\)$/);
  });

  it("reads markers and cleans proposals", () => {
    expect(readUnwantedMark('{"rule_id":"r1","text":"Bots"}')).toEqual({
      rule_id: "r1",
      text: "Bots",
    });
    expect(readUnwantedMark("not json")).toBeNull();
    expect(readUnwantedMark(null)).toBeNull();
    expect(cleanRuleProposal('Rule: "Vehicle research write-ups."\n')).toBe(
      "Vehicle research write-ups",
    );
    expect(cleanRuleProposal("  \n ")).toBeUndefined();
    expect([...cleanRuleProposal("x".repeat(300))!]).toHaveLength(200);
  });
});
