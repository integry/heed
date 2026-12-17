import { expect, it } from "vitest";
import { matchConnectionName } from "./interpret-command.js";
import { addPolicySentence } from "./suggestions.js";

const connections = [
  { id: "t1", title: "deploy-bot" },
  { id: "t2", title: "Codex" },
  { id: "t3", title: "claude_code" },
];

it("finds a connection by label, ignoring separators", () => {
  expect(matchConnectionName("codex", connections)).toEqual([connections[1]]);
  expect(matchConnectionName("the deploy bot", connections)).toEqual([
    connections[0],
  ]);
  expect(matchConnectionName("Claude Code", connections)).toEqual([
    connections[2],
  ]);
  expect(matchConnectionName("ChatGPT", connections)).toEqual([]);
});

it("states each policy in one sentence", () => {
  for (const policy of ["free", "suggest", "ignore"] as const)
    expect(addPolicySentence(policy).split(". ").length).toBeLessThanOrEqual(2);
  expect(addPolicySentence("free")).toBe(
    "Adding items: you may add new items directly.",
  );
});
