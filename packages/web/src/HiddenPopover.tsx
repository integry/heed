import type { CanvasItem, Project } from "@heedwork/core";
import { useEffect, useId, useRef, useState } from "react";

/**
 * The count line's "N hidden": a button that opens a popover listing every
 * hidden project and item, and every project left off the radar for having
 * nothing on it ("Inbox (empty)"), each with Show. The count and the list
 * come from the same entries, so they always agree.
 */
export function HiddenPopover({
  label,
  hidden,
  projects,
  showProject,
  showItem,
  showEmptyProject,
  openItem,
}: {
  /** "2 hidden". */
  label: string;
  hidden: { projects: Project[]; items: CanvasItem[]; empty?: Project[] };
  projects: ReadonlyMap<string, Project>;
  /** Absent while the workspace can't be edited. */
  showProject?: (id: string) => void;
  showItem?: (id: string) => void;
  /** Gives an empty project its radar slice back, on this device. */
  showEmptyProject?: (id: string) => void;
  /** Opens a hidden item's card. */
  openItem: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;
    root.current
      ?.querySelector<HTMLElement>(".hidden-popover button:not(:disabled)")
      ?.focus();
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    // Before the workspace's own Escape handling, which leaves item views.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  // Showing the last entry leaves nothing to list.
  const emptyProjects = hidden.empty ?? [];
  const empty =
    !hidden.projects.length && !hidden.items.length && !emptyProjects.length;
  const projectRows = [
    ...hidden.projects.map((project) => ({
      project,
      name: project.name,
      show: showProject,
    })),
    ...emptyProjects.map((project) => ({
      project,
      name: `${project.name} (empty)`,
      show: showEmptyProject,
    })),
  ];
  useEffect(() => {
    if (empty) setOpen(false);
  }, [empty]);

  return (
    <span className="hidden-popover-anchor" ref={root}>
      <button
        ref={button}
        type="button"
        className="day-counts-hidden"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </button>
      {open && (
        <div
          id={popoverId}
          className="hidden-popover"
          role="dialog"
          aria-label="Hidden"
        >
          {projectRows.length > 0 && (
            <section aria-label="Hidden projects">
              <h3>Projects</h3>
              <ul>
                {projectRows.map(({ project, name, show }) => (
                  <li key={project.id}>
                    <span className="hidden-popover-name">{name}</span>
                    <button
                      type="button"
                      aria-label={`Show ${name}`}
                      disabled={!show}
                      onClick={() => show?.(project.id)}
                    >
                      Show
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {hidden.items.length > 0 && (
            <section aria-label="Hidden items">
              <h3>Items</h3>
              <ul>
                {hidden.items.map((item) => {
                  const project = projects.get(item.project_id);
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="hidden-popover-name"
                        onClick={() => {
                          setOpen(false);
                          openItem(item.id);
                        }}
                      >
                        {item.title}
                        {project?.hidden === 1 && (
                          <small> · in hidden {project.name}</small>
                        )}
                      </button>
                      <button
                        type="button"
                        aria-label={`Show ${item.title}`}
                        disabled={!showItem}
                        onClick={() => showItem?.(item.id)}
                      >
                        Show
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      )}
    </span>
  );
}
