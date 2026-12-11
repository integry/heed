import { readFileSync } from "node:fs";
import type { CanvasItem, StreamRow } from "@heedwork/core";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AttentionStream, reviewRows } from "./AttentionStream";
import type { AttentionGroups } from "./workspace-view";
import { goal, now } from "./workspace-fixtures";

afterEach(cleanup);

const row = (
  item: CanvasItem,
  children: StreamRow<CanvasItem>[] = [],
): StreamRow<CanvasItem> => ({ item, children }) as StreamRow<CanvasItem>;

const base: CanvasItem = { ...goal, progress: { done: 0, total: 0 } };
const quiet: CanvasItem = {
  ...base,
  id: "quiet",
  title: "Hand off Goforex repo access and automated builds to clients",
  short_title: "Client repo & builds",
  status: "active",
  agent_name: "ChatGPT",
  created_by: "agent",
  last_heartbeat_at: "2024-04-02T22:00:00Z",
};
const asking: CanvasItem = {
  ...base,
  id: "asking",
  title: "Russian proofreading",
  handoff: 1,
  handoff_note: "Which tone?",
  agent_name: "Codex",
  created_by: "agent",
};
const old: CanvasItem = {
  ...base,
  id: "old",
  title: "Test iOS app",
  scheduled_on: "2024-03-27",
};
const fresh: CanvasItem = { ...base, id: "fresh", title: "Add analytics" };

function renderStream(
  groups: Partial<AttentionGroups>,
  props: Partial<Parameters<typeof AttentionStream>[0]> = {},
) {
  const all = [quiet, asking, old, fresh];
  const select = vi.fn();
  const finish = vi.fn();
  render(
    <AttentionStream
      groups={{ needs: [], today: [], week: [], done: [], ...groups }}
      rolledOver={new Set()}
      items={new Map(all.map((item) => [item.id, item]))}
      projects={new Map()}
      notes={new Map()}
      timezone="UTC"
      now={now}
      selectedId={null}
      select={select}
      reviewing={false}
      setReviewing={() => {}}
      finish={finish}
      answers={{
        pending: new Map(),
        answer: () => {},
        reply: () => {},
        disabled: false,
        replyDisabled: false,
      }}
      {...props}
    />,
  );
  return { select, finish };
}

it("offers Check on a stalled agent's row, with Mark done as a quieter text action", () => {
  const { select, finish } = renderStream({
    needs: [row(quiet), row(asking)],
  });
  const needs = within(screen.getByRole("region", { name: "Needs you" }));
  const actions = needs.getByRole("group", { name: `Act on ${quiet.title}` });
  const [check, done] = within(actions).getAllByRole("button");
  expect([check!.textContent, done!.textContent]).toEqual([
    "Check",
    "Mark done",
  ]);
  // Check is an ordinary outlined button, not a solid one (solid dark is
  // kept for the card's ✓ Done); Mark done is a borderless text action.
  expect(check!.hasAttribute("data-primary")).toBe(false);
  expect(check!.className).toBe("");
  expect(done!.classList.contains("text-control")).toBe(true);
  fireEvent.click(check!);
  expect(select).toHaveBeenCalledWith(quiet.id);
  // The row itself also opens the item.
  fireEvent.click(needs.getByRole("button", { name: quiet.title }));
  expect(select).toHaveBeenCalledTimes(2);
  fireEvent.click(done!);
  expect(finish).toHaveBeenCalledWith(quiet);
  // A row asking a question keeps Reply… and gets no Check.
  const answer = needs.getByRole("group", { name: `Answer ${asking.title}` });
  expect(within(answer).getByRole("button", { name: "Reply…" })).toBeTruthy();
  expect(within(answer).queryByRole("button", { name: "Check" })).toBeNull();
});

it("lists only the rows under review and folds Needs you to one line while reviewing", () => {
  const rolledOver = new Set([old.id]);
  renderStream(
    { needs: [row(quiet), row(asking)], today: [row(old), row(fresh)] },
    { reviewing: true, rolledOver, triage: () => {} },
  );
  // Needs you is one summary line, with no rows or buttons.
  const summary = screen.getByRole("region", { name: "Needs you · 2" });
  expect(summary.textContent).toBe("Needs you · 2 · after the review");
  expect(within(summary).queryAllByRole("button")).toEqual([]);
  expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  // Up next shows only the rolled-over row, with no "Up next today · N"
  // sub-header: the "Reviewing rolled over · N left" bar titles the list.
  const today = screen.getByRole("region", { name: "Up next today" });
  expect(within(today).queryByRole("heading")).toBeNull();
  expect(today.textContent).not.toMatch(/Up next today/i);
  expect(within(today).queryByRole("button", { name: fresh.title })).toBeNull();
  expect(
    within(today).getByRole("group", { name: `Review ${old.title}` }),
  ).toBeTruthy();
});

it("keeps a rolled-over Needs you row reviewable and counts the rest on one line", () => {
  const rolled = { ...asking, scheduled_on: "2024-03-27" };
  renderStream(
    { needs: [row(quiet), row(rolled)], today: [row(fresh)] },
    { reviewing: true, rolledOver: new Set([rolled.id]) },
  );
  expect(
    screen.getByRole("region", { name: "1 more needs you" }).textContent,
  ).toBe("1 more needs you · after the review");
  const needs = within(screen.getByRole("region", { name: "Needs you" }));
  expect(needs.getByRole("button", { name: rolled.title })).toBeTruthy();
  expect(needs.queryByRole("button", { name: quiet.title })).toBeNull();
  // Up next has nothing under review, so it waits for the review to end.
  expect(screen.queryByRole("region", { name: "Up next today" })).toBeNull();
});

it("hides the Up next sub-header but keeps Needs you's heading when both lists are under review", () => {
  const rolled = { ...asking, scheduled_on: "2024-03-27" };
  renderStream(
    { needs: [row(rolled)], today: [row(old), row(fresh)] },
    {
      reviewing: true,
      rolledOver: new Set([rolled.id, old.id]),
      triage: () => {},
    },
  );
  const needs = screen.getByRole("region", { name: "Needs you" });
  expect(
    within(needs).getByRole("heading", { name: "Needs you · 1" }),
  ).toBeTruthy();
  const today = screen.getByRole("region", { name: "Up next today" });
  expect(within(today).queryByRole("heading")).toBeNull();
  expect(today.textContent).not.toMatch(/Up next today/i);
  expect(
    within(today).getByRole("group", { name: `Review ${old.title}` }),
  ).toBeTruthy();
});

it("keeps Needs you's heading when it is the only list under review", () => {
  const rolled = { ...asking, scheduled_on: "2024-03-27" };
  renderStream(
    { needs: [row(rolled)], today: [row(fresh)] },
    { reviewing: true, rolledOver: new Set([rolled.id]) },
  );
  const needs = screen.getByRole("region", { name: "Needs you" });
  expect(
    within(needs).getByRole("heading", { name: "Needs you · 1" }),
  ).toBeTruthy();
});

it("keeps a parent whose sub-item is under review, without its other children", () => {
  const kid = { ...old, id: "kid", parent_id: fresh.id };
  const other = { ...base, id: "other", parent_id: fresh.id };
  expect(
    reviewRows(
      [row(fresh, [row(kid), row(other)]), row(base)],
      new Set(["kid"]),
    ),
  ).toEqual([row(fresh, [row(kid)])]);
});

it("gives every button in the right column one border radius", () => {
  const css = readFileSync(`${import.meta.dirname}/attention.css`, "utf8");
  const style = document.createElement("style");
  style.textContent =
    readFileSync(`${import.meta.dirname}/tokens.css`, "utf8") + css;
  document.head.append(style);
  try {
    // The ordinary lists (Check, Reply…), then review mode's buttons.
    renderStream({ needs: [row(quiet), row(asking)] });
    renderStream(
      { today: [row(old)] },
      {
        reviewing: true,
        rolledOver: new Set([old.id]),
        triage: () => {},
      },
    );
    const buttons = [
      ...document.querySelectorAll<HTMLElement>(
        ".attention-answers button:not(.attention-secondary), .attention-triage button, .attention-review-bar button",
      ),
    ];
    expect(buttons.map(({ textContent }) => textContent)).toEqual(
      expect.arrayContaining([
        "Check",
        "Reply…",
        "Keep today",
        "This week",
        "Drop",
        "Done reviewing",
      ]),
    );
    const radii = new Set(
      buttons.map((button) => getComputedStyle(button).borderRadius),
    );
    expect([...radii]).toEqual(["8px"]);
    // No rule in the column's stylesheet rounds a row button differently.
    expect(css).not.toMatch(/\.attention-triage button\s*\{[^}]*999px/);
  } finally {
    style.remove();
  }
});
