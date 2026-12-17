import { readFileSync } from "node:fs";
import type { CanvasItem, Event } from "@heedwork/core";
import {
  fireEvent,
  cleanup,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SelectedItem } from "./SelectedItem";
import { goal, now } from "./workspace-fixtures";

afterEach(cleanup);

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
  note: "Builds are green",
};

function event(id: number, kind: Event["kind"], detail?: object): Event {
  return {
    id,
    item_id: quiet.id,
    at: `2024-04-03T0${id}:00:00.000Z`,
    actor: "ChatGPT",
    kind,
    detail: detail ? JSON.stringify(detail) : null,
  } as Event;
}

function renderCard(
  item: CanvasItem,
  events: Event[] = [],
  setPriority?: (priority: number) => void,
) {
  render(
    <SelectedItem
      item={item}
      setPriority={setPriority}
      activity={{ data: events, loading: false, reload: () => {} }}
      close={() => {}}
      now={now}
    />,
  );
  return within(screen.getByRole("region", { name: "Selected item" }));
}

it("heads the card with the short title and puts the full title under it", () => {
  const card = renderCard(quiet);
  const heading = card.getByRole("heading", { level: 2 });
  expect(heading.textContent).toBe("Client repo & builds");
  // The full title still names the heading for assistive technology.
  expect(heading.getAttribute("aria-label")).toBe(quiet.title);
  expect(card.getByText(quiet.title).className).toBe("item-card-subtitle");
});

it("shows no subtitle when the item has no short title", () => {
  const card = renderCard({ ...quiet, short_title: null });
  expect(card.getByRole("heading", { level: 2 }).textContent).toBe(quiet.title);
  expect(document.querySelector(".item-card-subtitle")).toBeNull();
});

it("shows only the agent's progress notes under Latest from, never audit events", () => {
  const card = renderCard(quiet, [
    event(5, "note", { new: "Builds are green" }),
    event(4, "status", { new: "active" }),
    event(3, "note", { new: "Uploaded the signing keys" }),
    event(2, "handoff", { handoff: true, note: "Which repo?" }),
    event(1, "created"),
  ]);
  const latest = card.getByRole("heading", { name: "Latest from ChatGPT" });
  // The current note shows above, so only the earlier one is listed.
  expect(
    within(latest.parentElement!)
      .getAllByRole("button")
      .map(({ textContent }) => textContent),
  ).toEqual(["Uploaded the signing keys"]);
});

it("leaves out Latest from when the agent has no progress notes", () => {
  const card = renderCard(quiet, [
    event(2, "status", { new: "active" }),
    event(1, "created"),
  ]);
  expect(card.queryByRole("heading", { name: /^Latest from/ })).toBeNull();
});

it("puts all safe link chips on the went-quiet banner without repeating them", () => {
  const links = [
    {
      url: "https://github.com/acme/goforex/pull/12",
      label: "PR #12",
      kind: "pr",
    },
    {
      url: "https://docs.example.test/checklist",
      label: "Review checklist",
      kind: "link",
    },
    { url: "javascript:void(0)", label: "Legacy destination", kind: "link" },
  ];
  const card = renderCard({ ...quiet, links: JSON.stringify(links) });
  const banner = card.getByRole("note");
  expect(banner.textContent).toContain("ChatGPT went quiet 14h ago");
  const chips = within(banner).getByRole("list", { name: "Item links" });
  expect(
    within(chips).getByRole("link", { name: "PR #12" }).getAttribute("href"),
  ).toBe(links[0].url);
  const review = within(chips).getByRole("link", { name: "Review checklist" });
  expect(review.getAttribute("href")).toBe(links[1].url);
  expect(review.getAttribute("rel")).toBe("noopener noreferrer");
  expect(card.getAllByRole("link")).toHaveLength(2);
  expect(card.queryByText("Legacy destination")).toBeNull();
});

it("shows a link chip under the note without a banner", () => {
  const card = renderCard({
    ...quiet,
    status: "queued",
    last_heartbeat_at: null,
    links: JSON.stringify([
      {
        url: "https://chatgpt.com/c/abc",
        label: "ChatGPT thread",
        kind: "link",
      },
    ]),
  });
  expect(card.queryByRole("note")).toBeNull();
  expect(
    card.getByRole("link", { name: "ChatGPT thread" }).getAttribute("href"),
  ).toBe("https://chatgpt.com/c/abc");
});

it("aligns acceptance marks with a criterion's first line, in readable text", () => {
  const style = document.createElement("style");
  style.textContent = ["tokens.css", "attention.css"]
    .map((file) => readFileSync(`${import.meta.dirname}/${file}`, "utf8"))
    .join("\n");
  document.head.append(style);
  try {
    const card = renderCard({
      ...quiet,
      acceptance: JSON.stringify(["Builds run on every push to main"]),
    });
    const criterion = within(
      card.getByRole("list", { name: "Acceptance criteria" }),
    ).getByRole("listitem");
    expect(getComputedStyle(criterion).alignItems).toBe("baseline");
    // Secondary text, not the washed-out faint colour.
    const probe = (color: string) => {
      const span = document.createElement("span");
      span.style.color = color;
      document.body.append(span);
      const value = getComputedStyle(span).color;
      span.remove();
      return value;
    };
    expect(probe("var(--muted)")).not.toBe(probe("var(--faint)"));
    const verdict = within(criterion).getByText("No evidence yet");
    expect(getComputedStyle(verdict).color).toBe(probe("var(--muted)"));
    expect(
      getComputedStyle(criterion.querySelector(".item-card-mark")!).color,
    ).toBe(probe("var(--muted)"));
  } finally {
    style.remove();
  }
});

it("preserves an agent's exact priority on a repeat tap and sends one change otherwise", () => {
  const change = vi.fn();
  const card = renderCard({ ...quiet, priority: 9 }, [], change);
  const row = within(card.getByRole("group", { name: "Priority" }));
  fireEvent.click(row.getByRole("button", { name: "High", pressed: true }));
  expect(change).not.toHaveBeenCalled();
  fireEvent.click(row.getByRole("button", { name: "Low" }));
  expect(change.mock.calls).toEqual([[3]]);
});
it("omits priority controls for a read-only card", () => {
  expect(
    renderCard(quiet).queryByRole("group", { name: "Priority" }),
  ).toBeNull();
});
