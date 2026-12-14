import { expect, it } from "vitest";
import { interpretCommand, type ShortcutList } from "./index.js";
it("interprets shortcut management without a model, including quoted names", () => {
  let shortcuts: ShortcutList = [];
  function apply(command: string) {
    const result = interpretCommand(command, {
      items: [],
      shortcuts,
      today: 0,
      timezone: "UTC",
    });
    if (result.type !== "mutate" || result.mutation.type !== "SET_SHORTCUTS")
      throw Error(command);
    shortcuts = result.mutation.input.after;
  }
  apply('save shortcut "morning triage": list items');
  apply("save shortcut: what needs me?");
  apply('edit shortcut "morning triage": history');
  apply('rename shortcut morning triage to "A to B"');
  apply("put what needs me? first");
  expect(shortcuts.map((s) => s.text)).toEqual(["what needs me?", "history"]);
  apply('move what needs me? after "A to B"');
  expect(shortcuts[0]).toEqual({ label: "A to B", text: "history" });
  apply('remove shortcut "A to B"');
  expect(shortcuts).toEqual([
    { text: "what needs me?", label: "what needs me?" },
  ]);
});
