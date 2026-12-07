import { afterEach, expect, it, vi } from "vitest";
import { MAX_UNWANTED_RULES } from "@heedwork/core";
import type { UnwantedCheckRequest } from "@heedwork/core";
import {
  anthropicMaxTokens,
  anthropicUnwantedChecker,
  DEFAULT_JEV_MODEL,
  envUnwantedCheck,
  jevUnwantedChecker,
  OPENROUTER_DECISIONS_URL,
  parseVerdictJson,
  unwantedCheckMode,
} from "./unwanted-providers";
import { unwantedCheckCallback } from "./unwanted-check";
import { noUsage } from "./seams";

const request: UnwantedCheckRequest = {
  item: {
    title: "Fahrzeugrecherche dokumentieren",
    note: null,
    project: "Garage",
    parent_title: null,
  },
  rules: [
    { id: "9f2c41ab07d35e18", text: "Vehicle research write-ups" },
    { id: "4be8a0c95f1d2763", text: "Marketing newsletters" },
  ],
};

/** A workspace at the rule cap, with IDs shaped like the stored ones. */
const fullRequest: UnwantedCheckRequest = {
  item: request.item,
  rules: Array.from({ length: MAX_UNWANTED_RULES }, (_, index) => ({
    id: index.toString(16).padStart(16, "a"),
    text: `Kind of item number ${index + 1} the user does not want`,
  })),
};

const signal = () => new AbortController().signal;

afterEach(() => {
  vi.restoreAllMocks();
});

function mockFetch(body: unknown, status = 200) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json(body, { status }));
}

it("asks Jev one noul question per rule through OpenRouter's Decisions API", async () => {
  const fetch = mockFetch({
    model: DEFAULT_JEV_MODEL,
    answers: {
      rule_1: { type: "noul", noul: 0.93, confidence: 0.9 },
      rule_2: { type: "refusal" },
    },
    usage: { input_tokens: 120, output_tokens: 0, cost: 0.00001 },
  });
  const checker = jevUnwantedChecker({ apiKey: "or-key" });
  expect(checker.model).toBe("typesafe/jev-1.14");
  const result = await checker.check(request, signal());
  expect(result).toEqual({
    verdicts: [{ rule_id: "9f2c41ab07d35e18", probability: 0.93 }],
    inputTokens: 120,
  });
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe(OPENROUTER_DECISIONS_URL);
  expect(new Headers(init!.headers).get("Authorization")).toBe("Bearer or-key");
  const body = JSON.parse(init!.body as string);
  expect(body).toMatchObject({
    model: "typesafe/jev-1.14",
    state: {
      item: request.item,
      not_wanted_rules: {
        rule_1: "Vehicle research write-ups",
        rule_2: "Marketing newsletters",
      },
    },
    questions: {
      rule_1: { type: "noul", instructions: expect.stringContaining("rule_1") },
      rule_2: { type: "noul", instructions: expect.stringContaining("rule_2") },
    },
  });
});

it("rejects Jev errors and malformed answers", async () => {
  const checker = jevUnwantedChecker({ apiKey: "or-key" });
  mockFetch({ error: "nope" }, 502);
  await expect(checker.check(request, signal())).rejects.toThrow("502");
  vi.restoreAllMocks();
  mockFetch({ answers: { rule_1: { type: "noul", noul: 3 } } });
  await expect(checker.check(request, signal())).rejects.toThrow();
  vi.restoreAllMocks();
  // A reply without every question leaves rules unchecked.
  mockFetch({ answers: { rule_1: { type: "noul", noul: 0.1 } } });
  await expect(checker.check(request, signal())).rejects.toThrow("unanswered");
});

it("asks Jev about every rule at the rule cap", async () => {
  const fetch = mockFetch({
    answers: Object.fromEntries(
      fullRequest.rules.map((_, index) => [
        `rule_${index + 1}`,
        { type: "noul", noul: index === 49 ? 0.9 : 0.1 },
      ]),
    ),
  });
  const { verdicts } = await jevUnwantedChecker({ apiKey: "k" }).check(
    fullRequest,
    signal(),
  );
  expect(verdicts).toHaveLength(MAX_UNWANTED_RULES);
  expect(verdicts[49]).toEqual({
    rule_id: fullRequest.rules[49].id,
    probability: 0.9,
  });
  const body = JSON.parse(fetch.mock.calls[0][1]!.body as string);
  expect(Object.keys(body.questions)).toHaveLength(MAX_UNWANTED_RULES);
});

it("parses strict JSON verdicts from the Anthropic command model", async () => {
  const fetch = mockFetch({
    content: [
      {
        type: "text",
        text: '```json\n{"verdicts":[{"rule_id":"r1","probability":0.85},{"rule_id":"r2","probability":0.05}]}\n```',
      },
    ],
    usage: { input_tokens: 300, output_tokens: 30 },
  });
  const checker = anthropicUnwantedChecker({
    apiKey: "sk-test",
    model: "claude-haiku-5-5",
  });
  expect(await checker.check(request, signal())).toEqual({
    verdicts: [
      { rule_id: "9f2c41ab07d35e18", probability: 0.85 },
      { rule_id: "4be8a0c95f1d2763", probability: 0.05 },
    ],
    inputTokens: 300,
  });
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("https://api.anthropic.com/v1/messages");
  const body = JSON.parse(init!.body as string);
  expect(body).toMatchObject({
    model: "claude-haiku-5-5",
    max_tokens: anthropicMaxTokens(2),
  });
  expect(body.system).toContain("strict JSON");
  expect(JSON.parse(body.messages[0].content)).toEqual({
    item: request.item,
    rules: [
      { rule_id: "r1", text: "Vehicle research write-ups" },
      { rule_id: "r2", text: "Marketing newsletters" },
    ],
  });

  vi.restoreAllMocks();
  // A reply missing a rule, or cut off at the token limit, is not a verdict.
  mockFetch({
    content: [
      {
        type: "text",
        text: '{"verdicts":[{"rule_id":"r1","probability":0.1}]}',
      },
    ],
  });
  await expect(checker.check(request, signal())).rejects.toThrow("unanswered");
  vi.restoreAllMocks();
  mockFetch({
    content: [{ type: "text", text: '{"verdicts":[{"rule_id":"r1","prob' }],
    stop_reason: "max_tokens",
  });
  await expect(checker.check(request, signal())).rejects.toThrow("cut short");

  expect(parseVerdictJson('[{"rule_id":"r1","probability":0.4}]')).toEqual([
    { rule_id: "r1", probability: 0.4 },
  ]);
  expect(() => parseVerdictJson("The item is probably fine.")).toThrow();
  expect(() =>
    parseVerdictJson('{"verdicts":[{"rule_id":"r1","probability":"high"}]}'),
  ).toThrow();
});

it("sizes the Anthropic reply for every rule at the rule cap", async () => {
  const entries = fullRequest.rules.map((_, index) => ({
    rule_id: `r${index + 1}`,
    probability: index === 49 ? 0.92 : 0.03,
  }));
  const reply = `\`\`\`json\n${JSON.stringify({ verdicts: entries }, null, 2)}\n\`\`\``;
  const fetch = mockFetch({
    content: [{ type: "text", text: reply }],
    stop_reason: "end_turn",
  });
  const { verdicts } = await anthropicUnwantedChecker({
    apiKey: "k",
    model: "claude-haiku-5-5",
  }).check(fullRequest, signal());
  expect(verdicts).toHaveLength(MAX_UNWANTED_RULES);
  expect(verdicts[49]).toEqual({
    rule_id: fullRequest.rules[49].id,
    probability: 0.92,
  });
  const body = JSON.parse(fetch.mock.calls[0][1]!.body as string);
  expect(body.max_tokens).toBe(anthropicMaxTokens(MAX_UNWANTED_RULES));
  // Even a pretty-printed reply fits: about four characters per token.
  expect(body.max_tokens).toBeGreaterThan(reply.length / 4);
  expect(JSON.parse(body.messages[0].content).rules).toHaveLength(
    MAX_UNWANTED_RULES,
  );
});

it("fails open on malformed model output, errors and missing providers", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const app = (checker?: ReturnType<typeof jevUnwantedChecker>) => ({
    unwanted: { checker: () => checker },
    usage: noUsage,
    ctx: { waitUntil() {} } as unknown as ExecutionContext,
  });
  mockFetch({ content: [{ type: "text", text: "Not JSON" }] });
  const malformed = unwantedCheckCallback(
    app(anthropicUnwantedChecker({ apiKey: "k", model: "m" })),
    "default",
  );
  expect(await malformed!(request)).toBeNull();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
  const offline = unwantedCheckCallback(
    app(jevUnwantedChecker({ apiKey: "k" })),
    "default",
  );
  expect(await offline!(request)).toBeNull();
  expect(await unwantedCheckCallback(app(), "default")!(request)).toBeNull();
  expect(
    unwantedCheckCallback({ ...app(), unwanted: undefined }, "default"),
  ).toBeUndefined();
  expect(warn).toHaveBeenCalled();
});

it("selects jev with an OpenRouter key, then anthropic, then off", () => {
  const anthropic = {
    ANTHROPIC_API_KEY: "sk",
    ANTHROPIC_COMMAND_MODEL: "claude-haiku-5-5",
  };
  expect(unwantedCheckMode({})).toBe("off");
  expect(unwantedCheckMode(anthropic)).toBe("anthropic");
  expect(unwantedCheckMode({ ...anthropic, OPENROUTER_API_KEY: "or" })).toBe(
    "jev",
  );
  expect(
    unwantedCheckMode({
      ...anthropic,
      OPENROUTER_API_KEY: "or",
      UNWANTED_CHECK: "anthropic",
    }),
  ).toBe("anthropic");
  expect(
    unwantedCheckMode({ OPENROUTER_API_KEY: "or", UNWANTED_CHECK: "off" }),
  ).toBe("off");
  expect(unwantedCheckMode({ UNWANTED_CHECK: "jev" })).toBe("off");
  expect(
    envUnwantedCheck({
      OPENROUTER_API_KEY: "or",
      UNWANTED_CHECK_MODEL: "~typesafe/jev-latest",
    }).checker("default"),
  ).toMatchObject({ model: "~typesafe/jev-latest" });
  expect(envUnwantedCheck(anthropic).checker("default")).toMatchObject({
    model: "claude-haiku-5-5",
  });
  expect(envUnwantedCheck({}).checker("default")).toBeUndefined();
});
