import { render, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { goal, project } from "./workspace-fixtures";
import { fitHeadline, headlineParts, NeedsHeadline } from "./NeedsHeadline";

const review = {
  ...goal,
  agent_name: "Codex",
  handoff: 1 as const,
  short_title: "Choose a payment provider",
};
const question = { ...review, handoff_note: "Stripe or Paddle for Goforex?" };
const quiet = {
  ...goal,
  agent_name: "ChatGPT",
  short_title: "Client repo & builds",
};
const projects = new Map([
  ["inbox", { ...project, name: "Goforex" }],
  ["tg", { ...project, id: "tg", name: "Trading Game" }],
]);
const text = (needs: (typeof goal)[], max = Infinity) =>
  fitHeadline(headlineParts(needs, projects), (s) => s.length <= max);

it("uses the question, short review title, or quiet agent, preferring the short title", () => {
  expect(text([question])).toBe("Codex asks: Stripe or Paddle for Goforex?");
  expect(text([{ ...question, handoff_note: " ? " }])).toBe(
    "Codex has a question about Choose a payment provider.",
  );
  expect(text([review])).toBe(
    "Codex is waiting for your review of Choose a payment provider.",
  );
  expect(text([{ ...review, short_title: null }])).toBe(
    `Codex is waiting for your review of ${goal.title}.`,
  );
  expect(text([quiet])).toBe("ChatGPT went quiet on Client repo & builds.");
});

it("names an unshortened first task on a heavy day", () => {
  const first = {
    ...question,
    short_title: null,
    title: "Confirm Heed 0.5 release date",
  };
  expect(text([first, review, quiet, question, review])).toBe(
    "Codex asks about Confirm Heed 0.5 release date, and 4 more need you.",
  );
  expect(text([{ ...first, handoff_note: "?" }])).toBe(
    "Codex has a question about Confirm Heed 0.5 release date.",
  );
});

it("groups exactly two matching reasons when both titles or projects fit", () => {
  const second = { ...quiet, project_id: "tg" };
  expect(text([quiet, second])).toBe(
    "ChatGPT went quiet on Client repo & builds, in Goforex and Trading Game.",
  );
  expect(text([quiet, { ...second, short_title: "Test iOS app" }])).toBe(
    "ChatGPT went quiet on Client repo & builds and Test iOS app.",
  );
  expect(text([quiet, second], 65)).toBe(
    "ChatGPT went quiet on Client repo & builds, and 1 more needs you.",
  );
  expect(text([question, review])).toBe(
    "Codex asks about Choose a payment provider, and 1 more needs you.",
  );
  expect(text([quiet, { ...second, agent_name: "Codex" }])).toContain(
    "1 more needs you.",
  );
  expect(text([quiet, second, quiet])).toContain("2 more need you.");
});

it("fits a long question and six mixed needs into two lines without losing the count", () => {
  const long = text(
    [{ ...question, handoff_note: "Question ".repeat(200) }],
    2 * 25,
  );
  expect(long.length).toBeLessThanOrEqual(50);
  expect(long).toMatch(/^Codex asks: Question .*…$/);
  const six = [question, review, quiet, question, review, quiet];
  expect(text(six)).toBe(
    "Codex asks about Choose a payment provider, and 5 more need you.",
  );
  expect(text(six, 2 * 25)).toMatch(
    /^Codex asks about Choose.*…, and 5 more need you\.$/,
  );
  expect(
    text(
      [{ ...question, agent_name: "Huge".repeat(150) }, ...six.slice(1)],
      50,
    ),
  ).toMatch(/…, and 5 more need you\.$/);
});

it("opens the first row and counts nested needs in list order", () => {
  const open = vi.fn();
  const view = render(
    <NeedsHeadline
      projects={projects}
      open={open}
      rows={[
        {
          item: { ...quiet, id: "first" },
          children: [{ item: review, children: [] }],
        },
      ]}
    />,
  );
  fireEvent.click(
    view.getByRole("button", {
      name: "ChatGPT went quiet on Client repo & builds, and 1 more needs you.",
    }),
  );
  expect(open).toHaveBeenCalledWith("first");
  view.unmount();
});
