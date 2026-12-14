import { reverseAreas } from "@heedwork/core";
import type { Item, WorkspaceMutation } from "@heedwork/core";

type UpdateInput = Extract<WorkspaceMutation, { type: "UPDATE_ITEM" }>["input"];

/** The item fields a command can change that one UPDATE_ITEM can put back. */
const RESTORABLE = [
  "scheduled_on",
  "hidden",
  "priority",
  "title",
  "time_type",
  "time_at",
] as const;

/**
 * The mutation that takes back a typed command, when the existing operations
 * can express one: Undo after done or won't do (the drag targets' Undo),
 * the old value of a moved, hidden or shown, renamed or re-prioritised item,
 * or the finished status of a reopened one. `item` is the item before the
 * command. Nothing when the command has no such inverse.
 */
export function commandUndo(
  mutation: WorkspaceMutation,
  item: Item | undefined,
): WorkspaceMutation | undefined {
  if (mutation.type === "SET_AREAS")
    return { type: "SET_AREAS", input: reverseAreas(mutation.input) };
  if (mutation.type === "SET_SHORTCUTS")
    return {
      type: "SET_SHORTCUTS",
      input: { before: mutation.input.after, after: mutation.input.before },
    };
  if (!item) return undefined;
  const open = item.status !== "done" && item.status !== "cancelled";
  switch (mutation.type) {
    case "SET_STATUS":
      return open &&
        (mutation.input.status === "done" ||
          mutation.input.status === "cancelled")
        ? { type: "UNDO_FINISH", input: { item_id: item.id } }
        : undefined;
    case "REOPEN_ITEM":
      return item.status === "done" || item.status === "cancelled"
        ? {
            type: "SET_STATUS",
            input: { item_id: item.id, status: item.status },
          }
        : undefined;
    case "UPDATE_ITEM": {
      const { item_id, ...changes } = mutation.input;
      const keys = Object.keys(changes);
      if (
        !keys.length ||
        !keys.every((key) => (RESTORABLE as readonly string[]).includes(key))
      )
        return undefined;
      const previous: Record<string, unknown> = {};
      for (const key of keys as (typeof RESTORABLE)[number][])
        previous[key] = key === "hidden" ? Boolean(item.hidden) : item[key];
      return {
        type: "UPDATE_ITEM",
        input: { item_id, ...previous } as UpdateInput,
      };
    }
    default:
      return undefined;
  }
}
