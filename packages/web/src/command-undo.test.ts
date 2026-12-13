import { describe, expect, it } from "vitest";
import { commandUndo } from "./command-undo";
import { goal } from "./workspace-fixtures";

describe("commandUndo", () => {
  it("files a typed project move back in the original project", () => {
    expect(
      commandUndo(
        { type: "UPDATE_ITEM", input: { item_id: goal.id, project: "heed" } },
        goal,
      ),
    ).toEqual({
      type: "UPDATE_ITEM",
      input: { item_id: goal.id, project: goal.project_id },
    });
  });
  it("moves a rescheduled item back to its old day", () => {
    expect(
      commandUndo(
        {
          type: "UPDATE_ITEM",
          input: { item_id: goal.id, scheduled_on: "2024-04-04" },
        },
        goal,
      ),
    ).toEqual({
      type: "UPDATE_ITEM",
      input: { item_id: goal.id, scheduled_on: "2024-04-03" },
    });
  });

  it("uses the finish Undo for done and won't do", () => {
    for (const status of ["done", "cancelled"] as const)
      expect(
        commandUndo(
          { type: "SET_STATUS", input: { item_id: goal.id, status } },
          goal,
        ),
      ).toEqual({ type: "UNDO_FINISH", input: { item_id: goal.id } });
  });

  it("puts back hidden, priority and title", () => {
    expect(
      commandUndo(
        {
          type: "UPDATE_ITEM",
          input: { item_id: goal.id, hidden: true, priority: 8 },
        },
        goal,
      ),
    ).toEqual({
      type: "UPDATE_ITEM",
      input: { item_id: goal.id, hidden: false, priority: 5 },
    });
  });

  it("finishes a reopened item again", () => {
    expect(
      commandUndo(
        { type: "REOPEN_ITEM", input: { item_id: goal.id, reason: "x" } },
        { ...goal, status: "done" },
      ),
    ).toEqual({
      type: "SET_STATUS",
      input: { item_id: goal.id, status: "done" },
    });
  });

  it("offers nothing without an inverse the operations can express", () => {
    expect(
      commandUndo(
        { type: "UPDATE_ITEM", input: { item_id: goal.id, tags: ["a"] } },
        goal,
      ),
    ).toBeUndefined();
    expect(
      commandUndo({ type: "DELETE_ITEM", input: { item_id: goal.id } }, goal),
    ).toBeUndefined();
    expect(
      commandUndo(
        {
          type: "SET_STATUS",
          input: { item_id: goal.id, status: "done" },
        },
        { ...goal, status: "done" },
      ),
    ).toBeUndefined();
    expect(
      commandUndo(
        {
          type: "UPDATE_ITEM",
          input: { item_id: goal.id, scheduled_on: null },
        },
        undefined,
      ),
    ).toBeUndefined();
  });
});
