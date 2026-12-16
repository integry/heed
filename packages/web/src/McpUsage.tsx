import { useState } from "react";
import { useResource } from "./api";

interface UsageCounts {
  calls: number;
  estimated_input_tokens: number;
  estimated_output_tokens: number;
}

interface UsageSnapshot {
  days: number;
  totals: UsageCounts;
  tools: (UsageCounts & { tool: string })[];
  connections: (UsageCounts & { id: string; label: string })[];
}

interface UsageRow extends UsageCounts {
  key: string;
  label: string;
}

const count = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

/** Look first at the tools and connections with the largest estimated overhead. */
function byEstimatedUsage(a: UsageRow, b: UsageRow) {
  return (
    b.estimated_input_tokens +
      b.estimated_output_tokens -
      a.estimated_input_tokens -
      a.estimated_output_tokens ||
    b.calls - a.calls ||
    a.label.localeCompare(b.label)
  );
}

function UsageTable({
  heading,
  rows,
  code,
}: {
  heading: string;
  rows: UsageRow[];
  code?: boolean;
}) {
  return (
    <table className="mcp-usage-table">
      <caption>{heading}</caption>
      <thead>
        <tr>
          <th scope="col">{code ? "Tool" : "Connection"}</th>
          <th scope="col">Calls</th>
          <th scope="col">Est. input</th>
          <th scope="col">Est. output</th>
        </tr>
      </thead>
      <tbody>
        {rows.sort(byEstimatedUsage).map((row) => (
          <tr key={row.key}>
            <th scope="row">{code ? <code>{row.label}</code> : row.label}</th>
            <td>{count.format(row.calls)}</td>
            <td>{count.format(row.estimated_input_tokens)}</td>
            <td>{count.format(row.estimated_output_tokens)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function UsageDetails() {
  const { data, error, loading, reload } =
    useResource<UsageSnapshot>("/api/mcp-usage");

  return (
    <div className="mcp-usage-content" aria-busy={loading}>
      <div className="mcp-usage-heading">
        <p className="muted">
          {data
            ? `Last ${data.days} UTC days, including today.`
            : "Current workspace"}
        </p>
        <button
          className="subtle"
          type="button"
          disabled={loading}
          onClick={reload}
        >
          Refresh
        </button>
      </div>
      {loading && !data ? (
        <p role="status" className="muted">
          Loading MCP usage…
        </p>
      ) : error ? (
        <p role="alert">Couldn’t load MCP usage. Try refreshing.</p>
      ) : data?.totals.calls ? (
        <>
          <dl className="mcp-usage-totals">
            <div>
              <dt>Tool calls</dt>
              <dd>{count.format(data.totals.calls)}</dd>
            </div>
            <div>
              <dt>Est. input tokens</dt>
              <dd>{count.format(data.totals.estimated_input_tokens)}</dd>
            </div>
            <div>
              <dt>Est. output tokens</dt>
              <dd>{count.format(data.totals.estimated_output_tokens)}</dd>
            </div>
          </dl>
          <p className="muted">
            Token estimates are based on tool arguments and results. They
            exclude tool discovery and model context and aren’t billed usage.
          </p>
          <UsageTable
            heading="By tool"
            rows={data.tools.map((row) => ({
              ...row,
              key: row.tool,
              label: row.tool,
            }))}
            code
          />
          {data.connections.length > 0 && (
            <details className="mcp-usage-connections">
              <summary>By connection</summary>
              <UsageTable
                heading="Named connections"
                rows={data.connections.map((row) => ({ ...row, key: row.id }))}
              />
              <p className="muted">
                Workspace totals can include calls not listed under a named
                connection.
              </p>
            </details>
          )}
        </>
      ) : data ? (
        <p className="muted">No MCP tool calls recorded in this period.</p>
      ) : null}
    </div>
  );
}

/** Read the snapshot only while expanded. There is no background polling. */
export function McpUsage() {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="agents-section mcp-usage"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>MCP usage</summary>
      {open && <UsageDetails />}
    </details>
  );
}
