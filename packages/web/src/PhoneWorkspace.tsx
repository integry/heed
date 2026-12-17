import { useState, type ReactNode } from "react";
import type { CanvasItem, Project } from "@heedwork/core";
import {
  agentSummaries,
  connectedAgents,
  useConnections,
} from "./agent-status";
import { asker } from "./agent-state";
import { Panel } from "./workspace-controls";
import { badgeProject, ProjectBadge } from "./ProjectBadge";
import {
  flattenRows,
  listTitle,
  needsReason,
  type selectWorkspace,
} from "./workspace-view";
import type { PhoneTab } from "./phone-layout";
type Day = ReturnType<typeof selectWorkspace>;
const places = {
  week: "This week",
  later: "Later",
  backlog: "Backlog",
  done: "Done today",
};
export type PhonePlace = keyof typeof places | "needs";
function rows(day: Day, place: PhonePlace) {
  return place === "later" || place === "backlog"
    ? day[place]
    : day.groups[place];
}
export function PhoneHeader({
  areas = [],
  area,
  chooseArea,
  day,
  items,
  now,
  connectedCount,
  showConnections,
  tab,
  choose,
  finished,
  toggle,
  showPlace,
  review,
  open,
  account,
  backToRadar,
  loading,
}: {
  areas?: string[];
  area?: string | null;
  chooseArea?: (name: string | null) => void;
  day: Day;
  items: ReadonlyMap<string, CanvasItem>;
  now: number;
  connectedCount?: number;
  showConnections: boolean;
  tab: PhoneTab;
  choose?: (tab: PhoneTab) => void;
  finished: boolean;
  toggle: () => void;
  showPlace: (place: PhonePlace) => void;
  review: () => void;
  open: (kind: "agents" | "guidance" | "host" | "history" | "hidden") => void;
  /**
   * The host's account row and menu, at the top of the drawer. With it,
   * Settings lives in that menu instead of the drawer's own list.
   */
  account?: (closeDrawer: () => void) => ReactNode;
  backToRadar?: () => void;
  loading: boolean;
}) {
  const [drawer, setDrawer] = useState(false);
  const active = agentSummaries(items.values(), now).some((a) =>
    ["stalled", "waiting", "working"].includes(a.state),
  );
  const connections = useConnections(
    showConnections && !loading && (drawer || active),
    connectedCount,
  );
  const agents = connectedAgents(items.values(), now, connections);
  const count = (state: string) =>
    agents.filter((agent) => agent.state === state).length;
  const stalled = count("stalled"),
    waiting = count("waiting");
  const total = connections
    ? agents.length
    : Math.max(
        connectedCount ?? agents.length,
        stalled + waiting + count("working"),
      );
  const idle = Math.max(
    0,
    total - stalled - waiting - count("working") - count("blocked"),
  );
  const status = stalled
    ? stalled + " stalled"
    : waiting
      ? waiting + " waiting"
      : idle
        ? idle + " idle"
        : "";
  function go(action: () => void) {
    setDrawer(false);
    action();
  }
  function link(place: keyof typeof places) {
    return (
      <button type="button" onClick={() => go(() => showPlace(place))}>
        {places[place]} <span>{flattenRows(rows(day, place)).length}</span>
      </button>
    );
  }
  return (
    <>
      <button
        className="phone-menu"
        type="button"
        aria-label="Open menu"
        aria-haspopup="dialog"
        aria-expanded={drawer}
        disabled={loading}
        onClick={() => setDrawer(true)}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <path d="M2 5h16M2 10h16M2 15h16" />
        </svg>
      </button>
      <span className="wordmark">
        heed{area && <span className="phone-area-name">{area}</span>}
      </span>
      {!loading &&
      showConnections &&
      !status &&
      connectedCount === 0 &&
      items.size > 0 ? (
        <button
          type="button"
          className="phone-status phone-connect"
          onClick={() => open("agents")}
        >
          Connect an agent
        </button>
      ) : (
        !loading &&
        status && (
          <button
            className="phone-status"
            type="button"
            data-urgent={Boolean(stalled || waiting)}
            onClick={() => open("agents")}
          >
            <span aria-hidden="true">● </span>
            {status}
          </button>
        )
      )}
      {choose && (
        <button
          className="phone-switch"
          type="button"
          onClick={() => choose(tab === "list" ? "radar" : "list")}
        >
          {tab === "list" ? "Radar" : "List"}
        </button>
      )}
      {drawer && (
        <Panel
          title="heed"
          className="phone-drawer"
          close={() => setDrawer(false)}
        >
          {account?.(() => setDrawer(false))}
          {areas.length > 0 && chooseArea && (
            <nav aria-label="Area">
              <div className="phone-area-row">
                <strong>Area</strong>
                {[null, ...areas].map((value) => (
                  <button
                    type="button"
                    aria-pressed={value === area}
                    key={value === null ? "all" : "area:" + value}
                    onClick={() => go(() => chooseArea(value))}
                  >
                    {value ?? "All"}
                  </button>
                ))}
              </div>
            </nav>
          )}
          <nav aria-label="Places">
            {backToRadar && (
              <button type="button" onClick={() => go(backToRadar)}>
                Back to Radar
              </button>
            )}
            {link("week")}
            {link("later")}
            {link("backlog")}
            <button
              type="button"
              disabled={!day.rolledOver.size}
              onClick={() => go(review)}
            >
              Rolled over <span>{day.rolledOver.size} · Review</span>
            </button>
            {link("done")}
            <button type="button" onClick={() => go(() => open("history"))}>
              History
            </button>
            {day.counts.hidden > 0 && (
              <button type="button" onClick={() => go(() => open("hidden"))}>
                Hidden items <span>· {day.counts.hidden}</span>
              </button>
            )}
          </nav>
          <nav aria-label="Settings">
            <button type="button" onClick={() => go(() => open("agents"))}>
              Agents{" "}
              <span>
                {total}
                {status && " · " + status}
              </span>
            </button>
            <button type="button" onClick={() => go(() => open("guidance"))}>
              Guidance
            </button>
            <button
              type="button"
              role="switch"
              aria-checked={finished}
              onClick={toggle}
            >
              Show finished items
              <span className="phone-switch-track" />
            </button>
            {!account && (
              <button type="button" onClick={() => go(() => open("host"))}>
                Settings
              </button>
            )}
          </nav>
        </Panel>
      )}
    </>
  );
}
export function PhoneList({
  day,
  projects,
  now,
  place,
  showPlace,
  select,
  suggestions,
}: {
  day: Day;
  projects: ReadonlyMap<string, Project>;
  now: number;
  place: PhonePlace | null;
  showPlace: (place: PhonePlace | null) => void;
  select: (id: string) => void;
  /** Agents' suggestions chip, at the end of the day's list. */
  suggestions?: ReactNode;
}) {
  const needs = flattenRows(day.groups.needs),
    next = flattenRows(place ? rows(day, place) : day.groups.today);
  const questions = place === "needs" ? needs : place ? [] : needs.slice(0, 2);
  const more = needs.length - questions.length;
  return (
    <aside aria-label="Day stream" className="phone-list">
      {place && (
        <div className="phone-place">
          <button type="button" onClick={() => showPlace(null)}>
            ‹ Today
          </button>
          <h1>
            {place === "needs" ? "Needs you" : places[place]} · {next.length}
          </h1>
        </div>
      )}
      {questions.length > 0 && (
        <section className="phone-questions" aria-label="Needs you">
          {questions.map((item) => {
            const project = badgeProject(item.project_id, projects);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => select(item.id)}
              >
                {project && <ProjectBadge project={project} />}
                <span>
                  <strong>{listTitle(item)}</strong>
                  <span>
                    {item.handoff_note?.trim()
                      ? asker(item) + ": " + item.handoff_note
                      : needsReason(item, now)}
                  </span>
                </span>
                <span aria-hidden="true">›</span>
              </button>
            );
          })}
          {more > 0 && (
            <button
              type="button"
              className="phone-more"
              onClick={() => showPlace("needs")}
            >
              <strong>
                {more} more {more === 1 ? "question" : "questions"}
              </strong>
              <span aria-hidden="true">›</span>
            </button>
          )}
        </section>
      )}
      {place !== "needs" && (
        <section
          aria-label={place ? places[place] : "Up next"}
          className="phone-up-next"
        >
          {!place && next.length > 0 && <h2>Up next · {next.length}</h2>}
          {next.map((item) => (
            <button
              type="button"
              key={item.id}
              title={item.title}
              aria-label={item.title}
              onClick={() => select(item.id)}
            >
              <span
                className="chat-dot"
                data-project={badgeProject(item.project_id, projects)?.color}
              />
              {listTitle(item)}
            </button>
          ))}
        </section>
      )}
      {!next.length && (place || !needs.length) && (
        <p className="empty">
          {place ? "Nothing here." : "Nothing else for today."}
        </p>
      )}
      {!place && suggestions}
    </aside>
  );
}
