import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Shortcuts } from "./Shortcuts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function press(element: HTMLElement, pointerType: string) {
  const event = createEvent.pointerDown(element);
  Object.defineProperties(event, {
    isPrimary: { value: true },
    button: { value: 0 },
    pointerType: { value: pointerType },
  });
  fireEvent(element, event);
}

function fixture() {
  vi.useFakeTimers();
  const run = vi.fn();
  const fill = vi.fn();
  const tree = (text: string) => (
    <div className="command-prompts">
      <Shortcuts
        entries={[{ label: "Today", text }]}
        run={run}
        manage={vi.fn()}
        fill={fill}
        disabled={false}
      />
    </div>
  );
  const view = render(tree("add release notes"));
  return {
    run,
    fill,
    button: screen.getByRole("button", { name: "Today" }),
    update: (text: string) => view.rerender(tree(text)),
  };
}

it("edits a second desktop press inside the window without running the first", () => {
  const { run, fill, button } = fixture();
  press(button, "mouse");
  fireEvent.click(button, { detail: 1 });
  act(() => vi.advanceTimersByTime(390));
  press(button, "mouse");
  // Even while the second button is held past the first tap's deadline.
  act(() => vi.advanceTimersByTime(220));
  fireEvent.click(button, { detail: 2 });
  expect(fill).toHaveBeenCalledWith('edit shortcut "Today": add release notes');
  expect(run).not.toHaveBeenCalled();
});

it.each([false, true])(
  "keeps or cancels an active touch when settings arrive (changed: %s)",
  (changed) => {
    const { run, fill, button, update } = fixture();
    press(button, "touch");
    act(() => vi.advanceTimersByTime(505));
    update(changed ? "add wrong task" : "add release notes");
    fireEvent.pointerUp(button);
    fireEvent.click(button, { detail: 1 });
    act(() => vi.advanceTimersByTime(550));
    expect(run).not.toHaveBeenCalled();
    if (changed) expect(fill).not.toHaveBeenCalled();
    else
      expect(fill).toHaveBeenCalledWith(
        'edit shortcut "Today": add release notes',
      );
  },
);

it("discards a pending mouse activation when the command changes", () => {
  const { run, button, update } = fixture();
  press(button, "mouse");
  fireEvent.click(button, { detail: 1 });
  update("add wrong task");
  act(() => vi.advanceTimersByTime(550));
  expect(run).not.toHaveBeenCalled();
});
