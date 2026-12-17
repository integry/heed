import { useEffect, useRef } from "react";
import type { Resource } from "./api";

export interface McpUsageCounts {
  calls: number;
  estimated_input_tokens: number;
  estimated_output_tokens: number;
}

export interface McpUsageSnapshot {
  days: number;
  totals: McpUsageCounts;
  tools: (McpUsageCounts & { tool: string })[];
  connections: (McpUsageCounts & { id: string; label: string })[];
}

interface UsageRow extends McpUsageCounts {
  key: string;
  label: string;
}

const count = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});

export function formatMcpUsage({
  calls,
  estimated_input_tokens,
  estimated_output_tokens,
}: McpUsageCounts) {
  const tokens = compact.format(
    estimated_input_tokens + estimated_output_tokens,
  );
  return `${count.format(calls)} ${calls === 1 ? "call" : "calls"} · ~${tokens} tokens this week`;
}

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

function UsageDetails({
  data,
  error,
  loading,
  reload,
}: Resource<McpUsageSnapshot>) {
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
            <div className="mcp-usage-connections">
              <UsageTable
                heading="By connection"
                rows={data.connections.map((row) => ({ ...row, key: row.id }))}
              />
              <p className="muted">
                Workspace totals can include calls not listed under a named
                connection.
              </p>
            </div>
          )}
        </>
      ) : data ? (
        <p className="muted">No MCP tool calls recorded in this period.</p>
      ) : null}
    </div>
  );
}

/** Shares the dialog's snapshot with the connected rows. No background polling. */
export function McpUsage({
  resource,
  openAtUsage,
  connectionsLoading,
}: {
  resource: Resource<McpUsageSnapshot>;
  openAtUsage?: boolean;
  connectionsLoading?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const initialScroll = useRef<number | null>(null);
  useEffect(() => {
    if (!openAtUsage) return;
    // The parent opens its modal in an effect; scroll once it can be laid out.
    const frame = requestAnimationFrame(() => {
      const target = heading.current;
      const dialog = target?.closest("dialog");
      if (!target || !dialog) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "start" });
      initialScroll.current = dialog.scrollTop;
    });
    return () => cancelAnimationFrame(frame);
  }, [openAtUsage]);
  useEffect(() => {
    if (!openAtUsage || connectionsLoading) return;
    const frame = requestAnimationFrame(() => {
      const previousScroll = initialScroll.current;
      initialScroll.current = null;
      const target = heading.current;
      const dialog = target?.closest("dialog");
      if (
        previousScroll === null ||
        !target ||
        document.activeElement !== target ||
        !dialog ||
        dialog.scrollTop !== previousScroll
      )
        return;
      // The async connection list can grow above the focused heading. Make
      // one correction only if the user hasn't moved the focus or scroll.
      const bounds = target.getBoundingClientRect();
      const top = dialog.getBoundingClientRect().top + dialog.clientTop;
      if (bounds.top < top || bounds.bottom > top + dialog.clientHeight)
        target.scrollIntoView?.({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [openAtUsage, connectionsLoading]);
  return (
    <section
      className="agents-section mcp-usage"
      aria-labelledby="agents-mcp-usage"
    >
      <h3
        id="agents-mcp-usage"
        ref={heading}
        tabIndex={openAtUsage ? -1 : undefined}
      >
        Usage · last 7 days
      </h3>
      <UsageDetails {...resource} />
    </section>
  );
}
