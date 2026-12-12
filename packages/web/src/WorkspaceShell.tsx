/**
 * The cold start's shell (see "Cold start" in the architecture spec): from
 * the first paint, through the session check and until the first snapshot,
 * the page shows the loaded app's layout at its final geometry with quiet
 * placeholders in place of anything the data decides. Nothing here says
 * anything about the workspace: no headline, agent count, hint links or
 * first-run card, only shapes, so nothing has to be taken back.
 */
import type { CanvasItem } from "@heedwork/core";
import { Microphone } from "./CommandBar";
import { voiceAvailable } from "./command-voice";
import { LargeViewControls, useLargeView } from "./LargeView";
import type { Lens } from "./lenses";
import { readPhoneTab, usePhone, type PhoneTab } from "./phone-layout";
import type { SaveMutation } from "./workspace-controls";
import type { Toasts } from "./toasts";

/** The headline's slot: a muted bar of the headline's height. */
export function HeadlinePlaceholder() {
  return (
    <>
      <span className="sr-only">Loading your workspace…</span>
      <span className="shell-bar shell-headline" aria-hidden="true" />
    </>
  );
}

/** The counts line's slot under the headline. */
export function CountsPlaceholder() {
  return <span className="shell-bar shell-counts" aria-hidden="true" />;
}

/** The agent pill's room in the header. */
export function AgentPillPlaceholder() {
  return <span className="shell-bar shell-pill" aria-hidden="true" />;
}

/**
 * The right column while loading: soft card shapes at its final width (on a
 * desktop, placeholder lines in the one full-height rail card), and on a
 * phone's List view (where the radar is not shown) the quiet status of a
 * slow load.
 */
export function StreamPlaceholder({ status }: { status?: string }) {
  return (
    <aside
      className="attention-stream"
      aria-label="Day stream"
      aria-busy="true"
      data-loading=""
    >
      <div className="shell-card" data-size="large" aria-hidden="true">
        <span className="shell-bar shell-card-title" />
        <span className="shell-bar shell-card-line" />
        <span className="shell-bar shell-card-line" data-short="" />
      </div>
      <div className="shell-card" aria-hidden="true">
        <span className="shell-bar shell-card-title" />
        <span className="shell-bar shell-card-line" />
        <span className="shell-bar shell-card-line" />
        <span className="shell-bar shell-card-line" data-short="" />
      </div>
      <div className="shell-card" data-size="small" aria-hidden="true">
        <span className="shell-bar shell-card-title" />
        <span className="shell-bar shell-card-line" data-short="" />
      </div>
      {status && (
        <p className="shell-stream-status" role="status">
          {status}
        </p>
      )}
    </aside>
  );
}

/** The List | Radar switch, which keeps its row from the first paint. */
export function PhoneTabs({
  tab,
  choose,
}: {
  tab: PhoneTab;
  choose?: (tab: PhoneTab) => void;
}) {
  return (
    <div className="phone-tabs" role="tablist" aria-label="View">
      {(["list", "radar"] as const).map((option) => (
        <button
          key={option}
          type="button"
          role="tab"
          aria-selected={tab === option}
          disabled={!choose}
          onClick={() => choose?.(option)}
        >
          {option === "list" ? "List" : "Radar"}
        </button>
      ))}
    </div>
  );
}

const ignore = () => {};
const noItems: ReadonlyMap<string, CanvasItem> = new Map();
const noToasts: Toasts = { show: () => 0, dismiss: ignore, clear: ignore };
const noSave: SaveMutation = () => new Promise(() => {});

/**
 * The page while the session is checked: the workspace's layout with every
 * slot a placeholder and the radar loading, the same boxes the workspace
 * shows until its first snapshot, so going from one to the other moves
 * nothing. A non-radar first lens keeps its room empty.
 */
export function SessionShell({ lens, status }: { lens: Lens; status: string }) {
  const phone = usePhone();
  const view = useLargeView(lens.id === "radar");
  // A notification opens the inspector, so reserve the full rail immediately.
  const stack =
    view.large &&
    !view.pinned &&
    !new URLSearchParams(window.location.search).get("item");
  const tab = readPhoneTab();
  const now = Date.now();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(now);
  // As in the workspace: in the header row on a desktop, in the list on a
  // phone.
  const daySentence = (
    <div className="day-sentence">
      <h1 aria-busy="true">
        <HeadlinePlaceholder />
      </h1>
      <p className="day-counts">
        <CountsPlaceholder />
      </p>
    </div>
  );
  const Radar = lens.id === "radar" ? lens.component : undefined;
  const radarShown = !phone || tab === "radar";
  return (
    <div
      className="attention-app"
      data-view={view.large ? "large" : undefined}
      data-phone-tab={phone ? tab : undefined}
      data-cold-start="loading"
    >
      <header className="attention-header">
        {/* The workspace menu's trigger, inert until the workspace loads, so
            the wordmark does not move when it comes. */}
        <div className="wordmark-menu">
          <span className="wordmark-trigger" data-inert>
            <span className="wordmark">heed</span>
            <span className="wordmark-caret" aria-hidden="true">
              ▾
            </span>
          </span>
        </div>
        {!phone && daySentence}
        <div className="attention-meta">
          <AgentPillPlaceholder />
          <time>{date}</time>
        </div>
      </header>
      {phone && <PhoneTabs tab={tab} />}
      <main className="attention-stage" data-stack={stack || undefined}>
        <section
          className="attention-field"
          data-lens={lens.id}
          aria-label={lens.id === "radar" ? "Attention field" : lens.label}
        >
          {phone && daySentence}
          <div className="attention-lens">
            {Radar && (
              <Radar
                radarFrame={stack ? "stack" : view.large ? "large" : "normal"}
                viewControls={
                  view.available ? <LargeViewControls view={view} /> : undefined
                }
                tree={[]}
                projects={[]}
                items={noItems}
                filtered={noItems}
                dependencies={[]}
                changeDependency={ignore}
                savingDependency={false}
                selectedId={null}
                save={noSave}
                now={now}
                timezone={timezone}
                live={false}
                showGhosts={false}
                goalId={null}
                focusGoal={ignore}
                select={ignore}
                move={() => false}
                reschedule={ignore}
                moveProject={ignore}
                setPriority={ignore}
                setPosition={ignore}
                moveRadar={ignore}
                toasts={noToasts}
                loading
                loadingStatus={radarShown ? status : undefined}
              />
            )}
          </div>
        </section>
        <StreamPlaceholder status={radarShown ? undefined : status} />
      </main>
      <footer className="attention-footer">
        <ShellCommandBar />
      </footer>
    </div>
  );
}

/**
 * The text line's box before the workspace is there: the same card at the
 * same height, with an empty prompts row in place of the hint links.
 */
function ShellCommandBar() {
  // The browser's own speech recognition; a host's transcription is only
  // known once the session is.
  const microphone = voiceAvailable(false);
  return (
    <div className="command-bar">
      <div className="command-prompts" aria-hidden="true" />
      <div className="command-dock">
        <div className="command-overlay" aria-hidden="true">
          <section className="toast-region" />
        </div>
        <form
          className="command-controls"
          data-action={microphone ? "mic" : "send"}
          onSubmit={(event) => event.preventDefault()}
        >
          {microphone ? (
            <button
              type="button"
              className="subtle command-mic"
              aria-label="Hold to speak"
              disabled
            >
              <Microphone />
            </button>
          ) : (
            <span className="command-prompt" aria-hidden="true">
              ›
            </span>
          )}
          <div className="command-field">
            <input
              aria-label="Workspace command"
              placeholder="Tell Heed what to change…"
              disabled
            />
          </div>
          <button className="command-send" disabled>
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
