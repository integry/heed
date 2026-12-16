const DAY_MS = 86_400_000;
const DAYS = 7;
const CONNECTIONS_PER_DAY = 64;
const encoder = new TextEncoder();

export type McpUsageCounters = {
  calls: number;
  estimated_input_tokens: number;
  estimated_output_tokens: number;
};

export interface McpUsageSnapshot {
  days: number;
  totals: McpUsageCounters;
  tools: ({ tool: string } & McpUsageCounters)[];
  connections: ({ id: string; label: string } & McpUsageCounters)[];
}

export interface McpToolUsage {
  tool: string;
  inputBytes: number;
  outputBytes: number;
}

export function mcpJsonBytes(json: string): number {
  return encoder.encode(json).byteLength;
}

/** A low-overhead, tokenizer-agnostic estimate for one logical JSON payload. */
function estimatedTokens(bytes: number): number {
  return Math.ceil(bytes / 4);
}

export function createMcpUsageSchema(sql: SqlStorage): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS mcp_usage_daily (
      day INTEGER NOT NULL,
      dimension TEXT NOT NULL CHECK (dimension IN ('tool', 'connection')),
      key TEXT NOT NULL,
      calls INTEGER NOT NULL,
      estimated_input_tokens INTEGER NOT NULL,
      estimated_output_tokens INTEGER NOT NULL,
      PRIMARY KEY (day, dimension, key)
    ) WITHOUT ROWID
  `);
}

const sums = `SUM(calls) AS calls,
  SUM(estimated_input_tokens) AS estimated_input_tokens,
  SUM(estimated_output_tokens) AS estimated_output_tokens`;

export class McpUsage {
  #prunedDay?: number;

  constructor(
    private readonly sql: SqlStorage,
    private readonly now = Date.now,
  ) {}

  record({ tool, inputBytes, outputBytes }: McpToolUsage, tokenId?: string) {
    const day = Math.floor(this.now() / DAY_MS);
    if (this.#prunedDay !== day) {
      this.sql.exec(
        "DELETE FROM mcp_usage_daily WHERE day < ?",
        day - DAYS + 1,
      );
      this.#prunedDay = day;
    }
    const input = estimatedTokens(inputBytes);
    const output = estimatedTokens(outputBytes);
    // Two aggregate dimensions, in one upsert. Track a bounded number of
    // credentials per day; every call still contributes to the tool totals.
    this.sql.exec(
      `INSERT INTO mcp_usage_daily
         (day, dimension, key, calls, estimated_input_tokens, estimated_output_tokens)
       SELECT ?, 'tool', ?, 1, ?, ?
       UNION ALL
       SELECT ?, 'connection', ?, 1, ?, ?
       WHERE ? IS NOT NULL AND (
         EXISTS(SELECT 1 FROM mcp_usage_daily
           WHERE day = ? AND dimension = 'connection' AND key = ?)
         OR (SELECT COUNT(*) FROM mcp_usage_daily
           WHERE day = ? AND dimension = 'connection') < ?
       )
       ON CONFLICT(day, dimension, key) DO UPDATE SET
         calls = calls + excluded.calls,
         estimated_input_tokens = estimated_input_tokens + excluded.estimated_input_tokens,
         estimated_output_tokens = estimated_output_tokens + excluded.estimated_output_tokens`,
      day,
      tool,
      input,
      output,
      day,
      tokenId ?? null,
      input,
      output,
      tokenId ?? null,
      day,
      tokenId ?? null,
      day,
      CONNECTIONS_PER_DAY,
    );
  }

  snapshot(): McpUsageSnapshot {
    const day = Math.floor(this.now() / DAY_MS);
    const since = day - DAYS + 1;
    const tools = this.sql
      .exec<McpUsageSnapshot["tools"][number]>(
        `SELECT key AS tool, ${sums} FROM mcp_usage_daily
         WHERE dimension = 'tool' AND day BETWEEN ? AND ?
         GROUP BY key ORDER BY calls DESC, key`,
        since,
        day,
      )
      .toArray();
    const connections = this.sql
      .exec<McpUsageSnapshot["connections"][number]>(
        `SELECT tokens.id, tokens.label, ${sums}
         FROM mcp_usage_daily JOIN tokens ON tokens.id = mcp_usage_daily.key
         WHERE dimension = 'connection' AND day BETWEEN ? AND ?
         GROUP BY tokens.id, tokens.label ORDER BY calls DESC, tokens.id LIMIT ?`,
        since,
        day,
        CONNECTIONS_PER_DAY,
      )
      .toArray();
    const totals = tools.reduce<McpUsageCounters>(
      (total, tool) => ({
        calls: total.calls + tool.calls,
        estimated_input_tokens:
          total.estimated_input_tokens + tool.estimated_input_tokens,
        estimated_output_tokens:
          total.estimated_output_tokens + tool.estimated_output_tokens,
      }),
      { calls: 0, estimated_input_tokens: 0, estimated_output_tokens: 0 },
    );
    return { days: DAYS, totals, tools, connections };
  }
}
