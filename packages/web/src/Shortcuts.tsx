import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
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
  activationScope,
  disabled,
  run,
  manage,
  fill,
}: {
  entries: ShortcutList;
  /** Selection/editor identity; changing it cancels rather than retargeting. */
  activationScope?: string;
  disabled: boolean;
  run: (command: string) => void;
  manage: (command: string) => void;
  fill: (text: string) => void;
}) {
  const revision = JSON.stringify([activationScope, entries]);
  const hold = useRef<number>(undefined);
  const click = useRef<{ index: number; timer: number }>(undefined);
  const press = useRef<{ index: number; revision: string; edit: boolean }>(
    undefined,
  );
  const runCurrent = useEffectEvent(run);
  const clearClick = () => {
    window.clearTimeout(click.current?.timer);
    click.current = undefined;
  };
  const drag = useRef<number>(undefined);
  const touch = useRef<Gesture>(undefined);
  const [target, setTarget] = useState<number>();
  const suppress = useRef(false);
  const touchPress = useRef(false);
  // An interrupted physical press must have a fresh pointerdown before
  // its release can activate a shortcut. Keyboard activations are separate.
  useLayoutEffect(() => {
    setTarget(undefined);
    return () => {
      clearClick();
      window.clearTimeout(hold.current);
      drag.current = undefined;
      touch.current = undefined;
      press.current = undefined;
    };
  }, [revision, disabled]);
  const quote = (index: number) => JSON.stringify(entries[index].label);
  function move(from: number, to: number) {
    setTarget(undefined);
    if (disabled || from === to || to < 0 || to >= entries.length) return;
    const previous = to > from ? to : to - 1;
    manage(
      previous < 0
        ? "put " + quote(from) + " first"
        : "move " + quote(from) + " after " + quote(previous),
    );
  }
  function edit(index: number) {
    window.clearTimeout(hold.current);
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
              window.clearTimeout(hold.current);
              clearClick();
              press.current = undefined;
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
              if (!event.isPrimary || event.button !== 0) return;
              const edit =
                event.pointerType !== "touch" &&
                !event.shiftKey &&
                click.current?.index === index;
              if (edit) clearClick();
              press.current = { index, revision, edit };
              suppress.current = false;
              window.clearTimeout(hold.current);
              touchPress.current = event.pointerType === "touch";
              if (!touchPress.current) return;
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
              hold.current = window.setTimeout(() => {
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
                window.clearTimeout(hold.current);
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
              press.current = undefined;
              window.clearTimeout(hold.current);
              touch.current = undefined;
              setTarget(undefined);
            }}
            onPointerUp={() => {
              const state = touch.current;
              if (!state) return;
              window.clearTimeout(hold.current);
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
            onClick={(event) => {
              const started = press.current;
              if (event.detail !== 0) {
                press.current = undefined;
                if (
                  suppress.current ||
                  started?.revision !== revision ||
                  started.index !== index
                )
                  return;
              }
              if (event.shiftKey || event.detail === 0 || touchPress.current) {
                clearClick();
                if (event.shiftKey) fill(text);
                else run(text);
                return;
              }
              // Run and edit share one timer instead of mixing our window
              // with the OS/browser's unrelated native dblclick threshold.
              if (started?.edit) {
                clearClick();
                edit(index);
                return;
              }
              clearClick();
              click.current = {
                index,
                timer: window.setTimeout(() => {
                  click.current = undefined;
                  runCurrent(text);
                }, 500),
              };
            }}
          >
            {label}
          </button>
          <button
            type="button"
            aria-label={"Remove shortcut " + label}
            disabled={disabled}
            className="shortcut-remove"
            onClick={() => manage("remove shortcut " + quote(index))}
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
