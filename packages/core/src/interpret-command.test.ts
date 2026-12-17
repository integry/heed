import { describe, expect, it } from "vitest";
import { band } from "./derived-state.js";
import {
  interpretCommand,
  priorityBand,
  type CommandContext,
} from "./interpret-command.js";

const sdk = { id: "sdk", title: "SDK upgrade" };
const sdkDocs = { id: "docs", title: "SDK documentation" };
const other = {
  id: "other",
  title: "Build API",
  handoff: 1,
  status: "blocked",
} as const;
const context: CommandContext = {
  items: [sdk, sdkDocs, other],
  today: Date.parse("2026-11-23T02:30:00Z"),
  timezone: "America/Los_Angeles",
};

describe("interpretCommand", () => {
  it("describes marking and clearing input without handoff jargon", () => {
    expect(
      interpretCommand("ask Ready?", { ...context, selected: sdk }),
    ).toMatchObject({
      mutation: {
        type: "FLAG_HANDOFF",
        input: { item_id: sdk.id, note: "Ready?" },
      },
      text: "Marked “SDK upgrade” as needing my input.",
    });
    expect(
      interpretCommand("clear handoff", { ...context, selected: other }),
    ).toMatchObject({
      mutation: { type: "CLEAR_HANDOFF", input: { item_id: other.id } },
      text: "Cleared “Build API”: no input needed.",
    });
  });

  it("adds and unlinks on the selected item without a form", () => {
    const selected = { ...context, selected: sdk };
    const url = "https://github.com/acme/heed/pull/317";
    expect(interpretCommand(`link ${url}`, selected)).toMatchObject({
      type: "mutate",
      mutation: {
        type: "UPDATE_ITEM",
        input: { item_id: sdk.id, links: [{ url }] },
      },
    });
    expect(interpretCommand("unlink PR #317", selected)).toMatchObject({
      type: "mutate",
      mutation: {
        type: "UPDATE_ITEM",
        input: { item_id: sdk.id, remove_link: "PR #317" },
      },
    });
    expect(interpretCommand("link javascript:void(0)", selected)).toMatchObject(
      {
        type: "message",
        text: expect.stringContaining("HTTP or HTTPS"),
      },
    );
  });

  it("maps each priority to its displayed band", () => {
    expect(Array.from({ length: 10 }, (_, i) => priorityBand(i + 1))).toEqual([
      "Low",
      "Low",
      "Low",
      "Normal",
      "Normal",
      "Normal",
      "High",
      "High",
      "High",
      "High",
    ]);
  });

  it.each([
    ["make SDK upgrade high priority", 5, 8],
    ["SDK upgrade high priority", 5, 8],
    ["set SDK upgrade to high priority", 5, 8],
    ["SDK upgrade priority high", 5, 8],
    ["raise SDK upgrade", 2, 5],
    ["raise SDK upgrade", 6, 8],
    ["lower SDK upgrade", 9, 5],
    ["lower SDK upgrade", 4, 3],
    ["SDK upgrade is urgent", 8, 10],
    ["deprioritize SDK upgrade", 10, 3],
  ] as const)("handles %s from %i", (text, priority, expected) => {
    expect(
      interpretCommand(text, { ...context, items: [{ ...sdk, priority }] }),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "UPDATE_ITEM",
        input: { item_id: sdk.id, priority: expected },
      },
    });
  });
  it.each([
    ["raise it", 9],
    ["lower it", 1],
  ] as const)("does not flatten the boundary on %s", (text, priority) => {
    expect(
      interpretCommand(text, { ...context, selected: { ...sdk, priority } })
        .type,
    ).toBe("message");
  });

  it.each([
    ["today", "2026-11-22"],
    ["tomorrow", "2026-11-23"],
    ["move to tomorrow", "2026-11-23"],
    ["schedule for tomorrow", "2026-11-23"],
    ["Sunday", "2026-11-22"],
    ["Friday", "2026-11-27"],
    ["next week", "2026-11-23"],
    ["2028-02-29", "2028-02-29"],
  ])("schedules %s by the workspace calendar", (command, date) => {
    expect(
      interpretCommand(command, { ...context, selected: sdk }),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "UPDATE_ITEM",
        input: { item_id: sdk.id, scheduled_on: date },
      },
    });
  });

  it.each([
    ["move SDK upgrade to tomorrow", "Moved “SDK upgrade” to tomorrow (Mon)."],
    ["move SDK upgrade to today", "Moved “SDK upgrade” to today (Sun)."],
    ["move SDK upgrade to friday", "Moved “SDK upgrade” to Friday (Nov 27)."],
    ["move SDK upgrade to next week", "Moved “SDK upgrade” to tomorrow (Mon)."],
    ["move SDK upgrade to 2026-12-04", "Moved “SDK upgrade” to Fri, Dec 4."],
    ["done SDK upgrade", "Marked “SDK upgrade” done."],
    ["cancel SDK upgrade", "Marked “SDK upgrade” won’t do."],
    ["hide SDK upgrade", "Hid “SDK upgrade”."],
    ["unhide SDK upgrade", "Showed “SDK upgrade”."],
    ["unschedule SDK upgrade", "Unscheduled “SDK upgrade”."],
    ["make SDK upgrade high", "Set “SDK upgrade” to high priority."],
    ["make SDK upgrade 7", "Set “SDK upgrade” to priority 7."],
  ])("names the change in plain words for %s", (command, text) => {
    expect(interpretCommand(command, context)).toMatchObject({
      type: "mutate",
      text,
    });
  });

  it("names next week's first day when it is not tomorrow", () => {
    expect(
      interpretCommand("move SDK upgrade to next week", {
        ...context,
        // Wednesday 2026-11-25 in Los Angeles.
        today: Date.parse("2026-11-25T20:00:00Z"),
      }),
    ).toMatchObject({
      text: "Moved “SDK upgrade” to next week (Mon, Nov 30).",
    });
  });

  it("keeps unblock on <prerequisite> as a dependency removal", () => {
    expect(
      interpretCommand("unblock on Build API", { ...context, selected: sdk }),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "SET_DEPENDENCY",
        input: { item_id: sdk.id, blocked_by_id: other.id, action: "remove" },
      },
    });
    expect(
      interpretCommand("unblock Build API", { ...context, selected: sdk }),
    ).toMatchObject({
      mutation: { type: "UNBLOCK_ITEM", input: { item_id: other.id } },
    });
  });

  it.each(["move the sdk to Friday", "make sdk high", "done SDK"])(
    "reports candidates for ambiguous names in %s",
    (command) => {
      expect(interpretCommand(command, context)).toMatchObject({
        type: "message",
        text: expect.stringMatching(/SDK upgrade, SDK documentation/),
      });
    },
  );

  it.each([
    [
      "mark API done",
      { type: "SET_STATUS", input: { item_id: other.id, status: "done" } },
    ],
    [
      "hide Upgra",
      { type: "UPDATE_ITEM", input: { item_id: sdk.id, hidden: true } },
    ],
    [
      "show SDK doc",
      { type: "UPDATE_ITEM", input: { item_id: sdkDocs.id, hidden: false } },
    ],
    [
      "cancel SDK upgrade",
      { type: "SET_STATUS", input: { item_id: sdk.id, status: "cancelled" } },
    ],
    [
      "unblock Build API",
      { type: "UNBLOCK_ITEM", input: { item_id: other.id } },
    ],
    [
      "reopen SDK upgrade because new failure",
      {
        type: "REOPEN_ITEM",
        input: { item_id: sdk.id, reason: "new failure" },
      },
    ],
    [
      "move the SDK upgrade to Friday",
      {
        type: "UPDATE_ITEM",
        input: { item_id: sdk.id, scheduled_on: "2026-11-27" },
      },
    ],
    [
      "add Write tests",
      {
        type: "ADD_ITEM",
        input: {
          title: "Write tests",
          project: "inbox",
          scheduled_on: "2026-11-22",
        },
      },
    ],
    [
      "new token for Claude Code",
      {
        type: "CREATE_TOKEN",
        input: { label: "Claude Code", scope: "report" },
      },
    ],
    [
      "create a token for my CI bot",
      {
        type: "CREATE_TOKEN",
        input: { label: "CI bot", scope: "report" },
      },
    ],
    [
      "create a token for my CI bot that can only report",
      {
        type: "CREATE_TOKEN",
        input: { label: "CI bot", scope: "report" },
      },
    ],
    [
      "make a steer token for Deploy bot",
      {
        type: "CREATE_TOKEN",
        input: { label: "Deploy bot", scope: "steer" },
      },
    ],
  ])("interprets %s", (command, mutation) => {
    expect(interpretCommand(command, context)).toMatchObject({
      type: "mutate",
      mutation,
    });
  });

  it.each([
    ["new steer token", { type: "token-label", scope: "steer" }],
    ["create a token", { type: "token-label", scope: "report" }],
    [
      'new steer token in "Ops for Release"',
      {
        type: "token-label",
        scope: "steer",
        project: { id: "release", title: "Ops for Release" },
      },
    ],
    [
      'new steer token in "Ops for Release" for Claude Code',
      {
        type: "mutate",
        mutation: {
          type: "CREATE_TOKEN",
          input: {
            label: "Claude Code",
            scope: "steer",
            default_project_id: "release",
          },
        },
      },
    ],
    [
      "new token in Release for Runner in CI",
      {
        type: "mutate",
        mutation: {
          type: "CREATE_TOKEN",
          input: {
            label: "Runner in CI",
            scope: "report",
            default_project_id: "release",
          },
        },
      },
    ],
    ["new steer token in Missing for Runner", { type: "message" }],
    ["new steer token in Ops for Runner", { type: "message" }],
  ])("resolves token options in %s", (command, intent) => {
    expect(
      interpretCommand(command, {
        ...context,
        projects: [
          { id: "release", name: "Ops for Release" },
          { id: "design", name: "Ops for Design" },
        ],
      }),
    ).toMatchObject(intent);
  });

  it.each([
    ["urgent", 10],
    ["high", 8],
    ["normal", 5],
    ["low", 3],
  ])("sets %s priority", (word, priority) => {
    expect(
      interpretCommand(`make it ${word}`, { ...context, selected: sdk }),
    ).toMatchObject({
      type: "mutate",
      mutation: { input: { item_id: sdk.id, priority } },
    });
  });

  it.each([
    ["zoom into today", { type: "zoom", band: "today" }],
    ["zoom into this week", { type: "zoom", band: "this-week" }],
    ["fit", { type: "zoom", band: null }],
    ["show this week by day", { type: "zoom", band: "this-week" }],
    ["switch lens to board", { type: "lens", id: "board" }],
    ["What needs me?", { type: "workspace", command: "what needs me" }],
    ["what is blocked", { type: "workspace", command: "what is blocked" }],
    ["edit guidance", { type: "workspace", command: "edit guidance" }],
    ["sign out", { type: "workspace", command: "sign out" }],
    ["this is free text", { type: "unknown" }],
    ["2027-02-29", { type: "message", text: "Enter a valid calendar date." }],
  ])("routes %s", (command, intent) => {
    expect(interpretCommand(command, context)).toEqual(intent);
  });

  it.each([
    ["zoom into zupaflow today", "today", "zupaflow"],
    ["Zoom to Zupaflow this week", "this-week", "zupaflow"],
    ["zoom Zupaflow backlog", "backlog", "zupaflow"],
    ["zoom into Later Labs later", "later", "labs"],
  ])("zooms into a project’s part of a band with %s", (command, band, id) => {
    const projects = [
      { id: "zupaflow", name: "Zupaflow" },
      { id: "labs", name: "Later Labs" },
    ];
    expect(interpretCommand(command, { ...context, projects })).toEqual({
      type: "zoom",
      band,
      project: { id, title: projects.find((entry) => entry.id === id)!.name },
    });
  });

  it("names a project it cannot zoom into", () => {
    expect(
      interpretCommand("zoom into Nowhere today", { ...context, projects: [] }),
    ).toEqual({ type: "message", text: "No match for “nowhere”." });
  });

  it.each(["reply with Ship it", "Ship it"])(
    "answers the selected question with %s",
    (command) => {
      expect(
        interpretCommand(command, { ...context, selected: other }),
      ).toMatchObject({
        type: "mutate",
        mutation: {
          type: "ANSWER_HANDOFF",
          input: { item_id: other.id, text: "Ship it" },
        },
      });
    },
  );

  it("keeps command-shaped answers literal in reply mode", () => {
    expect(
      interpretCommand("Friday", { ...context, selected: sdk, replyTo: other }),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "ANSWER_HANDOFF",
        input: { item_id: other.id, text: "Friday" },
      },
    });
  });

  it.each(["done", "cancelled"] as const)(
    "keeps a %s handoff selected for commands without accepting answers",
    (status) => {
      const item = { ...other, status };
      const selectedContext = { ...context, selected: item };
      expect(interpretCommand("Ship it", selectedContext)).toEqual({
        type: "unknown",
      });
      expect(interpretCommand("reply with Ship it", selectedContext)).toEqual({
        type: "unknown",
      });
      expect(
        interpretCommand("add Write tests", {
          ...selectedContext,
          replyTo: item,
        }),
      ).toMatchObject({
        type: "mutate",
        mutation: { type: "ADD_ITEM", input: { title: "Write tests" } },
      });
      expect(
        interpretCommand("Ship it", {
          ...context,
          selected: other,
          replyTo: { ...item, id: sdk.id },
        }),
      ).toEqual({ type: "unknown" });
      expect(interpretCommand("reopen", selectedContext)).toMatchObject({
        type: "mutate",
        mutation: { type: "REOPEN_ITEM", input: { item_id: item.id } },
      });
    },
  );
});

describe("add destinations", () => {
  const withProjects = {
    ...context,
    projects: [
      { id: "propr", name: "Propr" },
      { id: "release", name: "Ops for Release" },
      { id: "design", name: "Ops for Design" },
      { id: "tools", name: "Propr Backlog Tools" },
    ],
  };

  it.each([
    [
      "add Write release notes to PROPR backlog",
      "Write release notes",
      "propr",
      null,
      "Propr backlog",
    ],
    [
      'add Draft a checklist into "Ops for Release" tomorrow',
      "Draft a checklist",
      "release",
      "2026-11-23",
      "Ops for Release for tomorrow (Mon)",
    ],
    [
      "add Send notes to Anna for Ops for Release",
      "Send notes to Anna",
      "release",
      "2026-11-22",
      "Ops for Release for today",
    ],
    [
      "add Review in Release",
      "Review",
      "release",
      "2026-11-22",
      "Ops for Release for today",
    ],
    [
      "add Review to friday",
      "Review",
      "inbox",
      "2026-11-27",
      "Inbox for Friday (Nov 27)",
    ],
    [
      "add Review to next week",
      "Review",
      "inbox",
      "2026-11-23",
      "Inbox for tomorrow (Mon)",
    ],
    ["add Review to later", "Review", "inbox", "2026-11-24", "Inbox for later"],
    ["add Review in backlog", "Review", "inbox", null, "Inbox backlog"],
    [
      "add talk to Anna",
      "talk to Anna",
      "inbox",
      "2026-11-22",
      "Inbox for today",
    ],
    [
      "add talk to Anna tomorrow",
      "talk to Anna",
      "inbox",
      "2026-11-23",
      "Inbox for tomorrow (Mon)",
    ],
    [
      "Propr backlog: Fix menu: mobile",
      "Fix menu: mobile",
      "propr",
      null,
      "Propr backlog",
    ],
    [
      "Ops for Release Thursday: Review",
      "Review",
      "release",
      "2026-11-26",
      "Ops for Release for Thursday (Nov 26)",
    ],
  ])("places %s", (command, title, project, date, destination) => {
    expect(interpretCommand(command, withProjects)).toEqual({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: { title, project, scheduled_on: date },
      },
      text: `Added “${title}” to ${destination}.`,
    });
  });

  it.each([
    ["tomorrow", "2026-11-26", "tomorrow (Thu)"],
    ["next week", "2026-11-30", "next week (Mon, Nov 30)"],
    ["on Friday", "2026-11-27", "Friday (Nov 27)"],
    ["for FRIDAY", "2026-11-27", "Friday (Nov 27)"],
    ["later", "2026-11-30", "later"],
    ["2028-02-29", "2028-02-29", "Tue, Feb 29"],
  ])(
    "schedules a trailing %s in the workspace timezone",
    (suffix, date, label) => {
      const title = "Call the accountant about Q4 VAT";
      const today = Date.parse("2026-11-26T02:30:00Z");
      expect(
        interpretCommand(`add ${title} ${suffix}`, { ...withProjects, today }),
      ).toEqual({
        type: "mutate",
        mutation: {
          type: "ADD_ITEM",
          input: { title, project: "inbox", scheduled_on: date },
        },
        text: `Added “${title}” to Inbox for ${label}.`,
      });
    },
  );

  it.each([
    "Review backlog",
    "Review tomorrow's agenda",
    "Plan Friday lunch",
    'Read "Tomorrow"',
    "Tomorrow",
    "Send notes to Anna",
    "Check LaterPay",
  ])("preserves the literal title %s", (title) => {
    expect(interpretCommand(`add ${title}`, withProjects)).toMatchObject({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: { title, project: "inbox", scheduled_on: "2026-11-22" },
      },
    });
  });

  it("does not consume a verb particle before a relative date", () => {
    expect(
      interpretCommand("add Turn the lights on tomorrow", withProjects),
    ).toMatchObject({
      mutation: {
        input: { title: "Turn the lights on", scheduled_on: "2026-11-23" },
      },
    });
  });

  it("does not silently schedule an impossible date for today", () => {
    expect(interpretCommand("add Review on 2026-02-29", withProjects)).toEqual({
      type: "message",
      text: "Enter a valid calendar date.",
    });
  });

  it("keeps an exact project ending in a date, and accepts on Friday after a project", () => {
    const projects = [
      ...withProjects.projects,
      { id: "ship", name: "Ship Tomorrow" },
    ];
    expect(
      interpretCommand("add Review to Ship Tomorrow", { ...context, projects }),
    ).toMatchObject({
      mutation: {
        input: { title: "Review", project: "ship", scheduled_on: "2026-11-22" },
      },
    });
    expect(
      interpretCommand("add Review to Propr on Friday", withProjects),
    ).toMatchObject({
      mutation: {
        input: {
          title: "Review",
          project: "propr",
          scheduled_on: "2026-11-27",
        },
      },
    });
  });

  it("gives a full project name with an article precedence over the band", () => {
    expect(
      interpretCommand("add Review to the Propr backlog", {
        ...withProjects,
        projects: [
          ...withProjects.projects,
          { id: "propr-backlog", name: "Propr Backlog" },
        ],
      }),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: {
          title: "Review",
          project: "propr-backlog",
          scheduled_on: "2026-11-22",
        },
      },
    });
  });

  it("keeps band precedence when the article fallback only finds a partial project name", () => {
    expect(
      interpretCommand("add Review to the Propr backlog", withProjects),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: { title: "Review", project: "propr", scheduled_on: null },
      },
    });
  });

  it.each([
    [
      "note today: Call Anna",
      "Notes",
      {
        type: "SET_NOTE",
        input: { item_id: sdk.id, note: "today: Call Anna" },
      },
    ],
    [
      "add today: Call Anna",
      "Add Ideas",
      {
        type: "ADD_ITEM",
        input: {
          title: "today: Call Anna",
          project: "inbox",
          scheduled_on: "2026-11-22",
        },
      },
    ],
    [
      "rename project Ops to today: Support",
      "Rename Project Ops to",
      {
        type: "UPDATE_PROJECT",
        project_id: "ops",
        input: { name: "today: Support" },
      },
    ],
  ])("preserves the explicit command %s", (command, name, mutation) => {
    expect(
      interpretCommand(command, {
        ...context,
        selected: sdk,
        projects: [
          { id: "collision", name },
          { id: "ops", name: "Ops" },
        ],
      }),
    ).toMatchObject({ type: "mutate", mutation });
  });

  it.each([
    [
      "Ops today: Support backlog: Review",
      [
        { id: "ops", name: "Ops" },
        { id: "support", name: "Ops today: Support" },
      ],
      "Review",
    ],
    [
      "the Ops today: Support backlog: Review",
      [
        { id: "ops-tools", name: "The Ops Tools" },
        { id: "support", name: "Ops today: Support" },
      ],
      "Review",
    ],
    [
      "OPS today: SUPPORT backlog: Review today: call back",
      [
        { id: "support", name: "Ops today: Support" },
        { id: "billing", name: "Ops Billing" },
      ],
      "Review today: call back",
    ],
    [
      "Ops today: backlog: Review",
      [{ id: "support", name: "Ops today:" }],
      "Review",
    ],
  ])("resolves the full project prefix in %s", (command, projects, title) => {
    expect(interpretCommand(command, { ...context, projects })).toMatchObject({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: { title, project: "support", scheduled_on: null },
      },
    });
  });

  it("still accepts an unambiguous partial project in a prefill", () => {
    expect(
      interpretCommand(
        "Release backlog: Review today: call back",
        withProjects,
      ),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: {
          title: "Review today: call back",
          project: "release",
          scheduled_on: null,
        },
      },
    });
  });

  it.each([
    ["add Review in this week", "inbox", "Inbox"],
    ["add Review to Propr this week", "propr", "Propr"],
    ["Propr this week: Review", "propr", "Propr"],
  ])("places %s in the This week band", (command, project, name) => {
    const today = Date.parse("2026-11-26T02:30:00Z");
    const intent = interpretCommand(command, { ...withProjects, today });
    expect(intent).toEqual({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: { title: "Review", project, scheduled_on: "2026-11-27" },
      },
      text: `Added “Review” to ${name} for this week.`,
    });
    if (intent.type !== "mutate" || intent.mutation.type !== "ADD_ITEM")
      throw new Error("Expected an add mutation");
    expect(
      band(
        {
          id: "review",
          parent_id: null,
          scheduled_on: intent.mutation.input.scheduled_on ?? null,
          status: "queued",
          time_at: null,
          completed_at: null,
        },
        new Map(),
        today,
        withProjects.timezone,
      ),
    ).toBe("this-week");
  });

  it.each([
    "add Review in this week",
    "add Review to Propr this week",
    "Propr this week: Review",
  ])("reports when %s has no date in This week", (command) => {
    for (const instant of ["2026-11-22T02:30:00Z", "2026-11-23T02:30:00Z"]) {
      expect(
        interpretCommand(command, {
          ...withProjects,
          today: Date.parse(instant),
        }),
      ).toEqual({
        type: "message",
        text: "No dates are available in This week. Choose another date.",
      });
    }
  });

  it.each([
    "add Review to Ops",
    "add Review to Ops backlog",
    "Ops backlog: Review",
  ])("asks for a more specific project in %s", (command) => {
    expect(interpretCommand(command, withProjects)).toEqual({
      type: "message",
      text: "“Ops” matches Ops for Release, Ops for Design. Use a more specific name.",
    });
  });
});

describe("dependency phrases", () => {
  // Items in three projects: the edge does not care which.
  const cloudflare = {
    id: "cloudflare",
    title: "Cloudflare setup",
    project_id: "inbox",
  };
  const trading = {
    id: "trading",
    title: "Trading game integration",
    project_id: "zupaflow",
  };
  const ios = { id: "ios", title: "Test iOS app", project_id: "goforex" };
  const crossProject: CommandContext = {
    ...context,
    items: [cloudflare, trading, ios],
  };
  const edge = (item_id: string, blocked_by_id: string) => ({
    type: "mutate",
    mutation: {
      type: "SET_DEPENDENCY",
      input: { item_id, blocked_by_id, action: "add" },
    },
  });

  it.each([
    ["Test iOS app needs the trading game integration first", "ios", "trading"],
    ["trading game needs Cloudflare setup first.", "trading", "cloudflare"],
    [
      "Cloudflare setup has to be done before trading game",
      "trading",
      "cloudflare",
    ],
    ["Cloudflare must be finished before Test iOS", "ios", "cloudflare"],
    ["Test iOS app waits on Cloudflare", "ios", "cloudflare"],
    ["trading game is waiting for cloudflare setup", "trading", "cloudflare"],
  ])("%s links across projects", (text, item_id, blocked_by_id) => {
    expect(interpretCommand(text, crossProject)).toMatchObject(
      edge(item_id, blocked_by_id),
    );
  });

  it("uses the selected item for it", () => {
    expect(
      interpretCommand("it needs Cloudflare first", {
        ...crossProject,
        selected: ios,
      }),
    ).toMatchObject(edge("ios", "cloudflare"));
  });

  it("asks for a clearer name or refuses a self-edge", () => {
    expect(interpretCommand("SDK waits on Build API", context)).toMatchObject({
      type: "message",
      text: expect.stringMatching(/SDK upgrade, SDK documentation/),
    });
    expect(
      interpretCommand("Cloudflare waits on Cloudflare setup", crossProject),
    ).toEqual({ type: "message", text: "An item can’t wait on itself." });
  });

  it.each([
    ["Add Google Analytics needs Fix Google login first", "analytics", "login"],
    ["Select vendor waits on Approval", "vendor", "approval"],
    ["Hide banner waits on Approval", "banner", "approval"],
    ["Rename button needs Approval first", "button", "approval"],
    [
      "Done criteria must be finished before Select vendor",
      "vendor",
      "criteria",
    ],
  ])(
    "%s links titles that start with a command verb",
    (text, item_id, blocked_by_id) => {
      const verbTitles: CommandContext = {
        ...context,
        items: [
          { id: "analytics", title: "Add Google Analytics" },
          { id: "login", title: "Fix Google login" },
          { id: "vendor", title: "Select vendor" },
          { id: "approval", title: "Approval" },
          { id: "banner", title: "Hide banner" },
          { id: "button", title: "Rename button" },
          { id: "criteria", title: "Done criteria" },
        ],
      };
      expect(interpretCommand(text, verbTitles)).toMatchObject(
        edge(item_id, blocked_by_id),
      );
    },
  );

  it("keeps ordinary commands when a phrase names no existing item", () => {
    expect(
      interpretCommand("add Website needs a new logo first", crossProject),
    ).toMatchObject({
      type: "mutate",
      mutation: {
        type: "ADD_ITEM",
        input: { title: "Website needs a new logo first" },
      },
    });
    expect(
      interpretCommand("select Test iOS app waits on payroll", crossProject),
    ).toEqual({
      type: "message",
      text: "No match for “Test iOS app waits on payroll”.",
    });
  });

  it("keeps explicit reply mode ahead of dependency phrases", () => {
    const asked = {
      id: ios.id,
      title: ios.title,
      handoff: 1,
      status: "active",
    } as const;
    const replied = interpretCommand("Test iOS app waits on Cloudflare", {
      ...crossProject,
      replyTo: asked,
    });
    expect(replied).toMatchObject({
      type: "mutate",
      mutation: { type: "ANSWER_HANDOFF", input: { item_id: "ios" } },
    });
  });

  it("leaves new work with unknown names to the model", () => {
    expect(
      interpretCommand("Website needs a new logo first", crossProject),
    ).toEqual({ type: "unknown" });
  });
});

it.each([
  ["hide", 1],
  ["show", 0],
])("can %s a named project", (verb, hidden) => {
  expect(
    interpretCommand(`${verb} project Launch Plan`, {
      ...context,
      projects: [{ id: "launch", name: "Launch Plan" }],
    }),
  ).toMatchObject({
    type: "mutate",
    mutation: {
      type: "UPDATE_PROJECT",
      project_id: "launch",
      input: { hidden },
    },
  });
});

describe("project placement", () => {
  const placing: CommandContext = {
    ...context,
    projects: [
      { id: "inbox", name: "Inbox" },
      { id: "heed", name: "Heed" },
      { id: "propr", name: "Propr" },
      { id: "clients", name: "Clients" },
      { id: "goforex", name: "Goforex" },
      { id: "zupaflow", name: "Zupaflow" },
    ],
  };

  it.each([
    [
      "put Heed next to Propr",
      { project_id: "heed", after: "propr" },
      "Moved Heed next to Propr.",
    ],
    [
      "move heed next to propr",
      { project_id: "heed", after: "propr" },
      "Moved Heed next to Propr.",
    ],
    [
      "move Clients before Goforex",
      { project_id: "clients", before: "goforex" },
      "Moved Clients before Goforex.",
    ],
    [
      "move project clients after goforex",
      { project_id: "clients", after: "goforex" },
      "Moved Clients after Goforex.",
    ],
    [
      "put Zupaflow first",
      { project_id: "zupaflow", index: 0 },
      "Moved Zupaflow to the start.",
    ],
    [
      "Put zupaflow last",
      { project_id: "zupaflow", index: 6 },
      "Moved Zupaflow to the end.",
    ],
  ])("reads “%s”", (command, input, text) => {
    expect(interpretCommand(command, placing)).toEqual({
      type: "mutate",
      mutation: { type: "MOVE_PROJECT", input },
      text,
    });
  });

  it("files an item into a named project without changing its schedule", () => {
    expect(interpretCommand("move SDK upgrade to Heed", placing)).toEqual({
      type: "mutate",
      mutation: {
        type: "UPDATE_ITEM",
        input: { item_id: sdk.id, project: "heed" },
      },
      text: "Moved “SDK upgrade” to Heed.",
    });
  });
  it.each([
    "move SDK upgrade to Heed",
    "move SDK upgrade to project Heed",
    "project Heed",
  ])("does not claim to move a sub-item with %s", (command) => {
    const child = { ...sdk, parent_id: "parent" };
    expect(
      interpretCommand(command, {
        ...placing,
        items: [child],
        selected: child,
      }),
    ).toMatchObject({
      type: "message",
      text: expect.stringContaining("inherit"),
    });
  });
  it("keeps to in the item title and leaves compound requests to the assistant", () => {
    expect(
      interpretCommand("move Call to bank to Heed", {
        ...placing,
        items: [{ ...sdk, title: "Call to bank" }],
      }),
    ).toMatchObject({
      mutation: { input: { item_id: sdk.id, project: "heed" } },
    });
    expect(
      interpretCommand(
        "move the review to Today and attach this note: check",
        placing,
      ),
    ).toEqual({ type: "unknown" });
  });
  it("keeps Inbox in place and names the problem", () => {
    expect(interpretCommand("put inbox first", placing)).toEqual({
      type: "message",
      text: "Inbox keeps its place on the radar.",
    });
    expect(interpretCommand("move Heed after Inbox", placing)).toMatchObject({
      type: "message",
      text: expect.stringContaining("Inbox keeps its place"),
    });
    expect(interpretCommand("move Heed after heed", placing)).toMatchObject({
      type: "message",
    });
  });

  it("leaves other words to the other commands", () => {
    // Not a project: an item rescheduled by date still works.
    expect(
      interpretCommand("move SDK upgrade to friday", placing),
    ).toMatchObject({ mutation: { type: "UPDATE_ITEM" } });
    expect(interpretCommand("move SDK upgrade first", placing)).toEqual({
      type: "unknown",
    });
    expect(interpretCommand("move Heed after lunch", placing)).toEqual({
      type: "unknown",
    });
  });
});

describe("Area commands", () => {
  const projects = [
    { id: "g", name: "Goforex" },
    { id: "p", name: "ProPR", area: "Work" },
    { id: "s", name: "solv.chat" },
    { id: "m", name: "mcptest", area: "Study" },
  ];
  const intent = (s: string) => interpretCommand(s, { ...context, projects });
  it.each([
    ["put Goforex and ProPR in Work", ["g", "p"], "Work"],
    ["move solv.chat to Personal", ["s"], "Personal"],
    ["create a Study area for mcptest", ["m"], "Study"],
    ["rename area Work to Job", ["p"], "Job"],
    ["remove area Study", ["m"], null],
  ] as const)("handles %s locally", (phrase, ids, after) => {
    expect(intent(phrase)).toMatchObject({
      type: "mutate",
      mutation: {
        type: "SET_AREAS",
        input: { rows: ids.map((id) => ({ id, after })) },
      },
    });
  });
  it("honours entire prefilled names, even with other matching prefixes", () => {
    const ask = (text: string) =>
      interpretCommand(text, {
        ...context,
        projects: [
          { id: "short", name: "Road", area: "Home" },
          { id: "long", name: "Road to Rome", area: "Home to Work" },
          { id: "overlap", name: "SDK upgrade" },
        ],
      });
    for (const [command, id, after] of [
      ["put Road to Rome in Work", "long", "Work"],
      ["put Road in First Aid", "short", "First Aid"],
      ["rename area Home to Work to Trips", "long", "Trips"],
      ["put Road in Places to Visit", "short", "Places to Visit"],
    ])
      expect(ask(command)).toMatchObject({
        mutation: { type: "SET_AREAS", input: { rows: [{ id, after }] } },
      });
    expect(ask("move SDK upgrade to tomorrow")).toMatchObject({
      mutation: { type: "UPDATE_ITEM", input: { item_id: "sdk" } },
    });
  });
  it("sends grouping to the model and rejects name collisions", () => {
    expect(intent("group my projects into Work and Personal")).toEqual({
      type: "unknown",
    });
    expect(intent("rename area Study to WORK")).toMatchObject({
      type: "message",
    });
    expect(
      intent("put Goforex in an extremely long and invalid name"),
    ).toMatchObject({ type: "message" });
  });
});

it.each([
  ["Codex can only suggest new items", "Codex", "suggest"],
  ["let Codex only suggest.", "Codex", "suggest"],
  ["let the deploy bot add freely", "the deploy bot", "free"],
  ["Claude Code can add items freely", "Claude Code", "free"],
  ["ignore new items from ChatGPT", "ChatGPT", "ignore"],
  ["don't take new items from CI bot", "CI bot", "ignore"],
  ["let Codex follow the default", "Codex", null],
  ["agents can only suggest new items", null, "suggest"],
  ["let all agents add freely", null, "free"],
  ["ignore new items from agents", null, "ignore"],
] as const)("reads %s as an add policy", (text, name, policy) => {
  expect(interpretCommand(text, context)).toEqual({
    type: "add-policy",
    name,
    policy,
  });
});
