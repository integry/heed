import { useState } from "react";
import {
  INBOX_PROJECT_ID,
  areaNames,
  assignAreas,
  reverseAreas,
  type Project,
} from "@heedwork/core";
import type { LensProps } from "./lenses";
import "./areas.css";

export function AreaPicker({
  project,
  projects,
  save,
  startItem,
  toasts,
  close,
}: Pick<LensProps, "projects" | "save" | "startItem" | "toasts"> & {
  project: Project;
  close?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (project.id === INBOX_PROJECT_ID) return null;
  async function choose(area: string | null) {
    setOpen(false);
    if (area === (project.area ?? null)) return;
    const input = assignAreas(projects, [{ id: project.id, area }]);
    setBusy(true);
    try {
      await save({ type: "SET_AREAS", input });
      toasts.show({
        text: area
          ? "Moved " + project.name + " to " + area + "."
          : "Removed " + project.name + " from its Area.",
        undo: () => {
          void save({ type: "SET_AREAS", input: reverseAreas(input) }).catch(
            () => {},
          );
        },
      });
      close?.();
    } catch {
      /* The connection displays save errors. */
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="area-picker">
      <button
        disabled={busy}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Area · {project.area ?? "Unassigned"} ▾
      </button>
      {open && (
        <div>
          {areaNames(projects).map((name) => (
            <button
              type="button"
              key={name}
              onClick={() => void choose(name)}
              aria-pressed={name === project.area}
            >
              {name}
            </button>
          ))}
          {project.area && (
            <button type="button" onClick={() => void choose(null)}>
              Unassigned
            </button>
          )}
          {startItem && (
            <button
              type="button"
              onClick={() => {
                if (startItem("put " + project.name + " in ")) {
                  setOpen(false);
                  close?.();
                }
              }}
            >
              New area…
            </button>
          )}
        </div>
      )}
    </div>
  );
}
