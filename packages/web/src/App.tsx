import { AreaPicker } from "./AreaPicker";
import { phoneProjects } from "./areas";
import { areaNames } from "@heedwork/core";
import { NeedsHeadline } from "./NeedsHeadline";
import type { PendingAnswer } from "./HandoffActions";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import {
  defaultShortcuts,
  COMMAND_HELP,
  INBOX_PROJECT_ID,
  RESET_WORKSPACE_CONFIRMATION,
  interpretCommand,
  band as itemBand,
  bandName,
  effectiveSchedule,
  firstDayOfBand,
  priorityBand,
  priorityLevels,
  projectCode,
  projectColor,
  streamOrder,
  workspaceCalendar,
  hasOpenHandoff,
  progress,
  isBlocked,
  matchCommandName,
  needsMe,
  ADD_POLICY_LABELS,
  DEFAULT_ADD_POLICY,
  matchConnectionName,
  type CommandCapabilities,
  type CommandChange,
  type CommandZoom,
  type ConnectedApp,
  type CreatedToken,
  type Dependency,
  type Event,
  type HistoryPage,
  type Item,
  type RadarBand,
  type Scope,
  type TokenMetadata,
  type UnwantedRuleProposal,
} from "@heedwork/core";
import {
  CommandBar,
  commandChangeLabel,
  commandPrompts,
  useCommandBar,
  type LocalCommandResult,
} from "./CommandBar";
import { useToasts } from "./toasts";
import { AttentionStream, type TriageAction } from "./AttentionStream";
import {
  FIRST_RUN_HEADLINE,
  FIRST_RUN_PLACEHOLDER,
  FIRST_RUN_RADAR_HINT,
  FirstRun,
  isFirstRun,
} from "./FirstRun";
import { SelectedItem } from "./SelectedItem";
import { SuggestionsChip } from "./Suggestions";
import { PhoneHeader, PhoneList, type PhonePlace } from "./PhoneWorkspace";
import { usePhoneSheet } from "./phone-sheet";
import { HiddenPopover } from "./HiddenPopover";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { AccountMenu, AccountRow } from "./AccountMenu";
import {
  agentState,
  asker,
  assignedState,
  handoffOptions,
} from "./agent-state";
import type { DependencyPick } from "./DependencyPicker";
import { isDescendant } from "./dependency-graph";
import { Guidance } from "./Guidance";
import { UnwantedProposal, type UnwantedTeaching } from "./NotWanted";
import {
  ConfirmCommand,
  ShadowJudgeAgreement,
  TokenLabel,
  TokenSecret,
} from "./CommandPanels";
import { AgentsPanel } from "./AgentsPanel";
import { SettingsPanel } from "./SettingsPanel";
import { AgentStatus } from "./agent-status";
import {
  badgeProject,
  ProjectColorsProvider,
  projectColorsOf,
} from "./ProjectBadge";
import { rolledOverAge } from "./AgeTag";
import {
  readPhoneTab,
  savePhoneTab,
  usePhone,
  type PhoneTab,
} from "./phone-layout";
import { ItemActivity } from "./ItemActivity";
import { EnableNotifications, runPushCommand } from "./push-commands";
import {
  lensRegistry,
  resolveLens,
  type Lens,
  type LensProps,
  type RadarZoomRequest,
} from "./lenses";
import { isRadarRowVisible, radarPath, radarTree } from "./RadarLens";
import { StreamHistory } from "./stream-history";
import {
  AgentPillPlaceholder,
  CountsPlaceholder,
  HeadlinePlaceholder,
  SessionShell,
  StreamPlaceholder,
} from "./WorkspaceShell";
import {
  COLD_START_CLEAR_MS,
  nextColdStartPhase,
  type ColdStartPhase,
} from "./radar-cold-start";
import { matchItem, parseViewCommand } from "./view-commands";
import { shortWeekday } from "./radar-drop-target";
import { RADAR_BANDS, RADAR_LABELS, scheduleForRing } from "./radar-geometry";
import { commandUndo } from "./command-undo";
import { ItemAttachments } from "./ItemAttachments";
import { createWorkspaceConnection } from "./workspace-connection";
import {
  dateLabel,
  Panel,
  parseInstant,
  timeInputInstant,
  timeOnDate,
  useAction,
} from "./workspace-controls";
import { ApiContext, createApi, useApi, useResource } from "./api";
import type { AppUser, BuiltInScreenId, MountAppOptions } from "./web-options";
import { connectSolv, type SolvConfig, type SolvView } from "./solv";
import { useViewHistory, type OpenView } from "./view-history";
import { workspaceView, type MutationInput } from "./workspace-state";
import { useTrimmedLogos } from "./project-logo";
import {
  listTitle,
  countParts,
  dependencyLinks,
  mentionDimming,
  selectWorkspace,
} from "./workspace-view";
import { scopeChain, visibleDependencies } from "./dependency-graph";

type PanelState =
  | {
      kind: "guidance" | "history" | "hidden" | "judge" | "push";
    }
  | { kind: "agents"; openAtUsage?: boolean }
  /** Settings, open at a group or screen when the host names one. */
  | { kind: "host"; group?: string }
  | {
      kind: "token-label";
      scope: Scope;
      project?: { id: string; title: string };
    }
  | { kind: "token"; created: CreatedToken }
  | {
      kind: "list";
      title: string;
      rows: { id: string; title: string; detail?: string }[];
    }
  | {
      kind: "confirm";
      title: string;
      phrase: string;
      description: string;
      mutation: MutationInput;
      result: string;
    };

type Session =
  | { status: "loading" }
  | { status: "error"; message?: string }
  | { status: "signed-out"; devLoginEnabled: boolean }
  | {
      status: "signed-in";
      user: AppUser;
      role: string;
      managed?: boolean;
      workspaceId: string;
      capabilities: CommandCapabilities & { attachments?: boolean };
      solv?: SolvConfig;
    };

function Wordmark() {
  return <span className="wordmark">heed</span>;
}

function useMinuteClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timeout);
      const time = Date.now();
      setNow(time);
      // Align to the minute boundary so the clock also ticks at local midnight.
      timeout = setTimeout(tick, 60_000 - (time % 60_000));
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);
  return now;
}

const connectionLabels = {
  connecting: "Connecting to workspace…",
  reconnecting: "Reconnecting to workspace…",
  syncing: "Synchronizing workspace…",
};

function ErrorBanner({
  message,
  dismiss,
}: {
  message: string;
  dismiss: () => void;
}) {
  return (
    <div className="error-banner">
      <p role="alert">{message}</p>
      <button type="button" className="subtle" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}

function Workspace({
  session,
  options,
  registry,
  onSessionExpired,
  onWorkspaceChange,
  scopeSignal,
}: {
  session: Extract<Session, { status: "signed-in" }>;
  options?: MountAppOptions;
  registry: readonly [Lens, ...Lens[]];
  onSessionExpired: (devLoginEnabled?: boolean) => void;
  onWorkspaceChange: () => void;
  scopeSignal?: AbortSignal;
}) {
  const { user, workspaceId, role, managed, capabilities } = session;
  const solv = options?.solv ?? session.solv;
  const widgetUrl = solv?.widgetUrl;
  const assistantKey = solv?.assistantKey;
  const assistant = useRef<ReturnType<typeof connectSolv>>(null);
  const solvView = useRef<SolvView>(null);
  const inspectedId = useRef<string | undefined>(undefined);
  const workspaceApi = useApi();
  const { getJson, postJson } = workspaceApi;
  const api = useMemo(
    () => ({ getJson, postJson, useResource }),
    [getJson, postJson],
  );
  const screenProps = { user, workspaceId, role, api };
  const shell = useRef<HTMLDivElement>(null);
  const dismissConversation = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    const node = shell.current;
    if (!viewport || !node) return;
    function resize() {
      if (viewport && viewport.scale === 1)
        node?.style.setProperty("--attention-height", `${viewport.height}px`);
    }
    resize();
    viewport.addEventListener("resize", resize);
    return () => viewport.removeEventListener("resize", resize);
  }, []);
  const AccountSlot = options?.accountMenu;
  const signOut = options?.onSignOut;
  const [lensId, setLensId] = useState<string | null>(null);
  const [dependencyPick, setDependencyPick] = useState<DependencyPick>();
  const [selectedItem, updateSelectedItem] = useState<{
    id: string;
    fromNotification?: boolean;
    titleEditRequest?: number;
  } | null>(() => {
    const id = new URLSearchParams(window.location.search).get("item");
    return id ? { id, fromNotification: true } : null;
  });
  // "Delete · don't add things like this": the rule being proposed.
  const [teaching, setTeaching] = useState<UnwantedTeaching | null>(null);
  const selectionRevision = useRef(0);
  function setSelectedItem(item: typeof selectedItem) {
    selectionRevision.current++;
    updateSelectedItem(item);
  }
  const selectedId = selectedItem?.id ?? null;
  const titleEditRequest = useRef(0);
  const [connection] = useState(() => createWorkspaceConnection(selectedId));
  const state = useSyncExternalStore(
    connection.subscribe,
    connection.getSnapshot,
  );
  const { notificationItemVersion } = state;
  const [linkedItem, setLinkedItem] = useState<{
    item: Item;
    version: number;
  }>();
  const [goalId, focusGoal] = useState<string | null>(null);
  // The item view the dependency graph was opened from.
  const [graphOrigin, setGraphOrigin] = useState<string | null>(null);
  // The item whose chain the graph was opened for.
  const [chainAnchor, setChainAnchor] = useState<string | null>(null);
  const [commandProject, setCommandProject] = useState<string>();
  // Dependency saves can outlive the graph that submitted them.
  const [dependencyEditGoal, setDependencyEditGoal] = useState<string | null>(
    null,
  );
  const dependencyEdit = useAction();
  // Completed items leave the radar unless the person asks to keep them as ghosts.
  const [showGhosts, setShowGhostsState] = useState(readShowGhosts);
  const setShowGhosts = (show: boolean) => {
    setShowGhostsState(show);
    try {
      localStorage.setItem(SHOW_GHOSTS_KEY, String(show));
    } catch {
      // The choice lasts for this visit without browser storage.
    }
  };
  const [activePanel, setActivePanel] = useState<PanelState | null>(null);
  const panel = activePanel?.kind;
  const hasHostSettings = Boolean(options?.extraSettingsScreens?.length);
  const showConnections = !options?.hideScreens?.includes("tokens");
  const showAgentUsage = role === "owner" && showConnections;
  const groupedSettings =
    hasHostSettings ||
    (showAgentUsage &&
      activePanel?.kind === "host" &&
      activePanel.group === "usage");
  const openSettings =
    hasHostSettings || showAgentUsage
      ? (group?: string) =>
          setActivePanel({
            kind: "host",
            group: group ?? (hasHostSettings ? undefined : "usage"),
          })
      : undefined;
  const openAgentUsage = showAgentUsage
    ? () => setActivePanel({ kind: "agents", openAtUsage: true })
    : undefined;
  const [radarZoom, setRadarZoom] = useState<LensProps["radarZoom"]>();
  const radarZoomApplied = useCallback(
    (request: RadarZoomRequest) =>
      setRadarZoom((current) => (current === request ? undefined : current)),
    [],
  );
  const [replyId, setReplyId] = useState<string>();
  // Answers waiting out their undo delay or awaiting acknowledgement, by item.
  const [pendingAnswers, setPendingAnswers] = useState<
    ReadonlyMap<string, PendingAnswer>
  >(() => new Map());
  const answerTimers = useRef(
    new Map<
      string,
      {
        timer: ReturnType<typeof setTimeout>;
        /** The question the answer was picked for (see `questionKey`). */
        question: string | null;
        /** Whether the item was in the workspace snapshot, not only a card. */
        onCanvas: boolean;
        cancel: () => void;
      }
    >(),
  );
  useEffect(() => {
    const timers = answerTimers.current;
    return () => {
      for (const { timer } of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);
  const clock = useMinuteClock();
  const toasts = useToasts();
  // A workspace reset invalidates all confirmations from the old workspace.
  useEffect(() => {
    if (state.resetVersion) toasts.actions.clear();
  }, [state.resetVersion, toasts.actions]);
  const notify = (text: string) => void (text && toasts.actions.show({ text }));
  const command = useCommandBar(
    connection.save,
    capabilities.transcription,
    capabilities.command,
    executeCommand,
    () => ({ selected: inspectedId.current }),
    connection.getSnapshot,
    notify,
    runLocalInput,
  );
  const { line } = command;
  useLayoutEffect(() => {
    solvView.current = {
      selectItem(id) {
        if (!view.items.has(id)) return false;
        selectStreamItem(id);
        return true;
      },
      zoomBand(band, name) {
        if (name === undefined) return zoomBand(band);
        const project = projects.find(
          ({ id, name: title }) =>
            id === name || title.toLowerCase() === name.toLowerCase(),
        );
        return project ? zoomBand(band, project.id) : false;
      },
      switchLens,
      openGuidance,
    };
  });
  useEffect(() => {
    if (!widgetUrl || !assistantKey || scopeSignal?.aborted) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    scopeSignal?.addEventListener("abort", abort);
    assistant.current = connectSolv(
      { widgetUrl, assistantKey },
      {
        workspaceId,
        userId: user.id,
        requestToken: (signal) =>
          postJson("/api/assistant-token", null, signal),
        view: {
          selectItem: (id) => solvView.current?.selectItem(id) ?? false,
          zoomBand: (band, project) =>
            solvView.current?.zoomBand(band, project) ?? false,
          switchLens: (id) => solvView.current?.switchLens(id) ?? false,
          openGuidance: () => solvView.current?.openGuidance() ?? false,
        },
        signal: controller.signal,
        focusLine: () => line.current?.focus({ preventScroll: true }),
      },
    );
    return () => {
      abort();
      assistant.current = null;
      scopeSignal?.removeEventListener("abort", abort);
    };
  }, [
    widgetUrl,
    assistantKey,
    scopeSignal,
    workspaceId,
    user.id,
    postJson,
    line,
  ]);
  // Logos show without their transparent margins, so none leaves a gap.
  const shownProjects = useTrimmedLogos(state.projects);
  const view = useMemo(
    () => workspaceView({ ...state, projects: shownProjects }),
    [state, shownProjects],
  );
  const phone = usePhone();
  const phoneAreaKey = "heed.area." + workspaceId;
  const [phoneChoice, setPhoneChoice] = useState<string | null>(() => {
    try {
      return localStorage.getItem(phoneAreaKey);
    } catch {
      return null;
    }
  });
  const areas = areaNames([...view.projects.values()]);
  const activeArea =
    phone && phoneChoice && areas.includes(phoneChoice) ? phoneChoice : null;
  const derived = useMemo(() => {
    // A broadcast can carry a heartbeat newer than the last clock tick.
    const now = Math.max(clock, Date.now());
    return {
      ...selectWorkspace(
        { ...view, projects: phoneProjects(view.projects, activeArea) },
        now,
      ),
      now,
    };
  }, [view, clock, activeArea]);
  const { projects, tree, filtered, liveCount, timezone, now } = derived;
  const heavyDay = derived.counts.today >= 15 || derived.counts.needs > 3;
  // Every project's colour, resolved once over the whole workspace (hidden,
  // empty and Inbox included), for every surface: radar, lists, card, lenses
  // and History read this one map.
  const projectColors = projectColorsOf(state.projects);
  // Rolled-over review lives here, not in the Stream, so an item card opened
  // during review (from a row or a radar bubble) returns to it when closed.
  const [reviewRequested, setReviewing] = useState(false);
  // Review mode ends by itself once nothing is left to review.
  const reviewing = reviewRequested && derived.rolledOver.size > 0;
  useEffect(() => {
    if (reviewRequested && derived.rolledOver.size === 0) setReviewing(false);
  }, [reviewRequested, derived.rolledOver.size]);
  // While reviewing, a hovered or focused review row and its bubble light up
  // together.
  const [reviewLinkId, setLinkedId] = useState<string | null>(null);
  // Only an acknowledged local add gets a ring. A snapshot, reconnect or
  // another person's additions should never steal the user's attention.
  const [recentAdd, setRecentAdd] = useState<string>();
  useEffect(() => {
    if (!recentAdd) return;
    const timeout = setTimeout(() => setRecentAdd(undefined), 4500);
    return () => clearTimeout(timeout);
  }, [recentAdd]);
  const highlightedId = reviewing ? reviewLinkId : (recentAdd ?? null);
  const upNextIds = useMemo(
    () => new Set(derived.groups.today.slice(0, 3).map(({ item }) => item.id)),
    [derived.groups.today],
  );
  const reviewDimmed = useMemo(
    () =>
      reviewing
        ? new Set(
            [...view.items.keys()].filter((id) => !derived.rolledOver.has(id)),
          )
        : undefined,
    [reviewing, view.items, derived.rolledOver],
  );
  // While a command reply that names items shows ("plan tomorrow"), their
  // bubbles stand out and the rest dim, as in review.
  const [replyMentions, setReplyMentions] = useState<readonly string[]>([]);
  const showReplyMentions = useCallback(
    (ids: readonly string[]) =>
      setReplyMentions((current) =>
        current.join(" ") === ids.join(" ") ? current : ids,
      ),
    [],
  );
  const replyIds = useMemo(() => new Set(replyMentions), [replyMentions]);
  const [reviewOffscreen, setReviewOffscreen] = useState(false);
  const reviewButton = useCallback((button: HTMLButtonElement | null) => {
    if (!button || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry)
          setReviewOffscreen(
            !entry.isIntersecting || entry.intersectionRatio < 0.99,
          );
      },
      { threshold: [0, 0.99] },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, []);
  const replyDimmed = useMemo(
    () => mentionDimming(replyMentions, view.items),
    [replyMentions, view.items],
  );
  // One connection can report under several agent names.
  const connected = state.settings?.agents_connected;
  const connectedCount =
    connected === undefined ? undefined : Math.max(connected, liveCount);
  // A new workspace (no items, no agent connected) gets an agent-first
  // start in place of the bare radar; it goes once either arrives.
  // No snapshot yet (a page load, or a workspace switch or reset): the radar
  // pulses its rings, and nothing reads the empty state as a new workspace.
  const loading = state.snapshotRevision === 0;
  const firstRun = !loading && isFirstRun(state.items.size, connectedCount);
  // Until then the page is its own shell: the final layout with
  // placeholders. The first snapshot reveals it once ("settle"), and the
  // attribute comes off after, so nothing later can replay it.
  const [coldStart, setColdStart] = useState<ColdStartPhase>(
    loading ? "loading" : null,
  );
  const coldStartPhase = nextColdStartPhase(coldStart, loading);
  const loadingStatus =
    state.connection === "live"
      ? "Loading workspace…"
      : connectionLabels[state.connection];
  if (coldStartPhase !== coldStart) setColdStart(coldStartPhase);
  useEffect(() => {
    if (coldStart !== "settle") return;
    const done = setTimeout(
      () => setColdStart((phase) => (phase === "settle" ? null : phase)),
      COLD_START_CLEAR_MS,
    );
    return () => clearTimeout(done);
  }, [coldStart]);
  // A finished command can ask for a zoom; each one applies once. The response
  // can arrive before the broadcast that shows its project.
  const zoomedExchange = useRef(-1);
  const pendingZoom = useRef<{ zoom: CommandZoom; until: number }>(undefined);
  const applyCommandZoom = useEffectEvent(({ band, project_id }: CommandZoom) =>
    zoomBand(band, project_id),
  );
  useEffect(() => {
    for (const exchange of command.exchanges) {
      if (exchange.status !== "done" || exchange.id <= zoomedExchange.current)
        continue;
      zoomedExchange.current = exchange.id;
      const { zoom } = exchange.result;
      pendingZoom.current = zoom && {
        zoom,
        until: Date.now() + COMMAND_ZOOM_WAIT_MS,
      };
    }
    const pending = pendingZoom.current;
    if (
      pending &&
      (Date.now() > pending.until || applyCommandZoom(pending.zoom))
    )
      pendingZoom.current = undefined;
  }, [command.exchanges, projects]);
  const focusedGoal = goalId && filtered.has(goalId) ? goalId : null;
  const lens = resolveLens(registry, lensId);
  const radarRows = useMemo(
    () => radarTree(tree, showGhosts),
    [tree, showGhosts],
  );
  // Empty projects the person chose to show anyway, on this device.
  const [shownEmpty, setShownEmpty] =
    useState<ReadonlySet<string>>(readShownEmpty);
  const showEmptyProject = (id: string) => {
    const next = new Set(shownEmpty).add(id);
    setShownEmpty(next);
    try {
      localStorage.setItem(SHOWN_EMPTY_KEY, JSON.stringify([...next]));
    } catch {
      // The choice lasts for this visit without browser storage.
    }
  };
  // Visible projects with no item drawn on the radar get no slice there and
  // are listed as hidden; with nothing drawn at all, every slice stays.
  const emptyProjects = useMemo(() => {
    const drawn = new Set(radarRows.roots.map(({ item }) => item.project_id));
    if (!drawn.size) return [];
    return projects
      .filter(
        ({ id, hidden }) =>
          hidden === 0 && !drawn.has(id) && !shownEmpty.has(id),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [radarRows, projects, shownEmpty]);
  const emptyProjectIds = useMemo(
    () => new Set(emptyProjects.map(({ id }) => id)),
    [emptyProjects],
  );
  // The item views on the way to what is shown, outermost first.
  const inGraph = lens.id === "dependencies";
  const radarViews =
    lens.id === "radar" || inGraph
      ? radarPath(radarRows, inGraph ? graphOrigin : focusedGoal)
      : [];
  // A lens's new-item prefix does not outlive the lens.
  const clearPrefill = useEffectEvent(() => command.clearPrefill());
  useEffect(() => clearPrefill(), [lens.id]);
  const LensComponent = lens.component;
  const live = state.connection === "live";
  const canEdit = live && (role === "owner" || role === "editor");
  // Agents' new items waiting for the user's approval.
  const suggestionsChip = (
    <SuggestionsChip
      suggestions={state.settings?.suggestions}
      projects={view.projects}
      now={now}
      live={canEdit}
      save={connection.save}
    />
  );
  const dependencyError = dependencyEditGoal ? dependencyEdit.error : "";
  const selection = selectedId && filtered.has(selectedId) ? selectedId : null;
  const radarLens = registry.find(({ id }) => id === "radar");
  const dependenciesLens = registry.find(({ id }) => id === "dependencies");
  const selected = selectedId ? state.items.get(selectedId) : undefined;
  const linkedId =
    selectedItem?.fromNotification && !selected ? selectedId : null;
  useEffect(() => {
    if (!linkedId || !live) return;
    const controller = new AbortController();
    void getJson<Item>(
      `/api/items/${encodeURIComponent(linkedId)}`,
      controller.signal,
    )
      .catch(() => undefined)
      .then((item) => {
        const current = connection.getSnapshot();
        if (
          !controller.signal.aborted &&
          current.connection === "live" &&
          current.notificationItemVersion === notificationItemVersion
        ) {
          setLinkedItem(
            item ? { item, version: notificationItemVersion } : undefined,
          );
        }
      });
    return () => controller.abort();
  }, [connection, getJson, linkedId, live, notificationItemVersion]);
  const fallback =
    linkedItem?.version === notificationItemVersion &&
    linkedItem.item.id === linkedId
      ? linkedItem.item
      : undefined;
  const inspected = selected ?? fallback;
  const desktopRadar = !phone && lens.id === "radar";
  // A waiting answer belongs to the question it was picked for: when that
  // question is replaced, answered elsewhere or closed, the answer is dropped.
  useEffect(() => {
    for (const [id, pending] of answerTimers.current) {
      const item =
        view.items.get(id) ?? (fallback?.id === id ? fallback : undefined);
      if (questionChanged(pending, item)) pending.cancel();
    }
  }, [view.items, fallback]);
  const canPickDependency =
    radarLens &&
    canEdit &&
    inspected &&
    inspected.status !== "done" &&
    inspected.status !== "cancelled";
  const activePick =
    canPickDependency &&
    lens.id === "radar" &&
    dependencyPick?.sourceId === inspected?.id
      ? dependencyPick
      : undefined;
  useEffect(() => {
    if (!activePick) setDependencyPick(undefined);
  }, [activePick]);
  inspectedId.current = inspected?.id;
  // A reply from the Needs you list needs no selection.
  const replyItem = replyId
    ? (view.items.get(replyId) ??
      (inspected?.id === replyId ? inspected : undefined))
    : undefined;
  const replyTarget =
    replyItem && hasOpenHandoff(replyItem) ? replyItem : undefined;
  const { setDraft } = command;
  useEffect(() => {
    if (replyId && !replyTarget) {
      setReplyId(undefined);
      setDraft("");
    }
  }, [replyId, replyTarget, setDraft]);
  const dependencies = useMemo(
    () => [...view.dependencies.values()],
    [view.dependencies],
  );
  const chainOf = (id: string) => {
    const visible = visibleDependencies(filtered, showGhosts);
    return visible.has(id) ? scopeChain(id, visible, dependencies) : undefined;
  };
  // In the graph outside a goal, the selected item's chain. Selecting another
  // item in the chain keeps it; selecting one outside starts that item's chain.
  const keepAnchor =
    chainAnchor !== null &&
    (selection === null ||
      selection === chainAnchor ||
      chainOf(chainAnchor)?.nodes.has(selection) === true);
  const anchor =
    !inGraph || focusedGoal ? null : keepAnchor ? chainAnchor : selection;
  if (anchor !== chainAnchor) setChainAnchor(anchor);
  const chainId = anchor && chainOf(anchor)?.edges.length ? anchor : null;
  // The Dependencies lens shows a goal's graph, or outside a goal the
  // selected item's chain; edits there report errors in that view.
  const dependencyScope = focusedGoal ?? (chainId ? `chain:${chainId}` : null);
  const showDependencyErrorInline =
    lens.id === "dependencies" && dependencyScope === dependencyEditGoal;
  const inspectedGoal = inspected ? dependencyGoal(inspected.id) : null;
  // An item with links of its own and nothing nested opens as its chain.
  const inspectedChain =
    inspected &&
    !focusedGoal &&
    !inspected.parent_id &&
    !(view.items.get(inspected.id)?.progress.total ?? 0) &&
    dependencies.some(
      ({ item_id, blocked_by_id }) =>
        item_id === inspected.id || blocked_by_id === inspected.id,
    )
      ? inspected.id
      : null;
  const inspectedLinks = useMemo(
    () =>
      inspected &&
      dependencyLinks(
        inspected.id,
        view.items,
        view.projects,
        dependencies,
        now,
        timezone,
      ),
    [inspected, view.items, view.projects, dependencies, now, timezone],
  );
  // A save can finish after its panel has been replaced by another.
  const closePanel = () =>
    setActivePanel((current) => (current === activePanel ? null : current));
  const openHistoryIds = useMemo(
    () =>
      new Set(
        [...state.items.values()]
          .filter(({ status }) => status !== "done" && status !== "cancelled")
          .map(({ id }) => id),
      ),
    [state.items],
  );
  const pendingReopens = useMemo(
    () =>
      new Set(
        [...state.pending.values()].flatMap((mutation) =>
          mutation.type === "REOPEN_ITEM" && mutation.input.item_id
            ? [mutation.input.item_id]
            : [],
        ),
      ),
    [state.pending],
  );

  useEffect(
    () => connection.start(onSessionExpired),
    [connection, onSessionExpired],
  );

  function showLens(id: string) {
    if (id === "dependencies") {
      if (!inGraph) setGraphOrigin(focusedGoal);
      if (phone) {
        // Keep the chain independent of the sheet, including when a node
        // is inspected and dismissed or the phone changes orientation.
        if (!inGraph) setChainAnchor(selection);
        choosePhoneTab("radar");
        closeItemCard();
      }
    }
    setLensId(id);
  }
  const showLensEvent = useEffectEvent(showLens);

  /** Shows the item view `id`, or the whole radar, selecting the item left. */
  function leaveItemView(id: string | null) {
    const left =
      radarViews[radarViews.findIndex(({ item }) => item.id === id) + 1];
    setReplyId(undefined);
    setSelectedItem(left ? { id: left.item.id } : null);
    focusGoal(id);
  }

  function closeGraph() {
    if (!radarLens) return;
    focusGoal(radarViews.at(-1)?.item.id ?? null);
    setLensId(radarLens.id);
  }

  function applyViews(views: OpenView[]) {
    const target = views.at(-1);
    if (target?.kind === "graph") {
      if (!dependenciesLens || (target.id !== null && !filtered.has(target.id)))
        return;
      const { id } = target;
      const hasChildren = id !== null && view.items.get(id)?.progress.total;
      const chain =
        target.chain ??
        (!hasChildren &&
          dependencies.some(
            ({ item_id, blocked_by_id }) =>
              item_id === id || blocked_by_id === id,
          ));
      if (id === null) {
        // A selection would show its chain instead of the goal list.
        setChainAnchor(null);
        focusGoal(null);
        setReplyId(undefined);
        setSelectedItem(null);
      } else if (chain) {
        focusGoal(null);
        setChainAnchor(id);
        if (!selection || !chainOf(id)?.nodes.has(selection))
          setSelectedItem({ id });
      } else if (hasChildren || target.chain === false) focusGoal(id);
      else focusGoal(dependencyGoal(id));
      if (phone) {
        choosePhoneTab("radar");
        closeItemCard();
      }
      setGraphOrigin(views.at(-2)?.id ?? null);
      setLensId(dependenciesLens.id);
      return;
    }
    if (!radarLens) return;
    if (inGraph) {
      focusGoal(target?.id ?? null);
      setLensId(radarLens.id);
      return;
    }
    if (target) setLensId(radarLens.id);
    if (
      lens.id === "radar" &&
      (target
        ? radarViews.slice(0, -1).some(({ item }) => item.id === target.id)
        : radarViews.length > 0)
    )
      leaveItemView(target?.id ?? null);
    else focusGoal(target?.id ?? null);
  }

  const openViews: OpenView[] = radarViews.map(({ item }) => ({
    kind: "item",
    id: item.id,
  }));
  if (inGraph)
    openViews.push({
      kind: "graph",
      id: focusedGoal ?? chainId,
      chain: chainId !== null,
    });
  useViewHistory(openViews, state.snapshotRevision > 0, applyViews);

  // Read before any Escape handling runs, since that can clear what it handles.
  const ownsEscape = useEffectEvent(
    () =>
      Boolean(panel) ||
      (command.historyOpen && command.exchanges.length > 0) ||
      command.prefilled ||
      Boolean(activePick) ||
      document.querySelector("dialog[open]") !== null,
  );
  const goUp = useEffectEvent((target: EventTarget | null) => {
    const editing =
      target instanceof Element &&
      target.closest(
        "input, textarea, select, [contenteditable]:not([contenteditable='false']), dialog, [role='dialog']",
      );
    if (
      editing &&
      !(
        desktopRadar &&
        target === command.line.current &&
        !command.draft.trim()
      )
    )
      return false;
    // The empty command line can dismiss its own reply, not navigate the
    // radar or close a card. Menus and dialogs get Escape first as before.
    if (desktopRadar && replyId) exitReply();
    else if (editing)
      return !!(desktopRadar && dismissConversation.current?.());
    else if (
      (reviewing || (desktopRadar && !inGraph && !radarViews.length)) &&
      inspected
    )
      closeItemCard();
    else if ((reviewing || desktopRadar) && teaching) setTeaching(null);
    else if (desktopRadar && dismissConversation.current?.()) return true;
    else if (reviewing) setReviewing(false);
    else if (phone && inGraph && inspected) closeItemCard();
    else if (inGraph) closeGraph();
    else if (radarViews.length)
      leaveItemView(radarViews.at(-2)?.item.id ?? null);
    // An open item card closes like a dialog does.
    else if (inspected) closeItemCard();
    else return false;
    return true;
  });
  useEffect(() => {
    let owned = false;
    function before(event: KeyboardEvent) {
      if (event.key === "Escape") owned = ownsEscape();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        owned ||
        event.defaultPrevented ||
        event.repeat ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing
      )
        return;
      if (goUp(event.target)) event.preventDefault();
    }
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", before, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        panel ||
        event.defaultPrevented ||
        event.repeat ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing ||
        (event.target instanceof Element &&
          event.target.closest(
            "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
          ))
      )
        return;
      if (!/^[1-4]$/.test(event.key)) return;
      const next = registry[Number(event.key) - 1];
      if (next) {
        event.preventDefault();
        showLensEvent(next.id);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panel, registry]);

  /** Deletes an item and proposes a rule against items like it. */
  async function teachUnwanted(item: Item) {
    const project =
      item.project_id === INBOX_PROJECT_ID
        ? null
        : (view.projects.get(item.project_id)?.name ?? null);
    await connection.save(
      { type: "DELETE_ITEM", input: { item_id: item.id } },
      { callerReportsError: true },
    );
    setSelectedItem(null);
    setReplyId(undefined);
    const pending = { title: item.title, external_key: item.external_key };
    setTeaching(pending);
    const proposal = await postJson<UnwantedRuleProposal>(
      "/api/unwanted-rules/propose",
      { title: item.title.slice(0, 200), note: item.note, project },
    ).catch(() => ({ text: item.title, source: "title" as const }));
    setTeaching((current) =>
      current === pending ? { ...pending, text: proposal.text } : current,
    );
  }

  function updateItem(
    item_id: string,
    patch: Omit<
      Extract<MutationInput, { type: "UPDATE_ITEM" }>["input"],
      "item_id"
    >,
  ) {
    connection.mutate({ type: "UPDATE_ITEM", input: { item_id, ...patch } });
  }

  function setPriority(id: string, priority: number) {
    if (!canEdit) return;
    const start = connection.getSnapshot();
    const item =
      workspaceView(start).items.get(id) ??
      (fallback?.id === id ? fallback : undefined);
    if (!item || item.priority === priority) return;
    const current = () => {
      const snapshot = connection.getSnapshot();
      return (
        snapshot.connection === "live" &&
        snapshot.resetVersion === start.resetVersion &&
        workspaceView(snapshot).items.get(id)?.priority === priority
      );
    };
    void connection
      .save({ type: "UPDATE_ITEM", input: { item_id: id, priority } })
      .then(
        () => {
          // ACK follows the item update. Don't offer or apply an obsolete inverse.
          if (!current()) return;
          const band = priorityBand(priority);
          const description =
            priorityLevels[band] === priority
              ? `${band.toLowerCase()} priority`
              : `priority ${priority}`;
          toasts.actions.show({
            quiet: true,
            key: "view-command",
            text: `Set “${item.short_title ?? item.title}” to ${description}.`,
            undo: () => {
              if (current()) updateItem(id, { priority: item.priority });
              else
                notify(
                  "Priority changed or the workspace disconnected. Check the item before trying again.",
                );
            },
          });
        },
        () => {
          /* Errors are reported by the workspace connection. */
        },
      );
  }

  function changeDependency(edge: Dependency, action: "add" | "remove") {
    const scope = dependencyScope;
    if (!live || !scope) return;
    void dependencyEdit.run(() => {
      setDependencyEditGoal(scope);
      return connection.save(
        { type: "SET_DEPENDENCY", input: { ...edge, action } },
        { callerReportsError: true },
      );
    });
  }

  function startDependencyPick(direction: DependencyPick["direction"]) {
    if (!canPickDependency || !radarLens || !inspected) return;
    focusGoal(visibleParent(inspected.id, true));
    setLensId(radarLens.id);
    command.clearPrefill();
    setDependencyPick({ direction, sourceId: inspected.id });
  }

  function visibleParent(id: string, forRadar: boolean) {
    let parent = view.items.get(id)?.parent_id ?? null;
    while (parent) {
      const row = filtered.get(parent);
      if (row && (!forRadar || isRadarRowVisible(row, showGhosts)))
        return parent;
      parent = view.items.get(parent)?.parent_id ?? null;
    }
    return null;
  }

  function dependencyGoal(id: string) {
    if (
      focusedGoal &&
      (id === focusedGoal || isDescendant(id, focusedGoal, view.items))
    )
      return focusedGoal;
    let root = view.items.get(id);
    while (root?.parent_id) root = view.items.get(root.parent_id);
    return root && filtered.has(root.id) ? root.id : null;
  }

  function closeItemCard() {
    setSelectedItem(null);
    setReplyId(undefined);
  }

  function selectStreamItem(id: string, fromCommand = false, edit = false) {
    setCommandProject(undefined);
    setReplyId(undefined);
    setSelectedItem({
      id,
      titleEditRequest: edit ? ++titleEditRequest.current : undefined,
    });
    if (!fromCommand && lens.id === "dependencies") {
      const linked = dependencies.some(
        ({ item_id, blocked_by_id }) => item_id === id || blocked_by_id === id,
      );
      if (!focusedGoal && !linked) focusGoal(dependencyGoal(id));
      return;
    }
    if (id === focusedGoal) return;
    const focusForRadar =
      fromCommand || lens.id === "radar" || lens.id === "list";
    focusGoal(visibleParent(id, focusForRadar));
  }

  function commandChangeTarget(change: CommandChange) {
    const label = commandChangeLabel(change, view);
    const id = change.id;
    if (!label || !id || !radarLens) return label ?? {};
    if (change.type === "project") {
      return label.project?.hidden === 0
        ? {
            ...label,
            select: () => {
              zoomBand(null);
              setSelectedItem(null);
              setReplyId(undefined);
              setCommandProject(id);
            },
          }
        : label;
    }
    return {
      ...label,
      select: () => {
        setLensId(radarLens.id);
        setRadarZoom({ band: null });
        selectStreamItem(id, true);
      },
    };
  }

  function placeItem(
    id: string,
    key: string,
    position: Record<string, number>,
    patch: { scheduled_on?: string | null; project?: string } = {},
  ) {
    const item = workspaceView(connection.getSnapshot()).items.get(id);
    if (!item) return;
    const positions = JSON.parse(item.layout_pos) as Record<
      string,
      Record<string, number>
    >;
    updateItem(id, {
      ...patch,
      layout_pos: { ...positions, [key]: position },
    });
  }

  const reschedule: LensProps["reschedule"] = (id, date, ring) => {
    if (!ring) {
      if (date !== undefined) updateItem(id, { scheduled_on: date });
      return;
    }
    const start = connection.getSnapshot();
    const initial = workspaceView(start);
    const item = initial.items.get(id);
    if (!item) return;
    const { position, project, band } = ring;
    const projectName =
      project && (initial.projects.get(project)?.name ?? project);
    const scheduled = date !== undefined;
    const destination = !projectName
      ? RADAR_LABELS[band]
      : !scheduled
        ? projectName
        : `${projectName} · ${RADAR_LABELS[band]}${date && band !== "today" ? ` (${shortWeekday(date)})` : ""}`;
    type Positions = Record<string, Record<string, number>>;
    const previous = JSON.parse(item.layout_pos) as Positions;
    const currentDrop = () => {
      const snapshot = connection.getSnapshot();
      const current = workspaceView(snapshot).items.get(id);
      if (
        snapshot.connection !== "live" ||
        snapshot.resetVersion !== start.resetVersion ||
        !current ||
        current.scheduled_on !== (scheduled ? date : item.scheduled_on) ||
        (current.kept_on ?? null) !==
          (scheduled && date !== item.scheduled_on
            ? null
            : (item.kept_on ?? null)) ||
        current.time_at !== (ring.shiftedTime ?? item.time_at) ||
        current.parent_id !== item.parent_id ||
        current.project_id !== (project ?? item.project_id) ||
        current.status !== item.status
      )
        return;
      const positions = JSON.parse(current.layout_pos) as Positions;
      if (
        position &&
        (positions.radar?.angle !== position.angle ||
          positions.radar?.radius !== position.radius)
      )
        return;
      return positions;
    };
    void connection
      .save(
        {
          type: "UPDATE_ITEM",
          input: {
            item_id: id,
            ...(scheduled && { scheduled_on: date }),
            ...(ring.shiftedTime && { time_at: ring.shiftedTime }),
            project,
            ...(position && { layout_pos: { ...previous, radar: position } }),
          },
        },
        { callerReportsError: true },
      )
      .then(
        () => {
          // ACK follows the authoritative item update. A newer drag can already
          // be pending: check the projected state both now and when Undo is used.
          if (!currentDrop()) return;
          toasts.actions.show({
            text: `Moved “${item.short_title ?? item.title}” to ${destination}.`,
            // Use the prompts' line so the confirmation cannot resize the radar.
            quiet: true,
            key: "view-command",
            undo: () => {
              const restored = currentDrop();
              if (!restored) {
                toasts.actions.show({
                  text: "The item changed or the workspace disconnected. Check its position before moving it again.",
                });
                return;
              }
              if (previous.radar) restored.radar = previous.radar;
              else delete restored.radar;
              updateItem(id, {
                ...(scheduled && { scheduled_on: item.scheduled_on }),
                ...(scheduled && item.kept_on && { kept_on: item.kept_on }),
                ...(ring.shiftedTime && { time_at: item.time_at }),
                ...(project !== undefined && { project: item.project_id }),
                ...(position && { layout_pos: restored }),
              });
            },
          });
        },
        (error: unknown) => {
          if (connection.getSnapshot().resetVersion !== start.resetVersion)
            return;
          toasts.actions.show({
            text:
              error instanceof Error
                ? error.message
                : "The move could not be saved.",
          });
        },
      );
  };

  function eventRevision(id: string) {
    return `${state.snapshotRevision}:${state.eventRevisions.get(id) ?? 0}`;
  }

  const activity = useResource<Event[]>(
    inspected ? `/api/items/${encodeURIComponent(inspected.id)}/events` : null,
    inspected &&
      JSON.stringify([
        eventRevision(inspected.id),
        inspected.completed_at,
        inspected.reopen_count,
      ]),
  );

  // The same selector as the header's hidden count.
  const hidden = derived.hidden;
  const date = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: timezone,
  }).format(now);
  const openGraph =
    dependenciesLens && inspectedChain
      ? lens.id !== "dependencies"
        ? () => showLens(dependenciesLens.id)
        : undefined
      : dependenciesLens &&
          inspectedGoal &&
          (lens.id !== "dependencies" || focusedGoal !== inspectedGoal)
        ? () => {
            focusGoal(inspectedGoal);
            showLens(dependenciesLens.id);
          }
        : undefined;

  const visibleItems = [...view.items.values()].filter(
    (item) =>
      derived.visibleIds.has(item.id) &&
      item.status !== "done" &&
      item.status !== "cancelled",
  );

  // "N hidden" counts what the person hid; its popover also lists the
  // projects left off the radar for having nothing drawn.
  const counts = countParts(derived.counts);
  // Only List/Radar persists. A drawer destination is local to this visit.
  const [phoneTab, setPhoneTab] = useState<PhoneTab>(readPhoneTab);
  const [place, setPlace] = useState<PhonePlace | null>(null);
  const phoneScroll = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (phone && phoneScroll.current) phoneScroll.current.scrollTop = 0;
  }, [place, phoneTab, phone, reviewing]);
  function showPlace(destination: PhonePlace | null) {
    closeItemCard();
    setTeaching(null);
    setReviewing(false);
    setPlace(destination);
    choosePhoneTab("list");
  }
  const choosePhoneTab = (tab: PhoneTab) => {
    setPhoneTab(tab);
    savePhoneTab(tab);
  };
  // A desktop graph can cross the phone breakpoint with an open side
  // card and a saved List tab. Only reset on entry, not on subsequent
  // explicit node selections or tab changes.
  const revealPhoneGraph = useEffectEvent(() => {
    if (phoneTab !== "radar") choosePhoneTab("radar");
    if (inspected) closeItemCard();
  });
  useLayoutEffect(() => {
    if (phone && inGraph) revealPhoneGraph();
  }, [phone, inGraph]);
  const inspectedCard = inspected && cardDetails(inspected);
  // List and Radar both show an inspected item in a bottom sheet:
  // a tap outside it or a swipe down closes it (see `usePhoneSheet`).
  usePhoneSheet(phone && !firstRun && Boolean(inspected || teaching), () =>
    inspected ? closeItemCard() : setTeaching(null),
  );

  /** What the item card shows beyond the item itself. */
  function cardDetails(item: Item) {
    const project =
      item.project_id === INBOX_PROJECT_ID
        ? undefined
        : view.projects.get(item.project_id);
    const dates = workspaceCalendar(now, timezone);
    const open = item.status !== "done" && item.status !== "cancelled";
    const placed = itemBand(item, view.items, now, timezone);
    const moves: [string, () => void][] = [];
    if (
      canEdit &&
      open &&
      item.status !== "active" &&
      view.items.has(item.id)
    ) {
      const current = placed === "tomorrow" ? "this-week" : placed;
      for (const band of RADAR_BANDS) {
        if (band === current) continue;
        // Only the existing This week action defers an earlier time.
        // Other bands, like radar drops, must never change a deadline.
        const patch =
          band === "this-week"
            ? deferral(item)
            : { scheduled_on: scheduleForRing(band, now, timezone) };
        if (!patch) continue;
        const lands = itemBand(
          { ...item, ...patch },
          view.items,
          now,
          timezone,
        );
        if ((lands === "tomorrow" ? "this-week" : lands) !== band) continue;
        moves.push([
          `Move to ${RADAR_LABELS[band]}`,
          () =>
            reschedule(item.id, patch.scheduled_on, {
              band,
              shiftedTime: "time_at" in patch ? patch.time_at : undefined,
            }),
        ]);
      }
    }
    const unblock = () =>
      connection.mutate({ type: "UNBLOCK_ITEM", input: { item_id: item.id } });
    const children = streamOrder(
      [...view.items.values()].filter(
        (child) => child.parent_id === item.id && child.status !== "cancelled",
      ),
    );
    const pending = pendingAnswers.get(item.id);
    return {
      projectMove:
        canEdit && open && item.parent_id === null && view.items.has(item.id)
          ? {
              projects: view.projects,
              areaPicker: project ? (
                <AreaPicker
                  project={project}
                  projects={[...view.projects.values()]}
                  save={connection.save}
                  toasts={toasts.actions}
                  startItem={(prefix) => live && command.prefill(prefix)}
                  close={closeItemCard}
                />
              ) : null,
              move: (id: string) =>
                reschedule(item.id, undefined, {
                  project: id,
                  band:
                    placed === "tomorrow"
                      ? "this-week"
                      : !placed || placed === "done-today"
                        ? "backlog"
                        : placed,
                }),
            }
          : undefined,
      project: project && {
        name: project.name,
        logo: project.logo,
        code: projectCode(project),
        color: projectColor(project, projectColors),
      },
      band:
        item.status === "done"
          ? "Done"
          : item.status === "cancelled"
            ? "Won't do"
            : placed && placed !== "done-today"
              ? bandName(placed)
              : undefined,
      age: rolledOverAge(item, view.items, dates),
      agent: agentState(item, now),
      now,
      question: hasOpenHandoff(item)
        ? {
            options: handoffOptions(item),
            pending,
            replying: replyTarget?.id === item.id,
            answer: (text: string) => answerLater(item, text),
            reply: () => typeReply(item),
            disabled: !live || command.busy,
            replyDisabled: command.clarification,
          }
        : undefined,
      block:
        item.status === "blocked"
          ? {
              waitingFor: (() => {
                const reason = item.blocked_by_reason_id
                  ? view.items.get(item.blocked_by_reason_id)
                  : undefined;
                return reason && { id: reason.id, title: reason.title };
              })(),
              unblock: canEdit ? unblock : undefined,
            }
          : undefined,
      subItems: children.map((child) => ({
        item: child,
        assigned: assignedState(child, now),
      })),
      toggleSubItem: canEdit
        ? (id: string, done: boolean) =>
            connection.mutate(
              done
                ? { type: "SET_STATUS", input: { item_id: id, status: "done" } }
                : {
                    type: "REOPEN_ITEM",
                    input: {
                      item_id: id,
                      reason: "Unchecked on the item card",
                    },
                  },
            )
        : undefined,
      menu: canEdit
        ? {
            moves,
            rename: () =>
              setSelectedItem({
                ...selectedItem,
                id: item.id,
                titleEditRequest: ++titleEditRequest.current,
              }),
            hide:
              item.parent_id === null && item.hidden === 0
                ? () => {
                    updateItem(item.id, { hidden: true });
                    setSelectedItem(null);
                    notify(`Hid “${item.title}”.`);
                  }
                : undefined,
            flagHandoff:
              open && !item.handoff && live && !command.busy
                ? () => {
                    setReplyId(undefined);
                    command.newCommand();
                    command.setDraft("ask ");
                    command.line.current?.focus({ preventScroll: true });
                  }
                : undefined,
            unblock: item.status === "blocked" ? unblock : undefined,
            clearHandoff: hasOpenHandoff(item)
              ? () =>
                  connection.mutate({
                    type: "CLEAR_HANDOFF",
                    input: { item_id: item.id },
                  })
              : undefined,
          }
        : undefined,
    };
  }

  function allowed(screen: BuiltInScreenId) {
    if (options?.hideScreens?.includes(screen))
      throw new Error("This command is unavailable in this workspace.");
  }

  async function saveCommand(
    mutation: MutationInput,
    result: string,
  ): Promise<LocalCommandResult> {
    const ack = await connection.save(mutation, { callerReportsError: true });
    if (mutation.type === "CREATE_TOKEN") {
      if (!ack.createdToken)
        throw new Error(
          "The token response was missing. Check the token list.",
        );
      setActivePanel({ kind: "token", created: ack.createdToken });
    }
    if (mutation.type === "RESET_WORKSPACE") {
      setSelectedItem(null);
      setReplyId(undefined);
      focusGoal(null);
      setLensId(null);
      setCommandProject(undefined);
      setRadarZoom(undefined);
    }
    if (ack.ignored_fields?.length)
      return {
        summary: `Skipped ${ack.ignored_fields.join(", ")}.`,
        changes: [],
      };
    const changes: CommandChange[] = [];
    const itemId =
      "item_id" in mutation.input ? mutation.input.item_id : ack.item_id;
    const projectId =
      mutation.type === "UPDATE_PROJECT"
        ? mutation.project_id
        : "project_id" in mutation.input
          ? mutation.input.project_id
          : ack.project_id;
    if (mutation.type === "ADD_ITEM" && itemId) setRecentAdd(itemId);
    if (itemId) changes.push({ type: "item", id: itemId });
    if (projectId)
      changes.push({
        type: "project",
        id: projectId,
        ...(mutation.type === "CREATE_PROJECT" && { created: true }),
      });
    if (mutation.type === "SET_AREAS")
      for (const { id } of mutation.input.rows)
        changes.push({ type: "project", id });
    if (mutation.type === "SET_GUIDANCE") changes.push({ type: "guidance" });
    // Finishing a prerequisite says which items it opened up.
    const summary = ack.unblocked?.length
      ? `${result} Ready now: ${ack.unblocked.map(({ title }) => title).join(", ")}.`
      : result;
    return { summary, changes, localAdd: mutation.type === "ADD_ITEM" };
  }

  function confirmMutation(mutation: MutationInput, result: string) {
    const details = (() => {
      switch (mutation.type) {
        case "RESET_WORKSPACE":
          return {
            title: "Reset workspace",
            phrase: RESET_WORKSPACE_CONFIRMATION,
            description:
              "Permanently delete workspace data, revoke tokens and connected apps, and remove push subscriptions. The workspace starts over with an empty Inbox.",
          };
        case "DELETE_ITEM":
          return {
            title: "Delete item",
            phrase: "DELETE ITEM",
            description: result
              .replace(/^Deleted /, "Permanently delete ")
              .replace(/\.$/, "?"),
          };
        case "DELETE_PROJECT":
          return {
            title: "Delete project",
            phrase: "DELETE PROJECT",
            description: result
              .replace(/^Deleted /, "Permanently delete ")
              .replace(/\.$/, "?"),
          };
        default:
          return {
            title: "Revoke access",
            phrase: "REVOKE ACCESS",
            description: result
              .replace(/^Revoked /, "Revoke ")
              .replace(/\.$/, "?"),
          };
      }
    })();
    setActivePanel({ kind: "confirm", ...details, mutation, result });
  }

  async function answerQuestion(id: string, text: string) {
    const snapshot = connection.getSnapshot();
    const item =
      snapshot.items.get(id) ?? (inspected?.id === id ? inspected : undefined);
    const title = item ? listTitle(item) : "question";
    const project =
      item &&
      item.project_id !== INBOX_PROJECT_ID &&
      [...snapshot.items.values()].some(
        (other) =>
          other.project_id !== item.project_id && listTitle(other) === title,
      )
        ? snapshot.projects.get(item.project_id)?.name
        : undefined;
    const result = await saveCommand(
      { type: "ANSWER_HANDOFF", input: { item_id: id, text } },
      `Answered “${title}”${project ? ` (${project})` : ""}.`,
    );
    toasts.actions.show({
      text: result.summary,
      key: `answer:${id}`,
      handoff: true,
      brief: true,
    });
  }

  /** Answers a question after a five-second undo window. */
  function answerLater(item: Item, text: string) {
    if (pendingAnswers.has(item.id) || answerTimers.current.has(item.id))
      return;
    const question = questionKey(item);
    const onCanvas = connection.getSnapshot().items.has(item.id);
    const forget = () => {
      answerTimers.current.delete(item.id);
      setPendingAnswers((current) => {
        const next = new Map(current);
        next.delete(item.id);
        return next;
      });
    };
    // The question was replaced or closed during the wait: the answer was
    // picked for another question, so it is dropped rather than sent.
    const cancel = () => {
      clearTimeout(timer);
      forget();
      toasts.actions.show({
        text: `The question changed, so “${text}” wasn’t sent.`,
        key: `answer:${item.id}`,
        handoff: true,
      });
    };
    const timer = setTimeout(() => {
      // Checked again here: the socket may have replaced the question since
      // the last render.
      const current = connection.getSnapshot().items.get(item.id);
      if (questionChanged({ question, onCanvas }, current)) {
        cancel();
        return;
      }
      // From dispatch until ACK, the answer can no longer be undone but
      // the same question must not offer a second reply yet.
      answerTimers.current.delete(item.id);
      setPendingAnswers((current) =>
        new Map(current).set(item.id, { text, dispatched: true }),
      );
      answerQuestion(item.id, text)
        .catch((error: unknown) =>
          notify(
            error instanceof Error
              ? error.message
              : "Couldn’t send the answer.",
          ),
        )
        .finally(forget);
    }, ANSWER_DELAY_MS);
    const withdraw = () => {
      clearTimeout(timer);
      forget();
    };
    answerTimers.current.set(item.id, {
      timer,
      question,
      onCanvas,
      cancel,
    });
    setPendingAnswers((current) =>
      new Map(current).set(item.id, { text, dispatched: false }),
    );
    toasts.actions.show({
      text: `Sending “${text}” to ${asker(item)}`,
      key: `answer:${item.id}`,
      handoff: true,
      countdown: ANSWER_DELAY_MS,
      undo: withdraw,
    });
  }

  function exitReply() {
    // Don't leave an empty editor swallowing the next Escape, which
    // should dismiss the item.
    if (desktopRadar) command.line.current?.blur();
    setReplyId(undefined);
    command.setDraft("");
    command.setSummary("");
  }

  /** Puts the text line in reply mode for an item's question. */
  function typeReply(item: Item) {
    setReplyId(item.id);
    command.setDraft("");
    // The line's context names the question (see `replyContext`).
    command.setSummary("");
    command.line.current?.focus({ preventScroll: true });
  }

  /** Rolled-over review: keep it today, move it to this week, or drop it. */
  function triage(item: Item, action: TriageAction) {
    if (action === "drop") {
      connection.mutate({
        type: "SET_STATUS",
        input: { item_id: item.id, status: "cancelled" },
      });
      return;
    }
    // Keep today records the day and leaves the schedule, so the age stays
    // true; the item comes back to review after another three days. This
    // week and Drop clear it on the server.
    const patch =
      action === "keep"
        ? { kept_on: workspaceCalendar(now, timezone).today }
        : deferral(item);
    if (!patch) {
      notify(
        `${item.title} can’t move to This week because ${
          item.status === "active" ? "it is active" : "it would stay in Today"
        }.`,
      );
      return;
    }
    connection.mutate({
      type: "UPDATE_ITEM",
      input: { item_id: item.id, ...patch },
    });
  }

  /**
   * The schedule change that moves an item to This week (or Tomorrow, late in
   * the week), or undefined when no schedule change can: an active item stays
   * in Today whatever its schedule, like a refused radar drop.
   */
  function deferral(item: Item) {
    const patch = deferTo(item, weekStart());
    const lands = itemBand({ ...item, ...patch }, view.items, now, timezone);
    return lands === "this-week" || lands === "tomorrow" ? patch : undefined;
  }

  /**
   * Schedule an item for a later day. A time before that day would keep it in
   * Today, so it moves to the same time on that day.
   */
  function deferTo(item: Item, date: string) {
    const time = parseInstant(item.time_at ?? "");
    if (
      !item.time_at ||
      !Number.isFinite(time) ||
      workspaceCalendar(now, timezone).localDate(time) >= date
    )
      return { scheduled_on: date };
    return {
      scheduled_on: date,
      time_at: timeOnDate(item.time_at, date, timezone),
    };
  }

  /** The first day This week (or Tomorrow, late in the week) can take. */
  function weekStart() {
    return (
      firstDayOfBand("this-week", now, timezone) ??
      firstDayOfBand("tomorrow", now, timezone)!
    );
  }

  /** ✓ Done or Won't do from the item card, with Undo, like a radar drop. */
  function finishItem(item: Item, status: "done" | "cancelled") {
    const sent = connection.mutate({
      type: "SET_STATUS",
      input: { item_id: item.id, status },
    });
    if (!sent) return;
    setSelectedItem(null);
    setReplyId(undefined);
    // Finishing a parent finishes only it; say what stays open, like a drop.
    const progress = view.items.get(item.id)?.progress;
    const open = progress ? progress.total - progress.done : 0;
    const children =
      open > 0
        ? ` ${open} ${open === 1 ? "sub-item is" : "sub-items are"} still open.`
        : "";
    toasts.actions.show({
      text: `Marked ${item.title} ${status === "done" ? "done" : "won't do"}.${children}`,
      key: `finish:${item.id}`,
      undo: () =>
        connection.mutate({
          type: "UNDO_FINISH",
          input: { item_id: item.id },
        }),
    });
  }

  function switchLens(id: string) {
    if (!registry.some((entry) => entry.id === id)) return false;
    if (id === "dependencies" && inspectedGoal && !inspectedChain)
      focusGoal(inspectedGoal);
    showLens(id);
    return true;
  }

  function zoomBand(band: RadarBand | null, projectId?: string) {
    if (!radarLens) return false;
    if (
      projectId !== undefined &&
      !projects.some(({ id, hidden }) => id === projectId && hidden === 0)
    )
      return false;
    focusGoal(null);
    setLensId(radarLens.id);
    setRadarZoom({ band, projectId });
    return true;
  }

  function openGuidance() {
    if (!state.settings) return false;
    setActivePanel({ kind: "guidance" });
    return true;
  }

  /** The first open question in Needs you, which "reply to <agent>" answers. */
  function firstQuestion(agent?: string, includePending = false) {
    const rows = [...derived.groups.needs];
    for (const row of rows) {
      rows.push(...row.children);
      const { item } = row;
      if (
        hasOpenHandoff(item) &&
        (includePending || !pendingAnswers.has(item.id)) &&
        (!agent ||
          (item.agent_name ?? item.title).toLowerCase() === agent.toLowerCase())
      )
        return item;
    }
    return undefined;
  }

  // Handoff replies, like view commands, must bypass the chat queue. In
  // particular "close" can be an answer, not a command to close the card.
  function runLocalInput(text: string, shortcut = false) {
    if (replyId && !shortcut) {
      // A suggestion may have been clicked while the line was in reply
      // mode. Keep a second draft local until the user takes it back.
      if (pendingAnswers.has(replyId)) return "keep-draft" as const;
      setReplyId(undefined);
      if (replyTarget) answerLater(replyTarget, text);
      else notify("That question is no longer open.");
      return true;
    }
    const wanted = parseViewCommand(text);
    if (!wanted) return false;
    const note = (text: string, undo?: () => void) =>
      toasts.actions.show({ text, undo, quiet: true, key: "view-command" });
    switch (wanted.type) {
      case "zoom":
        if (!zoomBand(wanted.band)) return false;
        // Undo goes back to the whole radar.
        if (wanted.band)
          note(`Zoomed into ${RADAR_LABELS[wanted.band]}`, () =>
            zoomBand(null),
          );
        return true;
      case "open": {
        const item = matchItem(wanted.query, view.items.values());
        if (!item) return false;
        selectStreamItem(item.id, true);
        return true;
      }
      case "history":
      case "hidden":
        setActivePanel({ kind: wanted.type });
        return true;
      case "settings":
        if (!openSettings) return false;
        openSettings();
        return true;
      case "guidance":
        return openGuidance();
      case "review":
        if (!derived.rolledOver.size) {
          note("Nothing rolled over.");
          return true;
        }
        if (phone) showPlace(null);
        else closeItemCard();
        setReviewing(true);
        return true;
      case "reply": {
        const item = firstQuestion(wanted.agent);
        if (!item) return firstQuestion(wanted.agent, true) !== undefined;
        typeReply(item);
        return true;
      }
      case "close":
        if (activePanel) setActivePanel(null);
        else if (inspected) closeItemCard();
        else if (reviewing) setReviewing(false);
        return true;
    }
  }

  async function executeCommand(
    text: string,
    { selected }: { selected?: string },
  ): Promise<string | LocalCommandResult | undefined> {
    const selectedItem = selected
      ? (view.items.get(selected) ??
        (selected === inspected?.id ? inspected : undefined))
      : undefined;
    if (assistant.current && /^open chat$/i.test(text))
      return assistant.current.open();
    const context = {
      selected: selectedItem,
      items:
        selectedItem && !view.items.has(selectedItem.id)
          ? [...view.items.values(), selectedItem]
          : [...view.items.values()],
      today: Date.now(),
      timezone,
      projects: [...view.projects.values()],
      lenses: registry,
      shortcuts: state.settings?.shortcuts,
      unwantedRules: state.settings?.unwanted_rules ?? [],
    };
    const intent = interpretCommand(text, context);
    switch (intent.type) {
      case "unknown":
        if (assistant.current) return assistant.current.send(text);
        if (options?.freeText)
          return (await options.freeText(text, context)).text;
        return capabilities.command ? undefined : COMMAND_HELP;
      case "message":
        return intent.text;
      case "teach-unwanted": {
        const item = view.items.get(intent.id) ?? selectedItem;
        if (!item) return "That item is unavailable.";
        await teachUnwanted(item);
        return `Deleted “${intent.title}”. Edit the rule and save it.`;
      }
      case "token-label":
        allowed("tokens");
        setActivePanel({
          kind: "token-label",
          scope: intent.scope,
          project: intent.project,
        });
        return "";
      case "select":
        selectStreamItem(intent.id);
        return `Selected “${context.items.find(({ id }) => id === intent.id)?.title}”.`;
      case "details": {
        const canvasItem = view.items.get(intent.id);
        const item = canvasItem ?? selectedItem;
        if (!item) return "That item is unavailable.";
        const project =
          view.projects.get(item.project_id)?.name ?? item.project_id;
        const schedule = effectiveSchedule(item, view.items) ?? "Unscheduled";
        const time =
          item.time_type !== "flexible" && item.time_at
            ? `${item.time_type === "deadline" ? "Due" : "Fixed"} ${dateLabel(item.time_at, timezone)}`
            : undefined;
        const tags = JSON.parse(item.tags) as string[];
        const locks = JSON.parse(item.locked_fields) as string[];
        const children =
          canvasItem?.progress ?? progress(item, [...view.items.values()]);
        return [
          item.title,
          item.status,
          project,
          schedule,
          time,
          `Priority ${item.priority}`,
          tags.length ? `Tags ${tags.join(", ")}` : undefined,
          locks.length ? `Locked ${locks.join(", ")}` : undefined,
          children.total
            ? `${children.done} of ${children.total} children complete`
            : undefined,
        ]
          .filter(Boolean)
          .join(" · ");
      }
      case "lens":
        switchLens(intent.id);
        return `${registry.find(({ id }) => id === intent.id)?.label} lens.`;
      case "zoom":
        if (!zoomBand(intent.band, intent.project?.id))
          return radarLens && intent.project
            ? `${intent.project.title} is hidden. Show it first.`
            : "Radar is unavailable.";
        return intent.band
          ? `Zoomed into ${[intent.project?.title, intent.band.replace("-", " ")].filter(Boolean).join(" · ")}.`
          : "Whole radar.";
      case "time":
        return saveCommand(
          {
            type: "UPDATE_ITEM",
            input: {
              item_id: intent.id,
              scheduled_on: intent.date,
              time_type: intent.kind,
              time_at: timeInputInstant(
                `${intent.date}T${intent.time}`,
                timezone,
              ),
            },
          },
          `Updated the time for “${intent.title}”.`,
        );
      case "mutate":
        if (intent.mutation.type === "CREATE_TOKEN") allowed("tokens");
        if (
          [
            "CREATE_PROJECT",
            "UPDATE_PROJECT",
            "SET_AREAS",
            "MOVE_PROJECT",
            "DELETE_PROJECT",
          ].includes(intent.mutation.type)
        )
          allowed("projects");
        if (intent.mutation.type === "SET_TIMEZONE") allowed("account");
        if (intent.confirm) {
          confirmMutation(intent.mutation, intent.text);
          return "";
        }
        {
          // Read before the change: the inverse puts the old values back.
          const targetId =
            "item_id" in intent.mutation.input
              ? intent.mutation.input.item_id
              : undefined;
          const target = targetId
            ? (view.items.get(targetId) ??
              (inspected?.id === targetId ? inspected : undefined))
            : undefined;
          const undo = commandUndo(intent.mutation, target);
          const result = await saveCommand(intent.mutation, intent.text);
          return undo ? { ...result, undo } : result;
        }
      case "reopen-history": {
        const query = new URLSearchParams({
          q: intent.name.startsWith('"')
            ? intent.name.replace(/^"(.+)"$/, "$1")
            : intent.name.replace(/^the /i, ""),
          limit: "100",
        });
        const page = await getJson<HistoryPage>(`/api/history?${query}`);
        const matches = matchCommandName(intent.name, page.items);
        if (page.next_before)
          return "Use a more specific item name or open history.";
        if (matches.length !== 1)
          return matches.length
            ? `Matches ${matches.map(({ title }) => title).join(", ")}.`
            : `No match for “${intent.name}”.`;
        const [{ id, title }] = matches;
        return saveCommand(
          {
            type: "REOPEN_ITEM",
            input: { item_id: id, reason: intent.reason },
          },
          `Reopened “${title}”.`,
        );
      }
      case "revoke": {
        allowed("tokens");
        const rows =
          intent.kind === "token"
            ? (await getJson<TokenMetadata[]>("/api/tokens")).map(
                ({ id, label }) => ({ id, title: label }),
              )
            : (await getJson<ConnectedApp[]>("/api/connected-apps")).map(
                ({ id, client_name, label }) => ({
                  id,
                  title: `${client_name} · ${label}`,
                }),
              );
        const matches = matchCommandName(intent.name, rows);
        if (matches.length !== 1)
          return matches.length
            ? `Matches ${matches.map(({ title }) => title).join(", ")}.`
            : `No match for “${intent.name}”.`;
        const [{ id, title }] = matches;
        confirmMutation(
          intent.kind === "token"
            ? { type: "REVOKE_TOKEN", input: { token_id: id } }
            : { type: "REVOKE_CONNECTED_APP", input: { grant_id: id } },
          `Revoked “${title}”.`,
        );
        return "";
      }
      case "add-policy": {
        allowed("tokens");
        const workspaceDefault =
          state.settings?.add_policy ?? DEFAULT_ADD_POLICY;
        if (intent.name === null) {
          const policy = intent.policy ?? workspaceDefault;
          const result = await saveCommand(
            { type: "SET_ADD_POLICY", input: { policy } },
            `Set the workspace default for new items from agents to ${ADD_POLICY_LABELS[policy]}.`,
          );
          return {
            ...result,
            undo: {
              type: "SET_ADD_POLICY",
              input: { policy: workspaceDefault },
            },
          };
        }
        const [tokens, apps] = await Promise.all([
          getJson<TokenMetadata[]>("/api/tokens"),
          getJson<ConnectedApp[]>("/api/connected-apps"),
        ]);
        const rows = [
          ...tokens.map(({ id, label, add_policy }) => ({
            id,
            title: label,
            add_policy,
            kind: "token",
          })),
          ...apps.map(({ id, label, add_policy }) => ({
            id,
            title: label,
            add_policy,
            kind: "app",
          })),
        ];
        const matches = matchConnectionName(intent.name, rows);
        if (matches.length !== 1)
          return matches.length
            ? `Matches ${matches.map(({ title }) => title).join(", ")}.`
            : `No token or app is named “${intent.name}”.`;
        const [row] = matches;
        const mode = intent.policy
          ? ADD_POLICY_LABELS[intent.policy]
          : `Default (${ADD_POLICY_LABELS[workspaceDefault]})`;
        const result = await saveCommand(
          {
            type: "SET_ADD_POLICY",
            input: { token_id: row.id, policy: intent.policy },
          },
          `Set ${row.kind} “${row.title}” to ${mode}.`,
        );
        return {
          ...result,
          undo: {
            type: "SET_ADD_POLICY",
            input: { token_id: row.id, policy: row.add_policy },
          },
        };
      }
      case "workspace":
        switch (intent.command) {
          case "what needs me":
          case "what is blocked": {
            const needs = intent.command === "what needs me";
            const matches = visibleItems.filter((item) =>
              needs ? needsMe(item, now) : isBlocked(item),
            );
            if (!matches.length)
              return needs ? "Nothing needs you." : "Nothing is blocked.";
            return `${needs ? "Needs you" : "Blocked"} · ${matches.map(({ title }) => title).join(", ")}`;
          }
          case "not wanted rules": {
            const rules = state.settings?.unwanted_rules ?? [];
            if (!rules.length)
              return "No not-wanted rules yet. Say “don’t add … again” to add one.";
            openGuidance();
            return `Not wanted · ${rules.map(({ text }) => text).join("; ")}`;
          }
          case "edit guidance":
            if (!openGuidance())
              return "Guidance will be available when the workspace connects.";
            return "";
          case "history":
          case "hidden items":
            setActivePanel({
              kind: intent.command === "history" ? "history" : "hidden",
            });
            return "";
          case "show completed ghosts":
          case "hide completed ghosts":
          case "show finished items":
          case "hide finished items": {
            const show = intent.command.startsWith("show ");
            setShowGhosts(show);
            return show ? "Showing finished items." : "Finished items hidden.";
          }
          case "enable notifications":
            allowed("notifications");
            setActivePanel({ kind: "push" });
            return "";
          case "disable notifications":
          case "test notification":
            allowed("notifications");
            return runPushCommand(workspaceApi, intent.command);
          case "export workspace": {
            allowed("data");
            const link = document.createElement("a");
            link.href = "/api/export";
            link.download = "";
            link.click();
            return "Workspace export requested.";
          }
          case "reset workspace":
            allowed("data");
            confirmMutation(
              {
                type: "RESET_WORKSPACE",
                input: { confirmation: RESET_WORKSPACE_CONFIRMATION },
              },
              "Workspace reset. Your Inbox is now empty.",
            );
            return "";
          case "list projects":
            allowed("projects");
            setActivePanel({
              kind: "list",
              title: "Projects",
              rows: projects.map(({ id, name, hidden }) => ({
                id,
                title: name,
                detail: hidden ? "Hidden" : undefined,
              })),
            });
            return "";
          case "list tokens":
          case "connected apps": {
            allowed("tokens");
            const tokens = intent.command === "list tokens";
            const rows = tokens
              ? (await getJson<TokenMetadata[]>("/api/tokens")).map(
                  ({ id, label, scope, default_project_id, last_used_at }) => ({
                    id,
                    title: label,
                    detail: `${scope} · ${projects.find(({ id }) => id === default_project_id)?.name ?? "Inbox"} · ${last_used_at ? `Last used ${new Date(last_used_at).toLocaleString()}` : "Never used"}`,
                  }),
                )
              : (await getJson<ConnectedApp[]>("/api/connected-apps")).map(
                  ({ id, label, client_name, scope, last_used_at }) => ({
                    id,
                    title: `${client_name} · ${label}`,
                    detail: `${scope} · ${last_used_at ? `Last used ${new Date(last_used_at).toLocaleString()}` : "Never used"}`,
                  }),
                );
            setActivePanel({
              kind: "list",
              title: tokens ? "API tokens" : "Connected apps",
              rows,
            });
            return "";
          }
          case "shadow judge":
            allowed("shadow-judge");
            setActivePanel({ kind: "judge" });
            return "";
          case "model keys":
            allowed("model-keys");
            if (capabilities.command) return "A command model is configured.";
            return managed === false
              ? "Configure Workers AI or an Anthropic key to enable model-assisted commands."
              : "Model availability is managed by your host.";
          case "account":
            allowed("account");
            return `Signed in as ${user.email} · Workspace timezone ${timezone}.`;
          case "sign out":
            await signOutNow();
            return "";
        }
    }
  }

  /** Signs out through the host's action or the engine's own route. */
  async function signOutNow() {
    if (signOut) await signOut();
    else {
      const response = await fetch("/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error("Couldn’t sign out. Try again.");
    }
    onSessionExpired();
  }

  const accountProps = AccountSlot && {
    ...screenProps,
    onWorkspaceChange,
    openSettings: (screenId?: string) =>
      setActivePanel({ kind: "host", group: screenId }),
    signOut: signOutNow,
  };

  /**
   * Puts text in the text line, focused with the caret at its end, without
   * sending it: a first-run starter prompt or the Agents panel's "Or ask".
   */
  function fillLine(text: string) {
    setReplyId(undefined);
    command.newCommand();
    flushSync(() => command.setDraft(text));
    const line = command.line.current;
    if (!line) return;
    line.focus({ preventScroll: true });
    line.setSelectionRange(text.length, text.length);
  }

  // The headline block: in the header row on a desktop, beside the date and
  // agent pill; on a phone it scrolls with the list, above the radar.
  const daySentence = (
    <div className="day-sentence">
      {loading ? (
        <h1 aria-busy="true">
          <HeadlinePlaceholder />
        </h1>
      ) : (
        <h1 data-needs={derived.groups.needs.length > 0}>
          {firstRun ? (
            FIRST_RUN_HEADLINE
          ) : derived.groups.needs.length ? (
            <NeedsHeadline
              rows={derived.groups.needs}
              projects={view.projects}
              open={selectStreamItem}
            />
          ) : (
            derived.sentence.attention
          )}
        </h1>
      )}
      <p className="day-counts">
        {loading && <CountsPlaceholder />}
        {phone ? (
          [
            derived.counts.today ? derived.counts.today + " left today" : null,
            counts.done,
            counts.rolledOver,
          ]
            .filter(Boolean)
            .join(" · ")
        ) : (
          <>
            {[counts.today, counts.done].filter(Boolean).join(" · ")}
            {counts.hidden && (
              <>
                {(counts.today || counts.done) && " · "}
                <HiddenPopover
                  label={counts.hidden}
                  hidden={{ ...derived.hidden, empty: emptyProjects }}
                  projects={view.projects}
                  showEmptyProject={showEmptyProject}
                  showProject={
                    canEdit
                      ? (id) =>
                          connection.mutate({
                            type: "UPDATE_PROJECT",
                            project_id: id,
                            input: { hidden: 0 },
                          })
                      : undefined
                  }
                  showItem={
                    canEdit
                      ? (id) => updateItem(id, { hidden: false })
                      : undefined
                  }
                  openItem={selectStreamItem}
                />
              </>
            )}
            {counts.rolledOver &&
              (counts.today || counts.done || counts.hidden
                ? ` · ${counts.rolledOver}`
                : counts.rolledOver)}
          </>
        )}
      </p>
    </div>
  );

  // List keeps the lens mounted with display:none. Re-measure it in
  // Radar's layout effect when it becomes visible, before the next paint.
  const visiblePhoneTab = phone
    ? !loading && !state.items.size
      ? "list"
      : phoneTab
    : undefined;
  const workspace = (
    <div
      className="attention-app"
      ref={shell}
      // A new workspace's phone shows the List view, where its card sits.
      data-phone-tab={visiblePhoneTab}
      data-first-run={firstRun || undefined}
      data-reviewing={(phone && reviewing) || undefined}
      data-cold-start={coldStartPhase ?? undefined}
    >
      <header className="attention-header">
        {phone ? (
          <PhoneHeader
            areas={areas}
            area={activeArea}
            chooseArea={(value) => {
              closeItemCard();
              setTeaching(null);
              setReviewing(false);
              setPlace(null);
              focusGoal(null);
              setPhoneChoice(value);
              try {
                if (value === null) localStorage.removeItem(phoneAreaKey);
                else localStorage.setItem(phoneAreaKey, value);
              } catch {
                /* keep this choice for the visit */
              }
            }}
            day={derived}
            items={view.items}
            now={now}
            connectedCount={connectedCount}
            showConnections={showConnections}
            tab={phoneTab}
            choose={
              !loading && state.items.size
                ? (tab) => {
                    closeItemCard();
                    setTeaching(null);
                    setReviewing(false);
                    if (tab === "list") setPlace(null);
                    if (tab === "radar" && !inGraph && radarLens)
                      setLensId(radarLens.id);
                    choosePhoneTab(tab);
                  }
                : undefined
            }
            finished={showGhosts}
            toggle={() => setShowGhosts(!showGhosts)}
            showPlace={showPlace}
            review={() => {
              showPlace(null);
              setReviewing(true);
            }}
            open={(kind) => setActivePanel({ kind })}
            loading={loading}
            account={
              AccountSlot && accountProps
                ? (closeDrawer) => (
                    <AccountRow
                      row={<AccountSlot {...accountProps} part="row" />}
                      chose={closeDrawer}
                    >
                      <AccountSlot {...accountProps} part="menu" />
                    </AccountRow>
                  )
                : undefined
            }
            backToRadar={
              lens.id === "dependencies" && radarLens
                ? () => {
                    closeGraph();
                    choosePhoneTab("radar");
                  }
                : undefined
            }
          />
        ) : (
          <>
            <WorkspaceMenu
              wordmark={<Wordmark />}
              lensId={lens.id}
              backToRadar={
                lens.id === "dependencies" && radarLens ? closeGraph : undefined
              }
              addItem={() => {
                // Focus first: focusing the line reopens the conversation, which
                // a new command then closes.
                command.line.current?.focus({ preventScroll: true });
                setReplyId(undefined);
                command.newCommand();
                command.setDraft("add ");
              }}
              addDisabled={!live || command.busy || Boolean(command.voice)}
              openHistory={() => setActivePanel({ kind: "history" })}
              openHidden={() => setActivePanel({ kind: "hidden" })}
              hiddenCount={derived.counts.hidden}
              showFinished={showGhosts}
              toggleFinished={() => setShowGhosts(!showGhosts)}
              openAgents={() => setActivePanel({ kind: "agents" })}
              openGuidance={() => setActivePanel({ kind: "guidance" })}
              guidanceDisabled={!state.settings}
              openSettings={
                openSettings && !AccountSlot ? () => openSettings() : undefined
              }
              version={import.meta.env.HEED_VERSION}
            />
            {daySentence}{" "}
            <div className="attention-meta">
              {/* The first-run card's Connect an agent does what this would. */}
              {loading && <AgentPillPlaceholder />}
              {!loading && !firstRun && (
                <AgentStatus
                  items={view.items}
                  projects={view.projects}
                  now={now}
                  live={live}
                  connectedCount={connectedCount}
                  showConnections={showConnections}
                  select={(id) => selectStreamItem(id)}
                  manage={() => setActivePanel({ kind: "agents" })}
                />
              )}
              <time>{date}</time>
              {AccountSlot && accountProps && (
                <AccountMenu
                  trigger={<AccountSlot {...accountProps} part="trigger" />}
                >
                  <AccountSlot {...accountProps} part="menu" />
                </AccountMenu>
              )}
            </div>
          </>
        )}
      </header>
      <main className="attention-stage">
        <section
          className="attention-field"
          ref={phoneScroll}
          data-lens={lens.id}
          aria-keyshortcuts="1 2 3 4"
          aria-label={
            phone
              ? undefined
              : lens.id === "radar"
                ? "Attention field"
                : lens.label
          }
          onClick={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest(".radar-svg")
            )
              command.setHistoryOpen(false);
          }}
        >
          {phone &&
            (!place || visiblePhoneTab === "radar" || firstRun) &&
            !reviewing &&
            daySentence}
          {phone &&
            visiblePhoneTab === "list" &&
            !reviewing &&
            !loading &&
            !firstRun && (
              <div inert={Boolean(inspected || teaching)}>
                <PhoneList
                  day={derived}
                  projects={view.projects}
                  now={now}
                  place={place}
                  showPlace={showPlace}
                  select={selectStreamItem}
                  suggestions={suggestionsChip}
                />
              </div>
            )}
          <div
            className="attention-lens"
            role={phone ? "region" : undefined}
            aria-label={
              phone
                ? lens.id === "radar"
                  ? "Attention field"
                  : lens.label
                : undefined
            }
            onPointerOver={(event) => {
              if (!reviewing || !(event.target instanceof Element)) return;
              const bubble = event.target.closest(
                "[data-radar-bubble], [data-label-for]",
              );
              setLinkedId(
                bubble?.getAttribute("data-radar-bubble") ??
                  bubble?.getAttribute("data-label-for") ??
                  null,
              );
            }}
            onPointerLeave={() => reviewing && setLinkedId(null)}
          >
            <LensComponent
              radarHidden={visiblePhoneTab === "list"}
              tree={tree}
              projects={projects}
              projectDirectory={
                activeArea ? [...view.projects.values()] : undefined
              }
              items={view.items}
              filtered={filtered}
              changeDependency={changeDependency}
              savingDependency={dependencyEdit.busy}
              dependencyPick={activePick}
              endDependencyPick={() => setDependencyPick(undefined)}
              dependencies={dependencies}
              selectedId={selection}
              selectedProjectId={commandProject}
              now={now}
              timezone={timezone}
              live={live}
              showGhosts={showGhosts}
              emptyProjectIds={emptyProjectIds}
              goalId={focusedGoal}
              chainId={chainId}
              focusGoal={focusGoal}
              openDependencies={
                dependenciesLens && focusedGoal
                  ? () => showLens(dependenciesLens.id)
                  : undefined
              }
              dependenciesParent={radarViews.at(-1)?.item.title}
              closeDependencies={radarLens && closeGraph}
              select={(id) => {
                setCommandProject(undefined);
                if (lens.id === "list" && id) selectStreamItem(id);
                else {
                  setReplyId(undefined);
                  if (inGraph && !id) setChainAnchor(null);
                  setSelectedItem(id ? { id } : null);
                }
                const revision = selectionRevision.current;
                return () => selectionRevision.current === revision;
              }}
              editTitle={
                canEdit
                  ? (id) => {
                      setCommandProject(undefined);
                      setReplyId(undefined);
                      setSelectedItem({
                        id,
                        titleEditRequest: ++titleEditRequest.current,
                      });
                    }
                  : undefined
              }
              radarZoom={radarZoom}
              radarZoomApplied={radarZoomApplied}
              save={connection.save}
              move={connection.mutate}
              reschedule={reschedule}
              moveProject={(id, project) => updateItem(id, { project })}
              setPriority={setPriority}
              setPosition={(id, position) => placeItem(id, lens.id, position)}
              moveRadar={(id, { position, ...patch }, key = "radar") =>
                placeItem(id, key, position, patch)
              }
              reparent={(id, parent_id) => updateItem(id, { parent_id })}
              finish={(item_id, status) =>
                connection.mutate({
                  type: "SET_STATUS",
                  input: { item_id, status },
                })
              }
              undoFinish={(item_id) =>
                connection.mutate({ type: "UNDO_FINISH", input: { item_id } })
              }
              tagShapes={state.settings?.tag_shapes}
              startItem={(prefix, parentId) =>
                live && command.prefill(prefix, parentId)
              }
              startingItem={command.drafting}
              toasts={toasts.actions}
              dimmedIds={reviewDimmed ?? (selectedId ? undefined : replyDimmed)}
              replyIds={reviewing || selectedId ? undefined : replyIds}
              highlightedId={highlightedId}
              upNextIds={upNextIds}
              emptyHint={firstRun ? FIRST_RUN_RADAR_HINT : undefined}
              loading={loading}
              loadingStatus={
                loading && !(phone && phoneTab === "list")
                  ? loadingStatus
                  : undefined
              }
            />
          </div>
          {dependencyError && showDependencyErrorInline && (
            <p className="action-error" role="alert">
              {dependencyError}
            </p>
          )}
        </section>
        {loading ? (
          <StreamPlaceholder
            status={phone && phoneTab === "list" ? loadingStatus : undefined}
          />
        ) : (
          (!phone || reviewing || firstRun || inspected || teaching) && (
            <AttentionStream
              groups={derived.groups}
              rolledOver={derived.rolledOver}
              reviewButton={reviewButton}
              notes={derived.notes}
              timezone={timezone}
              items={view.items}
              projects={view.projects}
              now={now}
              selectedId={selectedId}
              select={selectStreamItem}
              editTitle={
                canEdit ? (id) => selectStreamItem(id, false, true) : undefined
              }
              reorder={canEdit ? connection.mutate : undefined}
              triage={canEdit ? triage : undefined}
              reviewing={reviewing}
              setReviewing={setReviewing}
              highlightedId={highlightedId}
              highlight={setLinkedId}
              finish={canEdit ? (item) => finishItem(item, "done") : undefined}
              answers={{
                pending: pendingAnswers,
                replying: replyTarget?.id,
                answer: answerLater,
                reply: typeReply,
                disabled: !live || command.busy,
                replyDisabled: command.clarification,
              }}
              closeCard={inspected ? closeItemCard : () => setTeaching(null)}
              suggestions={suggestionsChip}
              start={
                firstRun && (
                  <FirstRun
                    connect={() => setActivePanel({ kind: "agents" })}
                    say={fillLine}
                    disabled={!live || command.busy || Boolean(command.voice)}
                  />
                )
              }
              card={
                inspected ? (
                  <SelectedItem
                    key={inspected.id}
                    item={view.items.get(inspected.id) ?? inspected}
                    {...inspectedCard}
                    activity={activity}
                    attachments={
                      capabilities.attachments === true ? (
                        <ItemAttachments
                          itemId={inspected.id}
                          revision={`${state.snapshotRevision}:${state.attachmentRevision}`}
                          canEdit={canEdit}
                        />
                      ) : capabilities.attachments === false ? (
                        <p className="item-attachments-hint">
                          Attachments are not configured.
                        </p>
                      ) : undefined
                    }
                    titleEditRequest={selectedItem?.titleEditRequest}
                    titleEditEnded={() =>
                      updateSelectedItem((current) =>
                        current?.titleEditRequest === undefined
                          ? current
                          : { ...current, titleEditRequest: undefined },
                      )
                    }
                    setPriority={
                      canEdit
                        ? (priority) => setPriority(inspected.id, priority)
                        : undefined
                    }
                    rename={
                      canEdit
                        ? (title) => updateItem(inspected.id, { title })
                        : undefined
                    }
                    history={
                      <ItemActivity
                        item={inspected}
                        activity={activity}
                        timezone={timezone}
                        live={live}
                        save={connection.save}
                      />
                    }
                    openGraph={openGraph}
                    links={inspectedLinks ?? undefined}
                    selectItem={selectStreamItem}
                    startDependencyPick={
                      canPickDependency ? startDependencyPick : undefined
                    }
                    unlink={
                      live
                        ? (edge) =>
                            connection.mutate({
                              type: "SET_DEPENDENCY",
                              input: { ...edge, action: "remove" },
                            })
                        : undefined
                    }
                    state={
                      derived.notes.get(inspected.id)?.after
                        ? "waiting"
                        : derived.notes.get(inspected.id)?.ready
                          ? "ready"
                          : undefined
                    }
                    keep={
                      canEdit
                        ? () =>
                            connection.mutate({
                              type: "KEEP_ITEM",
                              input: { item_id: inspected.id },
                            })
                        : undefined
                    }
                    deleteUnwanted={
                      canEdit
                        ? () => {
                            connection.mutate({
                              type: "DELETE_UNWANTED_ITEM",
                              input: { item_id: inspected.id },
                            });
                            setSelectedItem(null);
                          }
                        : undefined
                    }
                    remove={
                      canEdit
                        ? () =>
                            confirmMutation(
                              {
                                type: "DELETE_ITEM",
                                input: { item_id: inspected.id },
                              },
                              `Deleted “${inspected.title}” and any children.`,
                            )
                        : undefined
                    }
                    teachUnwanted={
                      canEdit
                        ? () =>
                            void teachUnwanted(
                              view.items.get(inspected.id) ?? inspected,
                            ).catch((error: unknown) =>
                              notify(
                                error instanceof Error
                                  ? error.message
                                  : "Couldn’t delete the item.",
                              ),
                            )
                        : undefined
                    }
                    finish={
                      canEdit
                        ? (status) => finishItem(inspected, status)
                        : undefined
                    }
                    reopen={
                      canEdit
                        ? () =>
                            connection.mutate({
                              type: "REOPEN_ITEM",
                              input: {
                                item_id: inspected.id,
                                reason: "Reopened from the item card",
                              },
                            })
                        : undefined
                    }
                    close={closeItemCard}
                  />
                ) : teaching ? (
                  <UnwantedProposal
                    teaching={teaching}
                    live={live}
                    save={connection.save}
                    done={(message) => {
                      setTeaching(null);
                      if (message) notify(message);
                    }}
                  />
                ) : undefined
              }
            />
          )
        )}
      </main>

      <footer className="attention-footer">
        {/* While loading, a slow connection says so in the radar's centre
            instead, where it moves nothing. */}
        {!loading && state.connection !== "live" && (
          <p className="connection-status" role="status">
            {connectionLabels[state.connection]}
          </p>
        )}
        {state.error && (
          <ErrorBanner message={state.error} dismiss={connection.clearError} />
        )}
        {dependencyError && !showDependencyErrorInline && (
          <ErrorBanner
            message={dependencyError}
            dismiss={() => setDependencyEditGoal(null)}
          />
        )}
        <CommandBar
          compactHistory={heavyDay}
          dismissConversation={dismissConversation}
          compact={phone && reviewing}
          command={command}
          showMentions={showReplyMentions}
          shortcuts={
            loading ? [] : (state.settings?.shortcuts ?? defaultShortcuts)
          }
          shortcutScope={JSON.stringify([
            inspected?.id,
            replyTarget?.id,
            panel,
            lens.id,
            commandProject,
            reviewing,
            phoneTab,
          ])}
          hideShortcuts={firstRun}
          loading={loading}
          promptList={
            // No hint links before the workspace is there.
            loading
              ? []
              : commandPrompts({
                  // No chip for what a visible button already does: Up next's
                  // Review shows while the list does, with no card over it.
                  rolledOver:
                    reviewing ||
                    ((!phone || phoneTab === "list") &&
                      !inspected &&
                      !teaching &&
                      !reviewOffscreen)
                      ? 0
                      : derived.rolledOver.size,
                  replyTo: firstQuestion()?.agent_name ?? undefined,
                })
          }
          toasts={toasts.list}
          dismissToast={toasts.actions.dismiss}
          changeTarget={commandChangeTarget}
          live={live}
          placeholder={firstRun ? FIRST_RUN_PLACEHOLDER : undefined}
          replyName={replyTarget?.agent_name ?? replyTarget?.title}
          replyContext={
            replyTarget && {
              agent: replyTarget.agent_name ?? undefined,
              // As its Needs you row names it.
              title: listTitle(replyTarget),
              project: badgeProject(replyTarget.project_id, view.projects),
            }
          }
          exitReply={exitReply}
        />
      </footer>

      {panel === "agents" && (
        <AgentsPanel
          close={closePanel}
          showConnections={showConnections}
          showMcpUsage={showAgentUsage}
          openAtUsage={
            activePanel?.kind === "agents" && activePanel.openAtUsage
          }
          items={view.items}
          projects={view.projects}
          agentsConnected={connected}
          addPolicy={state.settings?.add_policy ?? DEFAULT_ADD_POLICY}
          now={now}
          live={live}
          save={connection.save}
          ask={(text) => {
            closePanel();
            fillLine(text);
          }}
        />
      )}
      {panel === "hidden" && (
        <Panel title="Hidden items" close={closePanel}>
          {/* Only what the person hid: a project left off the radar for
              having nothing drawn is not hidden (the header's "N hidden"
              popover offers to show it). */}
          {!hidden.projects.length && !hidden.items.length ? (
            <p className="empty">Nothing is hidden.</p>
          ) : (
            <>
              {hidden.projects.length > 0 && (
                <section aria-label="Hidden projects">
                  <h3>Projects</h3>
                  <ul className="item-list hidden-list">
                    {hidden.projects.map((project) => (
                      <li key={project.id}>
                        <span>{project.name}</span>
                        <button
                          className="subtle"
                          type="button"
                          aria-label={`Show ${project.name}`}
                          disabled={!canEdit}
                          onClick={() =>
                            connection.mutate({
                              type: "UPDATE_PROJECT",
                              project_id: project.id,
                              input: { hidden: 0 },
                            })
                          }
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
                  {hidden.projects.length > 0 && <h3>Items</h3>}
                  <ul className="item-list hidden-list">
                    {hidden.items.map((item) => (
                      <li key={item.id}>
                        <button
                          className="text-control"
                          type="button"
                          onClick={() => {
                            selectStreamItem(item.id);
                            closePanel();
                          }}
                        >
                          {item.title}
                        </button>
                        <button
                          className="subtle"
                          type="button"
                          aria-label={`Show ${item.title}`}
                          disabled={!canEdit}
                          onClick={() => updateItem(item.id, { hidden: false })}
                        >
                          Show
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </Panel>
      )}
      {panel === "history" && (
        <Panel title="Workspace history" close={closePanel}>
          <StreamHistory
            key={state.resetVersion}
            projects={projects}
            timezone={timezone}
            live={live}
            openIds={openHistoryIds}
            pendingIds={pendingReopens}
            reopen={(item_id, reason) =>
              connection.mutate({
                type: "REOPEN_ITEM",
                input: { item_id, reason },
              })
            }
          />
        </Panel>
      )}
      {panel === "guidance" && state.settings && (
        <Guidance
          settings={state.settings}
          unwantedRules={view.settings?.unwanted_rules ?? []}
          live={live}
          save={connection.save}
          close={closePanel}
        />
      )}
      {panel === "push" && (
        <Panel title="Notifications" close={closePanel}>
          <EnableNotifications
            finish={(message) => {
              notify(message);
              closePanel();
            }}
          />
        </Panel>
      )}
      {activePanel?.kind === "token-label" && (
        <TokenLabel
          close={closePanel}
          scope={activePanel.scope}
          projectName={activePanel.project?.title ?? "Inbox"}
          create={async (label) => {
            const { scope, project } = activePanel;
            await saveCommand(
              {
                type: "CREATE_TOKEN",
                input: {
                  label,
                  scope,
                  ...(project && { default_project_id: project.id }),
                },
              },
              "",
            );
          }}
        />
      )}
      {activePanel?.kind === "token" && (
        <Panel title="Token created" close={closePanel}>
          <TokenSecret created={activePanel.created} />
        </Panel>
      )}
      {activePanel?.kind === "confirm" && (
        <Panel title={activePanel.title} close={closePanel}>
          <ConfirmCommand
            phrase={activePanel.phrase}
            description={activePanel.description}
            confirm={async () => {
              notify(
                (await saveCommand(activePanel.mutation, activePanel.result))
                  .summary,
              );
              closePanel();
            }}
          />
        </Panel>
      )}
      {activePanel?.kind === "list" && (
        <Panel title={activePanel.title} close={closePanel}>
          {activePanel.rows.length ? (
            <ul className="item-list">
              {activePanel.rows.map(({ id, title, detail }) => (
                <li key={id}>
                  <strong>{title}</strong>
                  {detail && <p className="muted">{detail}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">Nothing to show.</p>
          )}
        </Panel>
      )}
      {panel === "judge" && (
        <Panel title="Shadow judge" close={closePanel}>
          <ShadowJudgeAgreement revision={state.judgeAgreementRevision} />
        </Panel>
      )}
      {panel === "host" && !groupedSettings && (
        <Panel title="Settings" close={closePanel} className="phone-settings">
          <button
            type="button"
            onClick={() => setActivePanel({ kind: "hidden" })}
          >
            Hidden items · {derived.counts.hidden}
          </button>
          {!options?.hideScreens?.includes("notifications") && (
            <button
              type="button"
              onClick={() => setActivePanel({ kind: "push" })}
            >
              Notifications
            </button>
          )}
          {showAgentUsage && (
            <button type="button" onClick={() => openSettings?.("usage")}>
              Usage &amp; billing
            </button>
          )}
          <small>Heed {import.meta.env.HEED_VERSION}</small>
        </Panel>
      )}
      {panel === "host" && groupedSettings && (
        <SettingsPanel
          screens={options?.extraSettingsScreens ?? []}
          screenProps={screenProps}
          group={activePanel?.kind === "host" ? activePanel.group : undefined}
          openAgentUsage={openAgentUsage}
          close={closePanel}
        />
      )}
    </div>
  );
  return (
    <ProjectColorsProvider value={projectColors}>
      {workspace}
    </ProjectColorsProvider>
  );
}

const SHOW_GHOSTS_KEY = "heed.showGhosts";
const SHOWN_EMPTY_KEY = "heed.shownEmptyProjects";
/** How long an answer to a question waits, with Undo, before it is sent. */
export const ANSWER_DELAY_MS = 5_000;

/**
 * What identifies an open question: its text, its suggested replies and who
 * asked it. Nothing when the item has no open question.
 */
function questionKey(
  item:
    | Pick<
        Item,
        "handoff" | "status" | "handoff_note" | "handoff_options" | "agent_name"
      >
    | undefined,
) {
  if (!item || !hasOpenHandoff(item)) return null;
  return JSON.stringify([
    item.handoff_note,
    item.handoff_options,
    item.agent_name,
  ]);
}

/**
 * Whether a waiting answer no longer matches its question. An off-canvas item
 * this browser can't currently see is left to the server's own checks.
 */
function questionChanged(
  pending: { question: string | null; onCanvas: boolean },
  item: Parameters<typeof questionKey>[0],
) {
  if (!item) return pending.onCanvas;
  return questionKey(item) !== pending.question;
}
/** How long a command zoom waits for its project to reach this browser. */
const COMMAND_ZOOM_WAIT_MS = 5_000;

function readShownEmpty(): ReadonlySet<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(SHOWN_EMPTY_KEY) ?? "[]");
    return new Set(
      Array.isArray(stored)
        ? stored.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

function readShowGhosts() {
  try {
    return localStorage.getItem(SHOW_GHOSTS_KEY) === "true";
  } catch {
    return false;
  }
}

export function App({
  registry = lensRegistry,
  options,
  scopeSignal,
  onWorkspaceChange = () => {},
}: {
  registry?: readonly [Lens, ...Lens[]];
  options?: MountAppOptions;
  scopeSignal?: AbortSignal;
  onWorkspaceChange?: () => void;
} = {}) {
  const [session, setSession] = useState<Session>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [expireSession] = useState(() => (devLoginEnabled = false) => {
    setSession((current) =>
      current.status === "signed-in"
        ? { status: "signed-out", devLoginEnabled }
        : current,
    );
  });
  const [reauthenticate] = useState(() => () => {
    setSession({ status: "loading" });
    setAttempt((value) => value + 1);
  });
  const [api] = useState(() => createApi(reauthenticate, scopeSignal));
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const isActive = () => !signal.aborted && !scopeSignal?.aborted;
    async function checkSession() {
      try {
        const response = await fetch("/api/me", { signal });
        if (response.status === 401) {
          const data = await response.json().catch(() => ({}));
          if (isActive())
            setSession({
              status: "signed-out",
              devLoginEnabled: data?.devLoginEnabled === true,
            });
          return;
        }
        if (response.status === 403) {
          const data = await response.json().catch(() => ({}));
          if (!controller.signal.aborted)
            setSession({
              status: "error",
              message:
                data.error?.limit === "connect" &&
                typeof data.error.message === "string"
                  ? data.error.message
                  : undefined,
            });
          return;
        }
        if (!response.ok) throw new Error("Session lookup failed");
        const { user, workspaceId, role, capabilities, managed, solv } =
          await response.json();
        if (
          typeof user?.id !== "string" ||
          typeof user.email !== "string" ||
          typeof workspaceId !== "string"
        )
          throw new Error("Invalid session");
        if (isActive())
          setSession({
            status: "signed-in",
            user: {
              id: user.id,
              email: user.email,
              name: typeof user.name === "string" ? user.name : null,
            },
            workspaceId,
            role: typeof role === "string" ? role : "owner",
            managed: typeof managed === "boolean" ? managed : undefined,
            solv:
              typeof solv?.widgetUrl === "string" &&
              typeof solv?.assistantKey === "string"
                ? { widgetUrl: solv.widgetUrl, assistantKey: solv.assistantKey }
                : undefined,
            capabilities: {
              command: capabilities?.command === true,
              transcription: capabilities?.transcription === true,
              attachments:
                typeof capabilities?.attachments === "boolean"
                  ? capabilities.attachments
                  : undefined,
            },
          });
      } catch {
        if (isActive()) setSession({ status: "error" });
      }
    }
    void checkSession();
    return () => controller.abort();
  }, [attempt, scopeSignal]);

  if (session.status === "signed-in") {
    return (
      <ApiContext.Provider value={api}>
        <Workspace
          session={session}
          options={options}
          registry={registry}
          onSessionExpired={expireSession}
          onWorkspaceChange={onWorkspaceChange}
          scopeSignal={scopeSignal}
        />
      </ApiContext.Provider>
    );
  }

  // The first paint is already the workspace's layout, at its final size.
  if (session.status === "loading")
    return <SessionShell lens={registry[0]} status="Checking your session…" />;

  const SignIn = options?.signIn;
  if (session.status === "signed-out" && SignIn) {
    const { pathname, search, hash } = window.location;
    return <SignIn returnTo={pathname + search + hash} />;
  }

  const item = new URLSearchParams(window.location.search).get("item");
  const signInQuery = item ? `?item=${encodeURIComponent(item)}` : "";
  return (
    <main className="sign-in">
      <div className="sign-in-card">
        <h1>
          <Wordmark />
        </h1>
        {session.status === "error" && (
          <>
            <p role="alert">
              {session.message ?? "Couldn’t check your session."}
            </p>
            <button type="button" className="primary" onClick={reauthenticate}>
              Try again
            </button>
          </>
        )}
        {session.status === "signed-out" && (
          <>
            <p>Sign in to your workspace.</p>
            <a className="primary" href={`/auth/login${signInQuery}`}>
              Sign in with Google
            </a>
            {session.devLoginEnabled && (
              <a className="dev-login" href={`/auth/dev-login${signInQuery}`}>
                Development sign-in
              </a>
            )}
          </>
        )}
      </div>
    </main>
  );
}
