import { useApi } from "./api";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  INBOX_PROJECT_ID,
  ReopenBodySchema,
  projectCode,
  projectColor,
  type HistoryItem,
  type HistoryPage,
  type ProjectColor,
} from "@heedwork/core";
import type { Project } from "@heedwork/core";
import {
  ProjectBadge,
  useProjectColors,
  type BadgeProject,
} from "./ProjectBadge";

/** How long typing in the search field settles before history is fetched. */
export const HISTORY_SEARCH_DELAY_MS = 250;

interface HistoryProps {
  projects: readonly Project[];
  timezone: string;
  live: boolean;
  openIds: ReadonlySet<string>;
  pendingIds: ReadonlySet<string>;
  reopen: (id: string, reason: string) => boolean;
}

function HistoryRow({
  item,
  project,
  timezone,
  live,
  pending,
  reopen,
}: {
  item: HistoryItem;
  project?: BadgeProject;
  timezone: string;
  live: boolean;
  pending: boolean;
  reopen: HistoryProps["reopen"];
}) {
  const [editing, setEditing] = useState(false);
  const [reason, setReason] = useState("");
  const valid = ReopenBodySchema.safeParse({ reason: reason.trim() }).success;
  const date = new Date(item.history_at);
  const cancelled = item.status !== "done";
  return (
    <li className="history-row" data-status={item.status}>
      <div className="history-row-heading">
        <div className="history-row-text">
          <p className="item-title">{item.title}</p>
          <p className="stream-meta">
            {project && (
              <span className="history-row-project">
                <ProjectBadge project={project} />
                <span>{project.name}</span>
              </span>
            )}
            <span className={cancelled ? "history-status-badge" : undefined}>
              {cancelled ? "Cancelled" : "Done"}
            </span>
            <time dateTime={item.history_at}>
              {date.toLocaleDateString(undefined, {
                dateStyle: "medium",
                timeZone: timezone,
              })}
            </time>
          </p>
        </div>
        {!editing && (
          <button
            className="subtle history-reopen"
            type="button"
            onClick={() => setEditing(true)}
          >
            Reopen
          </button>
        )}
      </div>
      {editing && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && live && !pending) reopen(item.id, reason.trim());
          }}
        >
          <label>
            Reason for reopening
            <textarea
              rows={2}
              value={reason}
              required
              disabled={pending}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="dialog-actions">
            <button
              className="subtle"
              type="button"
              disabled={pending}
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
            <button className="primary" disabled={!valid || !live || pending}>
              {pending ? "Reopening…" : "Reopen item"}
            </button>
          </div>
        </form>
      )}
    </li>
  );
}

function HistoryResults({
  query,
  project,
  badges,
  timezone,
  live,
  openIds,
  pendingIds,
  reopen,
}: HistoryProps & {
  query: string;
  project: string;
  badges: ReadonlyMap<string, BadgeProject>;
}) {
  const { getJson } = useApi();
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [request, setRequest] = useState<{ before?: string }>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const more = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (project) params.set("project", project);
    if (request.before) params.set("before", request.before);
    async function load() {
      try {
        const next = await getJson<HistoryPage>(
          `/api/history?${params}`,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setPage((previous) => {
          const items = new Map(previous?.items.map((item) => [item.id, item]));
          for (const item of next.items) items.set(item.id, item);
          return {
            items: [...items.values()],
            next_before:
              next.next_before === request.before ? null : next.next_before,
          };
        });
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [getJson, project, query, request]);

  useEffect(() => {
    const button = more.current;
    if (
      !button ||
      loading ||
      error ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        observer.disconnect();
        button.click();
      }
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, [page, loading, error]);

  function loadMore(before?: string) {
    setError(false);
    setLoading(true);
    setRequest({ before });
  }

  const rows = page?.items.filter((item) => !openIds.has(item.id)) ?? [];
  return (
    <div className="history-results">
      <ul className="item-list">
        {rows.map((item) => (
          <HistoryRow
            key={item.id}
            item={item}
            project={badges.get(item.project_id)}
            timezone={timezone}
            live={live}
            pending={pendingIds.has(item.id)}
            reopen={reopen}
          />
        ))}
      </ul>
      {loading && (
        <p className="stream-empty" role="status">
          Loading history…
        </p>
      )}
      {error && (
        <div className="stream-empty">
          <p role="alert">Couldn’t load history.</p>
          <button
            type="button"
            className="subtle"
            onClick={() => loadMore(request.before)}
          >
            Retry
          </button>
        </div>
      )}
      {!loading && !error && rows.length === 0 && !page?.next_before && (
        <p className="stream-empty">
          {query || project
            ? "No history matches these filters."
            : "No completed or cancelled items yet."}
        </p>
      )}
      {!loading && !error && page?.next_before && (
        <button
          type="button"
          className="subtle"
          ref={more}
          onClick={() => loadMore(page.next_before!)}
        >
          Load more
        </button>
      )}
    </div>
  );
}

/**
 * Each project's badge for History's chips and rows, in the colour the radar
 * draws it (the workspace's one colour map); Inbox is the neutral "IN".
 */
function badgesOf(
  projects: readonly Project[],
  colors: ReadonlyMap<string, ProjectColor>,
) {
  return new Map<string, BadgeProject>(
    projects.map((project) => [
      project.id,
      project.id === INBOX_PROJECT_ID
        ? { name: project.name, code: "IN" }
        : {
            name: project.name,
            code: projectCode(project),
            color: projectColor(project, colors),
            logo: project.logo,
          },
    ]),
  );
}

/**
 * The history dialog's body. The dialog's own title and close control are its
 * only ones; the search filters as you type, after a short pause, so a word
 * costs one request rather than one per key.
 */
export function StreamHistory(props: HistoryProps) {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [projectId, setProject] = useState("");
  const project = props.projects.some(({ id }) => id === projectId)
    ? projectId
    : "";
  const colors = useProjectColors(props.projects);
  const badges = useMemo(
    () => badgesOf(props.projects, colors),
    [props.projects, colors],
  );
  useEffect(() => {
    const next = draft.trim();
    if (next === query) return;
    const timer = setTimeout(() => setQuery(next), HISTORY_SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [draft, query]);
  return (
    <>
      <form
        className="history-filters"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(draft.trim());
        }}
      >
        <label>
          <span className="sr-only">Search history</span>
          <input
            type="search"
            data-autofocus
            placeholder="Search history"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </label>
      </form>
      <div
        className="history-projects"
        role="group"
        aria-label="Filter history by project"
      >
        {[{ id: "", name: "All projects" }, ...props.projects].map(
          ({ id, name }) => {
            const badge = badges.get(id);
            return (
              <button
                key={id}
                type="button"
                className="history-project-chip"
                aria-pressed={id === project}
                onClick={() => setProject(id)}
              >
                {badge && <ProjectBadge project={badge} />}
                <span>{name}</span>
              </button>
            );
          },
        )}
      </div>
      <HistoryResults
        key={JSON.stringify([query, project])}
        query={query}
        project={project}
        badges={badges}
        {...props}
      />
    </>
  );
}
