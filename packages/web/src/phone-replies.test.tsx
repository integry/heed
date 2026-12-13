import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CommandBar, useCommandBar } from "./CommandBar";
import { useToasts } from "./toasts";
import { project } from "./workspace-fixtures";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const plan = {
  summary: "Proposed: Ship A and Ship B. Why: Both unblock the release.",
  changes: [],
  mentions: ["a", "b"],
  needsClarification: false,
  suggestions: [
    {
      label: "Schedule these for tomorrow",
      text: "schedule Ship A and Ship B for tomorrow",
    },
    { label: "Smaller set", text: "schedule Ship A for tomorrow" },
  ],
};
const change = {
  summary: "Scheduled both. Another sentence.",
  changes: [
    { type: "item", id: "a" },
    { type: "item", id: "b" },
  ],
  needsClarification: false,
  undoId: "undo-1",
};

function mount(phone: boolean, ...results: unknown[]) {
  const save = vi.fn().mockResolvedValue(undefined);
  const select = vi.fn();
  const mentions = vi.fn();
  const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(
    async () => {
      const result = await results.shift();
      return Response.json(result);
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: !phone }));
  vi.stubGlobal("fetch", request);
  let show!: ReturnType<typeof useToasts>["actions"]["show"];
  function TestBar() {
    const toasts = useToasts();
    show = toasts.actions.show;
    const command = useCommandBar(
      save,
      false,
      true,
      async () => undefined,
      () => ({}),
      () => ({ projects: new Map(), items: new Map() }),
      vi.fn(),
    );
    return (
      <CommandBar
        command={command}
        toasts={toasts.list}
        dismissToast={toasts.actions.dismiss}
        live
        exitReply={vi.fn()}
        showMentions={mentions}
        changeTarget={({ id }) => ({
          name: "Ship " + id?.toUpperCase(),
          shortName: "Ship",
          project: { ...project, name: id === "a" ? "Alpha" : "Beta" },
          color: "blue",
          select: () => select(id),
        })}
      />
    );
  }
  render(<TestBar />);
  const line = screen.getByRole("textbox");
  function send(text: string) {
    fireEvent.change(line, { target: { value: text } });
    fireEvent.submit(line.closest("form")!);
  }
  return { send, select, mentions, save, request, show };
}

it("turns a phone plan into named rows and sends the unchanged suggestion, then expands and undoes the change", async () => {
  const { send, mentions, save, request } = mount(true, plan, change);
  expect(screen.queryByLabelText("Quick prompts")).toBeNull();
  send("plan tomorrow");
  await screen.findByText("Both unblock the release.");
  expect(
    screen
      .getByText("Ship (Alpha)")
      .querySelector(".chat-dot")
      ?.getAttribute("data-project"),
  ).toBe("blue");
  expect(screen.getByText("Ship (Beta)")).toBeTruthy();
  await waitFor(() => expect(mentions).toHaveBeenCalledWith(["a", "b"]));
  fireEvent.click(screen.getByText("Schedule 2 items"));
  const outcome = await screen.findByText("Scheduled both.");
  expect(JSON.parse(String(request.mock.calls[1][1].body)).text).toBe(
    plan.suggestions[0].text,
  );
  expect(screen.queryByLabelText("Command conversation")).toBeNull();
  fireEvent.click(outcome);
  expect(screen.getByText(change.summary)).toBeTruthy();
  expect(screen.queryByText(/earlier/)).toBeNull();
  expect(document.activeElement).toBe(document.querySelector(".chat-thread"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByLabelText("Command conversation")).toBeNull();
  const restored = screen.getByText("Scheduled both.");
  expect(document.activeElement).toBe(restored);
  fireEvent.click(restored);
  fireEvent.click(screen.getByLabelText("Dismiss"));
  fireEvent.click(screen.getByText("Undo"));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      { type: "UNDO_COMMAND", input: { id: "undo-1" } },
      expect.anything(),
    ),
  );
  expect(await screen.findByText("Command undone.")).toBeTruthy();
});

it("closes a phone reply on inspection, clears radar highlights and keeps Working and Cancel", async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const { send, select, mentions } = mount(true, plan, pending);
  send("plan tomorrow");
  fireEvent.click(await screen.findByText("Ship (Beta)"));
  expect(select).toHaveBeenCalledWith("b");
  await waitFor(() => expect(mentions).toHaveBeenLastCalledWith([]));
  expect(screen.queryByLabelText("Command conversation")).toBeNull();
  send("move Ship");
  expect(await screen.findByLabelText("Working")).toBeTruthy();
  expect(screen.queryByLabelText("Command conversation")).toBeNull();
  resolve({
    summary: "Which project?",
    needsClarification: true,
    options: ["Alpha", "Beta"],
    changes: [],
  });
  fireEvent.click(await screen.findByText("Cancel"));
  expect(screen.queryByText("Which project?")).toBeNull();
});

it("times out completed phone changes, keeps their date and restores Undo from the line", async () => {
  const { send } = mount(true, {
    ...change,
    summary: "Moved “Russian proofreading” to tomorrow.",
  });
  send("move");
  const destination = await screen.findByText("→ tomorrow");
  expect(destination.previousElementSibling?.textContent).toContain(
    "Russian proofreading",
  );
  const line = screen.getByRole("textbox");
  fireEvent.click(screen.getByLabelText("Dismiss result"));
  expect(screen.queryByText("Undo")).toBeNull();
  vi.useFakeTimers();
  fireEvent.click(line);
  expect(screen.getByText("Undo")).toBeTruthy();
  act(() => vi.advanceTimersByTime(8100));
  expect(screen.queryByText("Undo")).toBeNull();
  fireEvent.click(line);
  const strip = screen.getByRole("status");
  fireEvent.touchStart(strip, { touches: [{ clientX: 30, clientY: 20 }] });
  fireEvent.touchEnd(strip, {
    changedTouches: [{ clientX: 160, clientY: 24 }],
  });
  expect(screen.queryByText("Undo")).toBeNull();
  fireEvent.keyDown(line, { key: "ArrowUp" });
  expect(screen.getByText("Undo")).toBeTruthy();
});

it("keeps the desktop conversation, full names, prompt list and original action labels", async () => {
  const { send } = mount(false, plan, change);
  expect(screen.getByLabelText("Quick prompts")).toBeTruthy();
  send("plan tomorrow");
  await screen.findByText(plan.summary);
  expect(screen.getByText("Ship A")).toBeTruthy();
  fireEvent.click(screen.getByText("Schedule these for tomorrow"));
  await screen.findByText(change.summary);
  expect(screen.getByText(/1 earlier/)).toBeTruthy();
  expect(
    document.querySelector(".phone-outcome, .phone-reply-sheet"),
  ).toBeNull();
});

it("shares one phone strip across sheet, menu and command changes without reviving stale actions", async () => {
  const { send, show } = mount(true, change, {
    ...change,
    summary: "Next command.",
  });
  send("schedule both");
  await screen.findByText("Scheduled both.");
  const undo = vi.fn();
  act(() => {
    show({ text: "Moved “Ship A” to Heed.", quiet: true, undo });
  });
  expect(screen.getByText("→ Heed")).toBeTruthy();
  expect(screen.getAllByText("Undo")).toHaveLength(1);
  fireEvent.click(screen.getByText("→ Heed"));
  expect(screen.getByText("Moved “Ship A” to Heed.")).toBeTruthy();
  act(() => {
    show({ text: "Marked Ship B done.", undo });
  });
  expect(screen.getAllByText("Undo")).toHaveLength(1);
  expect(
    screen.getByText("Marked Ship B done.").closest(".phone-outcome"),
  ).toBeTruthy();
  const strip = screen.getByRole("status");
  fireEvent.touchStart(strip, { touches: [{ clientX: 10, clientY: 20 }] });
  fireEvent.touchEnd(strip, {
    changedTouches: [{ clientX: 125, clientY: 20 }],
  });
  expect(screen.queryByText("Undo")).toBeNull();
  vi.useFakeTimers();
  fireEvent.click(screen.getByRole("textbox"));
  expect(screen.getByText("Undo")).toBeTruthy();
  act(() => vi.advanceTimersByTime(8100));
  expect(screen.queryByText("Undo")).toBeNull();
  vi.useRealTimers();
  fireEvent.click(screen.getByRole("textbox"));
  send("another");
  await screen.findByText("Next command.");
  expect(screen.getAllByText("Undo")).toHaveLength(1);
  expect(screen.queryByText("Marked Ship B done.")).toBeNull();
  expect(undo).not.toHaveBeenCalled();
});
