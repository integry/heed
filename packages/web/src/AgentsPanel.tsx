import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ADD_POLICY_LABELS,
  type AddPolicy,
  type ConnectedApp,
  type Item,
  type TokenMetadata,
} from "@heedwork/core";
import { useResource, type Resource } from "./api";
import {
  formatMcpUsage,
  McpUsage,
  type McpUsageCounts,
  type McpUsageSnapshot,
} from "./McpUsage";
import {
  agentActivity,
  connectedAgents,
  type AgentSummary,
} from "./agent-status";
import { Panel, useAction } from "./workspace-controls";
import type { SaveMutation } from "./workspace-controls";

export interface AgentRow {
  /**
   * "agent": an agent working or waiting now under a name no token or app
   * carries; it reports through one of them, so it has nothing to disconnect.
   */
  kind: "token" | "app" | "agent";
  id: string;
  label: string;
  scope?: TokenMetadata["scope"];
  last_used_at: string | null;
  /** The connection's own add policy; null follows the workspace. */
  add_policy?: AddPolicy | null;
  client_name?: string;
  /**
   * The agent's state and last sighting, from the same `agentSummaries` the
   * header's agent menu reads, so the two views always agree.
   */
  summary: AgentSummary;
}

const TAB_STORAGE_KEY = "heed.agents.tab";
const tabs = [
  { id: "claude", label: "Claude Code" },
  { id: "cursor", label: "Cursor" },
  { id: "codex", label: "Codex" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "other", label: "Other" },
] as const;
type TabId = (typeof tabs)[number]["id"];

/**
 * The header menu's agents (`connectedAgents`), as the Agents dialog lists
 * them: tokens and connected apps, and any agent working or waiting now
 * under another name, in the menu's order: working, then waiting, stalled,
 * blocked and idle, each most recently seen first, never seen last.
 */
export function agentRows(
  tokens: readonly TokenMetadata[],
  apps: readonly ConnectedApp[],
  items: Iterable<Item>,
  now: number,
): AgentRow[] {
  const connections = [
    ...apps.map((app) => ({ kind: "app" as const, ...app })),
    ...tokens.map(({ id, label, scope, last_used_at, add_policy }) => ({
      kind: "token" as const,
      id,
      label,
      scope,
      last_used_at,
      add_policy,
    })),
  ];
  const summaries = connectedAgents(items, now, connections);
  const order = new Map(
    summaries.map((summary, index) => [summary.name.toLowerCase(), index]),
  );
  const rank = (label: string) => order.get(label.toLowerCase())!;
  return [
    ...connections,
    ...summaries
      .filter(({ connected }) => !connected)
      .map(({ name }) => ({
        kind: "agent" as const,
        id: name,
        label: name,
        last_used_at: null,
      })),
  ]
    .sort((a, b) => rank(a.label) - rank(b.label))
    .map((connection) => ({
      ...connection,
      summary: summaries[rank(connection.label)],
    }));
}

/** The text the Agents panel's "Or ask" row puts on the text line. */
export const ASK_FOR_TOKEN = "create a token for my CI bot";
/** The Steer pill's tooltip and accessible description. */
export const STEER_DESCRIPTION = "Steer: can also change projects and guidance";

/**
 * The muted line under an agent's activity: "Signed in" or "Token", with the
 * client's name only when it says something the agent's name doesn't.
 */
export function agentMeta(
  row: Pick<AgentRow, "kind" | "label" | "client_name">,
) {
  if (row.kind === "token") return "Token";
  if (row.kind === "agent") return "Reports through another connection";
  const client = row.client_name?.trim();
  return client && client.toLowerCase() !== row.label.trim().toLowerCase()
    ? `Signed in · ${client}`
    : "Signed in";
}

function readTab(): TabId {
  try {
    const stored = localStorage.getItem(TAB_STORAGE_KEY);
    return tabs.find(({ id }) => id === stored)?.id ?? "claude";
  } catch {
    return "claude";
  }
}

function Snippet({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLPreElement>(null);
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  function selectText() {
    const node = code.current;
    const selection = window.getSelection();
    if (!node || !selection) return;
    selection.selectAllChildren(node);
  }
  return (
    <div className="agent-snippet">
      <pre ref={code} tabIndex={0} aria-label={label}>
        {text}
      </pre>
      <button
        type="button"
        className="subtle"
        onClick={() => {
          // Start the write inside the click so browsers keep the user gesture.
          let write: Promise<void>;
          try {
            write = navigator.clipboard.writeText(text);
          } catch (error) {
            write = Promise.reject(error);
          }
          write.then(() => {
            setCopied(true);
            clearTimeout(reset.current);
            reset.current = setTimeout(() => setCopied(false), 1500);
          }, selectText);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function ConnectInstructions({ showList }: { showList: boolean }) {
  const [tab, setTab] = useState<TabId>(readTab);
  const tabRefs = useRef(new Map<TabId, HTMLButtonElement>());
  const url = `${window.location.origin}/mcp`;
  const appears = showList && (
    <li>It appears in the list above as soon as it connects.</li>
  );
  function choose(id: TabId) {
    setTab(id);
    try {
      localStorage.setItem(TAB_STORAGE_KEY, id);
    } catch {
      // Private browsing can refuse storage. The choice lasts for this view.
    }
  }
  function onKeyDown(event: KeyboardEvent) {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const index = tabs.findIndex(({ id }) => id === tab);
    const next = tabs[(index + step + tabs.length) % tabs.length].id;
    choose(next);
    tabRefs.current.get(next)?.focus();
  }
  const steps = {
    claude: (
      <>
        <li>
          Run this in a terminal:
          <Snippet
            label="Claude Code command"
            text={`claude mcp add --transport http heed ${url}`}
          />
        </li>
        <li>
          In Claude Code, run <code>/mcp</code>, choose heed and sign in. Give
          it a name you will recognise, like claude-code.
        </li>
        {appears}
      </>
    ),
    cursor: (
      <>
        <li>
          Add this to <code>~/.cursor/mcp.json</code>:
          <Snippet
            label="Cursor configuration"
            text={JSON.stringify({ mcpServers: { heed: { url } } }, null, 2)}
          />
        </li>
        <li>
          Open Cursor’s MCP settings and sign in to heed. Give it a name you
          will recognise, like cursor.
        </li>
        {appears}
      </>
    ),
    codex: (
      <>
        <li>
          Add this to <code>~/.codex/config.toml</code>:
          <Snippet
            label="Codex configuration"
            text={`[mcp_servers.heed]\nurl = ${JSON.stringify(url)}`}
          />
        </li>
        <li>
          In Codex, run <code>/mcp</code> and sign in to heed. Give it a name
          you will recognise, like codex.
        </li>
        {appears}
      </>
    ),
    chatgpt: (
      <>
        <li>
          Copy this MCP address:
          <Snippet label="ChatGPT connector address" text={url} />
        </li>
        <li>
          In ChatGPT, open Settings → Apps &amp; Connectors → Advanced settings
          and turn on Developer mode.
        </li>
        <li>
          Back in Apps &amp; Connectors, choose Create. Name it Heed, paste the
          address as the MCP server URL, choose OAuth and create it.
        </li>
        <li>
          Sign in to Heed when ChatGPT asks. Give it a name you will recognise,
          like chatgpt.
        </li>
        {appears}
      </>
    ),
    other: (
      <>
        <li>
          Use this MCP address:
          <Snippet label="MCP address" text={url} />
        </li>
        <li>
          Add it as a remote Streamable HTTP server and use the client’s Sign
          in.{showList && " If it can’t sign in, ask for a token below."}
        </li>
        {appears}
      </>
    ),
  }[tab];
  return (
    <section className="agents-section" aria-labelledby="agents-connect">
      <h3 id="agents-connect">Connect an agent</h3>
      <div className="agents-tabs" role="tablist" aria-label="Agent client">
        {tabs.map(({ id, label }) => (
          <button
            key={id}
            ref={(node) => {
              if (node) tabRefs.current.set(id, node);
              else tabRefs.current.delete(id);
            }}
            type="button"
            role="tab"
            id={`agents-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="agents-tab-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => choose(id)}
            onKeyDown={onKeyDown}
          >
            {label}
          </button>
        ))}
      </div>
      <ol
        className="agents-steps"
        role="tabpanel"
        id="agents-tab-panel"
        aria-labelledby={`agents-tab-${tab}`}
      >
        {steps}
      </ol>
      <p className="muted agents-note">
        Sign-in gives the agent Report access: it can add and update work and
        ask you questions. Choose Steer on the sign-in screen only for an agent
        you trust to change projects and guidance.
      </p>
    </section>
  );
}

const POLICIES = Object.keys(ADD_POLICY_LABELS) as AddPolicy[];

/**
 * A row of quiet segments choosing how new items are taken: a radio group,
 * never a dropdown.
 */
export function AddPolicyOptions<Value extends AddPolicy | null>({
  label,
  value,
  options,
  disabled,
  choose,
}: {
  label: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  disabled: boolean;
  choose: (value: Value) => void;
}) {
  return (
    <span className="add-policy-options" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          disabled={disabled}
          onClick={() => {
            if (option.value !== value) choose(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </span>
  );
}

/** The workspace default, at the top of the Agents dialog. */
function WorkspaceAddPolicy({
  policy,
  live,
  save,
}: {
  policy: AddPolicy;
  live: boolean;
  save: SaveMutation;
}) {
  const { busy, error, run } = useAction();
  return (
    <section
      className="agents-section add-policy-workspace"
      aria-labelledby="agents-add-policy"
    >
      <h3 id="agents-add-policy">New items from agents</h3>
      <div className="add-policy">
        <AddPolicyOptions
          label="New items from agents"
          value={policy}
          options={POLICIES.map((value) => ({
            value,
            label: ADD_POLICY_LABELS[value],
          }))}
          disabled={busy || !live}
          choose={(value) =>
            void run(() =>
              save(
                { type: "SET_ADD_POLICY", input: { policy: value } },
                { callerReportsError: true },
              ),
            )
          }
        />
      </div>
      <p className="muted">
        Suggest queues an agent’s new items for you to add or dismiss. Updates
        to existing items always go through.
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function RowAddPolicy({
  row,
  workspacePolicy,
  live,
  setPolicy,
}: {
  row: AgentRow;
  workspacePolicy: AddPolicy;
  live: boolean;
  setPolicy: (row: AgentRow, policy: AddPolicy | null) => Promise<void>;
}) {
  const { busy, error, run } = useAction();
  return (
    <div className="add-policy">
      <span className="add-policy-label">New items</span>
      <AddPolicyOptions<AddPolicy | null>
        label={`New items from ${row.label}`}
        value={row.add_policy ?? null}
        options={[
          {
            value: null,
            label: `Default (${ADD_POLICY_LABELS[workspacePolicy]})`,
          },
          ...POLICIES.map((value) => ({
            value,
            label: ADD_POLICY_LABELS[value],
          })),
        ]}
        disabled={busy || !live}
        choose={(value) => void run(() => setPolicy(row, value))}
      />
      {error && (
        <p role="alert" className="agent-row-error">
          {error}
        </p>
      )}
    </div>
  );
}

function AgentListRow({
  row,
  usage,
  projects,
  now,
  live,
  disconnect,
  workspacePolicy,
  setPolicy,
}: {
  row: AgentRow;
  usage?: McpUsageCounts;
  projects?: ReadonlyMap<string, { name: string }>;
  now: number;
  live: boolean;
  disconnect: (row: AgentRow) => Promise<void>;
  workspacePolicy: AddPolicy;
  setPolicy: (row: AgentRow, policy: AddPolicy | null) => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const { busy, error, run } = useAction();
  const { state } = row.summary;
  return (
    <li className="agent-row" data-state={state}>
      <div className="agent-row-title">
        <span className="agent-status" data-state={state} aria-hidden="true" />
        <strong>{row.label}</strong>
        {row.kind === "agent" ? null : row.scope === "steer" ? (
          <span
            className="agent-scope"
            data-scope="steer"
            title={STEER_DESCRIPTION}
          >
            Steer
            <span className="sr-only">
              {STEER_DESCRIPTION.slice("Steer".length)}
            </span>
          </span>
        ) : (
          <span className="agent-scope" data-scope={row.scope}>
            Report
          </span>
        )}
        {row.kind === "agent" ? null : confirming ? (
          <span className="agent-row-actions" role="group">
            <span>Disconnect {row.label}?</span>
            <button
              type="button"
              className="text-control"
              disabled={busy || !live}
              onClick={() => void run(() => disconnect(row))}
            >
              Yes
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              className="text-control"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              No
            </button>
          </span>
        ) : (
          <span className="agent-row-actions">
            <button
              type="button"
              className="text-control agent-disconnect"
              aria-label={`Disconnect ${row.label}`}
              onClick={() => setConfirming(true)}
            >
              Disconnect
            </button>
          </span>
        )}
      </div>
      <p className="agent-activity">
        {agentActivity(row.summary, now, projects)}
      </p>
      <p className="agent-row-meta">{agentMeta(row)}</p>
      {usage && usage.calls > 0 && (
        <p className="agent-row-meta">{formatMcpUsage(usage)}</p>
      )}
      {row.kind !== "agent" && (
        <RowAddPolicy
          row={row}
          workspacePolicy={workspacePolicy}
          live={live}
          setPolicy={setPolicy}
        />
      )}
      {error && (
        <p role="alert" className="agent-row-error">
          {error}
        </p>
      )}
    </li>
  );
}

function ConnectedList({
  items,
  usage,
  projects,
  tokens,
  apps,
  now,
  live,
  save,
  addPolicy,
}: {
  items: ReadonlyMap<string, Item>;
  usage?: McpUsageSnapshot;
  projects?: ReadonlyMap<string, { name: string }>;
  tokens: Resource<TokenMetadata[]>;
  apps: Resource<ConnectedApp[]>;
  now: number;
  live: boolean;
  save: SaveMutation;
  addPolicy: AddPolicy;
}) {
  const loaded = tokens.data && apps.data;
  const rows = loaded
    ? agentRows(
        tokens.data!.filter((token) => token.last_used_at != null),
        apps.data!,
        items.values(),
        now,
      )
    : [];
  // Keep unused credentials revocable without matching them to a live agent
  // with the same name or counting them as connections.
  const unused = loaded
    ? agentRows(
        tokens.data!.filter((token) => token.last_used_at == null),
        [],
        [],
        now,
      )
    : [];
  const usageById = new Map(
    usage?.connections.map((connection) => [connection.id, connection]),
  );
  const list = (rows: AgentRow[], connected = false) => (
    <ul className="agent-list">
      {rows.map((row) => (
        <AgentListRow
          key={`${row.kind}:${row.id}`}
          row={row}
          usage={
            connected && row.kind !== "agent"
              ? usageById.get(row.id)
              : undefined
          }
          projects={projects}
          now={now}
          live={live}
          disconnect={disconnect}
          workspacePolicy={addPolicy}
          setPolicy={setPolicy}
        />
      ))}
    </ul>
  );
  const failure = tokens.error ?? apps.error;
  async function disconnect(row: AgentRow) {
    await save(
      row.kind === "token"
        ? { type: "REVOKE_TOKEN", input: { token_id: row.id } }
        : { type: "REVOKE_CONNECTED_APP", input: { grant_id: row.id } },
      { callerReportsError: true },
    );
    tokens.reload();
    apps.reload();
  }
  async function setPolicy(row: AgentRow, policy: AddPolicy | null) {
    await save(
      { type: "SET_ADD_POLICY", input: { token_id: row.id, policy } },
      { callerReportsError: true },
    );
    if (row.kind === "app") apps.reload();
    else tokens.reload();
  }
  return (
    <section className="agents-section" aria-labelledby="agents-connected">
      <h3 id="agents-connected">
        Connected{loaded ? ` · ${rows.length}` : ""}
      </h3>
      {failure && !loaded ? (
        <p role="alert">{failure.message}</p>
      ) : !loaded ? (
        <p className="muted">Loading agents…</p>
      ) : rows.length ? (
        list(rows, true)
      ) : (
        <p className="muted">No agents connected yet.</p>
      )}
      {unused.length > 0 && (
        <>
          <h3>Unused tokens · {unused.length}</h3>
          {list(unused)}
        </>
      )}
    </section>
  );
}

export function AgentsPanel({
  close,
  showConnections,
  showMcpUsage,
  openAtUsage,
  ask,
  agentsConnected,
  ...list
}: {
  close: () => void;
  /**
   * Closes the panel and puts the "Or ask" phrasing on the text line, focused
   * and unsent.
   */
  ask: (text: string) => void;
  /** False when the host hides tokens and connected apps. */
  showConnections: boolean;
  /** Usage is restricted to the workspace owner. */
  showMcpUsage?: boolean;
  openAtUsage?: boolean;
  items: ReadonlyMap<string, Item>;
  projects?: ReadonlyMap<string, { name: string }>;
  agentsConnected?: number;
  /** The workspace's default add policy. */
  addPolicy: AddPolicy;
  now: number;
  live: boolean;
  save: SaveMutation;
}) {
  const canShowUsage = showConnections && showMcpUsage;
  const tokens = useResource<TokenMetadata[]>(
    showConnections ? "/api/tokens" : null,
    agentsConnected,
  );
  const apps = useResource<ConnectedApp[]>(
    showConnections ? "/api/connected-apps" : null,
    agentsConnected,
  );
  const usage = useResource<McpUsageSnapshot>(
    canShowUsage ? "/api/mcp-usage" : null,
  );
  // A hosted frontend can briefly be newer than its API. An unexpected
  // response must not prevent the owner from viewing and managing connections.
  const snapshot =
    usage.data?.totals &&
    Array.isArray(usage.data.tools) &&
    Array.isArray(usage.data.connections)
      ? usage.data
      : undefined;
  const usageError =
    usage.error ??
    (usage.data && !snapshot
      ? new Error("Unexpected MCP usage response")
      : undefined);
  return (
    <Panel title="Agents" close={close} className="agents-panel">
      {showConnections && (
        <WorkspaceAddPolicy
          policy={list.addPolicy}
          live={list.live}
          save={list.save}
        />
      )}
      {showConnections && (
        <ConnectedList {...list} tokens={tokens} apps={apps} usage={snapshot} />
      )}
      {canShowUsage && (
        <McpUsage
          resource={{ ...usage, data: snapshot, error: usageError }}
          openAtUsage={openAtUsage}
          connectionsLoading={tokens.loading || apps.loading}
        />
      )}
      <ConnectInstructions showList={showConnections} />
      {showConnections && (
        <section className="agents-section" aria-labelledby="agents-ask">
          <h3 id="agents-ask">Or ask</h3>
          <button
            type="button"
            className="agents-example"
            onClick={() => ask(ASK_FOR_TOKEN)}
          >
            <span className="agents-example-prompt" aria-hidden="true">
              ›
            </span>
            <span className="agents-example-text">{ASK_FOR_TOKEN}</span>
            <span className="agents-example-arrow" aria-hidden="true">
              →
            </span>
          </button>
          <p className="muted">
            For agents that can’t sign in, such as scripts and CI. The token is
            shown once, with the setup snippet.
          </p>
        </section>
      )}
    </Panel>
  );
}
