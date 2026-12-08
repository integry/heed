import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  bandName,
  dependencyPaths,
  INBOX_PROJECT_ID,
  projectColor,
  resolveProjectColors,
  type Band,
  type CanvasItem,
  type Dependency,
  type Project,
} from "@heedwork/core";

export interface DependencyPick {
  sourceId: string;
  direction: "needs" | "unblocks";
}

/** A new edge cycles if the proposed prerequisite already reaches its dependent. */
export function dependencyPickExclusions(
  { sourceId, direction }: DependencyPick,
  dependencies: readonly Dependency[],
) {
  const neighbors = new Map<string, string[]>();
  const excluded = new Set<string>();
  for (const { item_id, blocked_by_id } of dependencies) {
    // For "needs", walk the graph in reverse to find what depends on the
    // source. For "unblocks", find what the source already depends on.
    const [from, to] =
      direction === "needs"
        ? [blocked_by_id, item_id]
        : [item_id, blocked_by_id];
    const adjacent = neighbors.get(from);
    if (adjacent) adjacent.push(to);
    else neighbors.set(from, [to]);
    if (to === sourceId) excluded.add(from);
  }
  for (const id of dependencyPaths(
    sourceId,
    (id) => neighbors.get(id) ?? [],
  ).keys())
    excluded.add(id);
  return excluded;
}

export function DependencyPicker({
  direction,
  title,
  targets,
  projects,
  bands,
  pick,
  done,
}: {
  direction: DependencyPick["direction"];
  title: string;
  targets: readonly CanvasItem[];
  projects: readonly Project[];
  bands: ReadonlyMap<string, Band | null>;
  pick: (item: CanvasItem) => void;
  done: () => void;
}) {
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const banner = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    banner.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  useLayoutEffect(() => {
    if (searching) search.current?.focus({ preventScroll: true });
  }, [searching]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        if (query) setQuery("");
        else done();
        return;
      }
      if (
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        !/^\p{L}$/u.test(event.key) ||
        (document.activeElement instanceof Element &&
          document.activeElement.closest(
            "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
          ))
      )
        return;
      event.preventDefault();
      setSearching(true);
      setQuery(event.key);
      search.current?.focus({ preventScroll: true });
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [done, query]);

  const term = query.trim().toLowerCase();
  const matches = term
    ? targets
        .filter(({ title }) => title.toLowerCase().includes(term))
        .slice(0, 6)
    : [];
  const colors = useMemo(() => resolveProjectColors(projects), [projects]);

  return (
    <div
      ref={banner}
      className="radar-picker"
      aria-label="Pick a dependency"
      role="group"
    >
      <div className="radar-picker-bar">
        <p>
          {direction === "needs" ? (
            <>
              Pick what <strong>{title}</strong> needs first
            </>
          ) : (
            <>
              Pick what waits on <strong>{title}</strong>
            </>
          )}
          {" · Esc to cancel"}
        </p>
        {!searching && (
          <button
            className="subtle"
            type="button"
            onClick={() => setSearching(true)}
          >
            Search
          </button>
        )}
        <button className="subtle" type="button" onClick={done}>
          Done
        </button>
      </div>
      {searching && (
        <input
          ref={search}
          type="search"
          aria-label="Find an item to link"
          placeholder="Find an item"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {term && (
        <div className="radar-picker-results" aria-label="Matching items">
          {matches.length === 0 && <small>No matching items.</small>}
          {matches.map((item) => {
            const project = projects.find(({ id }) => id === item.project_id);
            const color =
              project && project.id !== INBOX_PROJECT_ID
                ? projectColor(project, colors)
                : undefined;
            const band = bands.get(item.id);
            const schedule = band ? bandName(band) : "Unscheduled";
            return (
              <button
                className="subtle"
                type="button"
                key={item.id}
                aria-label={`${item.title} · ${project?.name ?? "Inbox"} · ${schedule}`}
                onClick={() => pick(item)}
              >
                <span
                  className="selected-link-dot"
                  data-project={color}
                  aria-hidden="true"
                />
                <span>{item.title}</span>
                <small>{schedule}</small>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
