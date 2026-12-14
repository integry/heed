import { useEffect, useRef, useState } from "react";
import type { ShortcutList } from "@heedwork/core";

type Gesture = {
  index: number;
  x: number;
  scroll: number;
  held: boolean;
  moved: boolean;
};
export function Shortcuts({
  entries,
  disabled,
  run,
  fill,
}: {
  entries: ShortcutList;
  disabled: boolean;
  run: (command: string) => void;
  fill: (text: string) => void;
}) {
  const timer = useRef<number>(undefined);
  const drag = useRef<number>(undefined);
  const touch = useRef<Gesture>(undefined);
  const [target, setTarget] = useState<number>();
  const suppress = useRef(false);
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      drag.current = undefined;
      touch.current = undefined;
    },
    [entries, disabled],
  );
  const quote = (index: number) => JSON.stringify(entries[index].label);
  function move(from: number, to: number) {
    setTarget(undefined);
    if (disabled || from === to || to < 0 || to >= entries.length) return;
    const previous = to > from ? to : to - 1;
    run(
      previous < 0
        ? "put " + quote(from) + " first"
        : "move " + quote(from) + " after " + quote(previous),
    );
  }
  function edit(index: number) {
    window.clearTimeout(timer.current);
    fill("edit shortcut " + quote(index) + ": " + entries[index].text);
  }
  return (
    <>
      {entries.map(({ text, label }, index) => (
        <span
          className="shortcut"
          key={label}
          data-shortcut-index={index}
          data-target={target === index || undefined}
          onDragOver={(event) => {
            if (drag.current !== undefined) {
              event.preventDefault();
              setTarget(index);
            }
          }}
          onDrop={(event) => {
            if (drag.current !== undefined) {
              event.preventDefault();
              move(drag.current, index);
              drag.current = undefined;
            }
          }}
        >
          <button
            type="button"
            className="prompt-pill"
            title={text}
            disabled={disabled}
            draggable={!disabled}
            onDragStart={(event) => {
              window.clearTimeout(timer.current);
              drag.current = index;
              event.dataTransfer?.setData("text/plain", label);
            }}
            onDragEnd={() => {
              drag.current = undefined;
              setTarget(undefined);
            }}
            onKeyDown={(event) => {
              if (
                !event.altKey ||
                !["ArrowLeft", "ArrowRight"].includes(event.key)
              )
                return;
              event.preventDefault();
              move(index, index + (event.key === "ArrowLeft" ? -1 : 1));
            }}
            onPointerDown={(event) => {
              suppress.current = false;
              window.clearTimeout(timer.current);
              if (event.pointerType !== "touch") return;
              const strip = event.currentTarget.closest(".command-prompts")!;
              const gesture: Gesture = {
                index,
                x: event.clientX,
                scroll: strip.scrollLeft,
                held: false,
                moved: false,
              };
              touch.current = gesture;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              timer.current = window.setTimeout(() => {
                gesture.held = true;
                setTarget(index);
              }, 450);
            }}
            onPointerMove={(event) => {
              const state = touch.current;
              if (
                !state ||
                event.pointerType !== "touch" ||
                (Math.abs(event.clientX - state.x) < 6 && !state.moved)
              )
                return;
              state.moved = true;
              if (!state.held) {
                window.clearTimeout(timer.current);
                event.currentTarget.closest(".command-prompts")!.scrollLeft =
                  state.scroll + state.x - event.clientX;
                return;
              }
              const over = document
                .elementFromPoint(event.clientX, event.clientY)
                ?.closest<HTMLElement>("[data-shortcut-index]");
              if (over) setTarget(Number(over.dataset.shortcutIndex));
            }}
            onPointerCancel={() => {
              window.clearTimeout(timer.current);
              touch.current = undefined;
              setTarget(undefined);
            }}
            onPointerUp={() => {
              const state = touch.current;
              if (!state) return;
              window.clearTimeout(timer.current);
              touch.current = undefined;
              suppress.current = state.moved || state.held;
              if (state.held) {
                if (state.moved) move(state.index, target ?? state.index);
                else edit(state.index);
              }
              setTarget(undefined);
            }}
            onContextMenu={(event) => {
              if (touch.current) event.preventDefault();
            }}
            onDoubleClick={() => edit(index)}
            onClick={(event) => {
              if (suppress.current && event.detail) {
                suppress.current = false;
                return;
              }
              if (event.shiftKey) {
                fill(text);
                return;
              }
              // Do not execute a command on the first click of an edit.
              if (event.detail === 0) {
                run(text);
                return;
              }
              window.clearTimeout(timer.current);
              if (event.detail === 1)
                timer.current = window.setTimeout(() => run(text), 350);
            }}
          >
            {label}
          </button>
          <button
            type="button"
            aria-label={"Remove shortcut " + label}
            disabled={disabled}
            className="shortcut-remove"
            onClick={() => run("remove shortcut " + quote(index))}
          >
            ×
          </button>
        </span>
      ))}
      <button
        type="button"
        className="prompt-pill shortcut-add"
        aria-label="Add shortcut"
        disabled={disabled}
        onClick={() => fill("save shortcut: ")}
      >
        ＋
      </button>
    </>
  );
}
