import { expect, it } from "vitest";
import { matchItem, parseViewCommand } from "./view-commands";

it("recognises the typed view commands and nothing that changes work", () => {
  const parsed = (text: string) => parseViewCommand(text);
  expect(parsed("zoom into today")).toEqual({ type: "zoom", band: "today" });
  expect(parsed("Zoom in to Today.")).toEqual({ type: "zoom", band: "today" });
  expect(parsed("zoom to this week")).toEqual({
    type: "zoom",
    band: "this-week",
  });
  expect(parsed("zoom out")).toEqual({ type: "zoom", band: null });
  expect(parsed("reset view")).toEqual({ type: "zoom", band: null });
  expect(parsed("open failover drill")).toEqual({
    type: "open",
    query: "failover drill",
  });
  // Phones capitalise the first letter and speech transcribes "Open …"; the
  // verb matches in any case and the query keeps its own.
  expect(parsed("Open failover drill")).toEqual({
    type: "open",
    query: "failover drill",
  });
  expect(parsed("OPEN Client Repo")).toEqual({
    type: "open",
    query: "Client Repo",
  });
  expect(parsed("Show me the failover drill")).toEqual({
    type: "open",
    query: "the failover drill",
  });
  expect(parsed("show history")).toEqual({ type: "history" });
  expect(parsed("history")).toEqual({ type: "history" });
  expect(parsed("show hidden")).toEqual({ type: "hidden" });
  expect(parsed("settings")).toEqual({ type: "settings" });
  expect(parsed("guidance")).toEqual({ type: "guidance" });
  expect(parsed("edit guidance")).toEqual({ type: "guidance" });
  expect(parsed("review rolled over")).toEqual({ type: "review" });
  expect(parsed("reply to Codex")).toEqual({ type: "reply", agent: "codex" });
  expect(parsed("close")).toEqual({ type: "close" });
  // Work changes and free text go on to the interpreter and the model.
  for (const text of [
    "done",
    "today",
    "move the SDK upgrade to friday",
    "zoom into acme today",
    "open chat",
    "Open Chat",
    "plan tomorrow",
    "what is blocked?",
    "reset workspace",
  ])
    expect(parsed(text)).toBeNull();
});

it("opens the item a loose name points at, by its title or short title", () => {
  const items = [
    {
      id: "builds",
      title: "Hand off Goforex repo access and automated builds to clients",
      short_title: "Client repo & builds",
      status: "active",
    },
    { id: "drill", title: "Run failover drill", status: "queued" },
    { id: "old-drill", title: "Run failover drill", status: "done" },
    { id: "ga", title: "add google analytics", status: "blocked" },
  ];
  const open = (query: string) => matchItem(query, items)?.id;
  expect(open("client repo")).toBe("builds");
  expect(open("goforex builds")).toBe("builds");
  expect(open("Failover")).toBe("drill");
  expect(open("google an")).toBe("ga");
  expect(open("the failover drill")).toBe("drill");
  expect(open("nothing like it")).toBeUndefined();
});

it("prefers the live item over a finished duplicate whatever the order", () => {
  for (const finished of ["done", "cancelled"])
    for (const live of ["queued", "active", "blocked"]) {
      const items = [
        { id: "old", title: "Run failover drill", status: finished },
        { id: "new", title: "Run failover drill", status: live },
      ];
      expect(matchItem("failover drill", items)?.id).toBe("new");
      expect(matchItem("failover drill", [...items].reverse())?.id).toBe("new");
    }
});
