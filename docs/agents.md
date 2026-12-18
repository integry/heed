# Connect agents to Heed

## Connect with sign-in

Add `https://your-heed.example/mcp` as a remote Streamable HTTP server in an OAuth-capable MCP client and use its Connect or Sign in action. Sign in to Heed, verify the workspace and app on the consent screen, and enter the agent label you want to see on the canvas. **Report** is selected by default. Choose **Steer** only for an app you trust to change workspace guidance and protected item fields.

To disconnect an app, click the agent count in the header to open the **Agents** panel, choose **Disconnect** on its row and confirm. The client will need your consent to connect again. The same panel shows the setup steps for Claude Code, Cursor, Codex, ChatGPT and other clients with your workspace's address filled in.

## Connect with an API token

[Create a Heed API token](self-hosting.md#first-sign-in-and-api-token) with `report` scope for each agent or hook. Use `steer` for a human-operated client that needs to change guidance or other protected fields. Set these variables in the environment that launches your client, substituting your Heed origin and the issued token.

```sh
export HEED_URL='https://your-heed.example'
export HEED_TOKEN='your-issued-token'
```

Heed uses Streamable HTTP at `/mcp`. The server sends current workspace guidance on initialization. If `guidance_updated_at` changes during a run, use `get_canvas` to read the latest guidance.

A `report` connection can add and report on items, raise handoffs and create projects. A `steer` connection can also rename, hide, reorder and delete projects, delete items, withdraw a handoff, and change guidance and the timezone. `project` parameters take a project name or ID.

After connecting, call `list_projects` if you need project IDs, then `list_items` to find work you are already assigned. For example, pass `{"project_ids":["<project-id>"],"statuses":["active","blocked"]}`. You can also filter by title, parent or the item's last update. For a time range, supply timezone-aware timestamps: `updated_from` is inclusive and `updated_before` is exclusive. A page defaults to 20 items (max 50); pass its `next_cursor` back as `cursor` with the same filters and connection for the next page. If items are changing while you page, start over for a fresh view.

`list_items` returns only identification, placement, status and last update. Call `get_item` for links, recent events, prerequisites or other details before acting. Completed and hidden items are omitted by default; explicitly select a completed status or pass `include_done`, and use `include_hidden` if needed. The existing `get_canvas` still returns workspace guidance and a wider overview with `link_count` only.

Use the returned item ID to report progress, or create an item with `add_item` if you need one. A stable `external_key`, such as a pull request URL, lets repeated adds update the same item.

When you open a PR or preview, attach it with `report_progress` or `update_item`, for example `links: [{ "url": "https://github.com/acme/app/pull/42" }]`. Heed labels that one `PR #42`. You can supply an optional label; repeating the exact URL updates its supplied label without adding a duplicate. More than five distinct links is refused instead of replacing existing ones. Heed does not fetch link targets. Use `get_item` for the whole list. If you know the link but not the item ID, pass `link_url` to `get_item`, `report_progress`, or `update_item`; if the same link appears on several items, use the specific item ID. In the UI, select the item and type `link <url>` or `unlink <label|url>` in the command bar.

When the workspace advertises `attach_file`, use it for an actual file rather than an external link. Pass `item_id`, `name`, `mime`, and the exact `bytes` length. For files up to 512 KiB, also pass `content_base64` in a standalone MCP request. Otherwise use the returned `upload_url`, HTTP method and headers, plus the same Heed bearer token, to upload the raw bytes to this Heed instance before the ticket expires. Do not retry the same ticket after a failed transfer or put its headers in a report. Use `get_item` to list completed attachments and fetch their URLs with the same bearer token; URLs alone do not grant access. `get_canvas` returns counts instead of file details.

## Wait for a handoff answer

Use `flag_handoff` to ask a specific question. When there are obvious answers, pass up to four suggested replies in `options`. While waiting, call `report_progress` on the same item no more than once a minute. A heartbeat with just the item ID is enough. When the human replies, the response includes `handoff_answer` and the original `handoff_note`. The reply also appears in `update_item`, `POST /api/report`, and on the item in `get_canvas` until the item is flagged again, marked done, or cancelled.

## Claude Code

Add this to `.mcp.json` at the project root. Start Claude Code with the variables above and run `/mcp` to confirm the connection. [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp#environment-variable-expansion-in-mcp-json)

```json
{
  "mcpServers": {
    "heed": {
      "type": "http",
      "url": "${HEED_URL}/mcp",
      "headers": { "Authorization": "Bearer ${HEED_TOKEN}" }
    }
  }
}
```

## Cursor

Add this to `~/.cursor/mcp.json` for all projects or `.cursor/mcp.json` for one project. Launch Cursor with the variables above and check that Heed appears in MCP settings. [Cursor MCP configuration](https://cursor.com/docs/mcp#config-interpolation)

```json
{
  "mcpServers": {
    "heed": {
      "url": "${env:HEED_URL}/mcp",
      "headers": { "Authorization": "Bearer ${env:HEED_TOKEN}" }
    }
  }
}
```

## Codex

Add this to `~/.codex/config.toml` and substitute your Heed origin. Launch Codex with `HEED_TOKEN` set and run `/mcp` to check the connection. [Codex MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#streamable-http-servers)

```toml
[mcp_servers.heed]
url = "https://your-heed.example/mcp"
bearer_token_env_var = "HEED_TOKEN"
```

## Session start and stop hooks

Use `POST /api/report` to report directly from hooks. The hook below uses `curl` and `jq` and expects an existing open item. Set `HEED_ITEM_ID` to the ID returned by `get_canvas` or `add_item` before starting Claude Code. If you use a stable external key instead, substitute `external_key` and its value in the payload.

Save this as `.claude/hooks/heed-report.sh`.

```sh
#!/bin/sh
set -eu

# Skip sessions without a linked item.
[ -n "${HEED_ITEM_ID:-}" ] || exit 0
: "${HEED_URL:?Set HEED_URL}" "${HEED_TOKEN:?Set HEED_TOKEN}"

agent_name=${HEED_AGENT_NAME:-Claude Code}
case "$1" in
  start)
    payload=$(jq -nc --arg id "$HEED_ITEM_ID" --arg agent "$agent_name" \
      '{item_id: $id, agent_name: $agent, status: "active"}')
    ;;
  stop)
    # Stopping a turn can leave work in progress. Refresh the heartbeat.
    payload=$(jq -nc --arg id "$HEED_ITEM_ID" --arg agent "$agent_name" \
      '{item_id: $id, agent_name: $agent}')
    ;;
  *) exit 1 ;;
esac

curl --silent --show-error --fail --max-time 5 \
  --header "Authorization: Bearer $HEED_TOKEN" \
  --header "Content-Type: application/json" \
  --data "$payload" "${HEED_URL%/}/api/report" >/dev/null
```

For Claude Code, register the hooks in `.claude/settings.json`. `Stop` runs when Claude finishes a response. Use `SessionEnd` in its place if you want the heartbeat only on session exit. Report the actual outcome with `report_progress` when the work is done or blocked. [Claude Code hooks reference](https://code.claude.com/docs/en/hooks)

```json
{
  "hooks": {
    "SessionStart": [
      {
        "matcher": "startup|resume",
        "hooks": [
          {
            "type": "command",
            "command": "sh \"$CLAUDE_PROJECT_DIR/.claude/hooks/heed-report.sh\" start"
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "sh \"$CLAUDE_PROJECT_DIR/.claude/hooks/heed-report.sh\" stop"
          }
        ]
      }
    ]
  }
}
```

The script also works from other hook runners. Call it with `sh .claude/hooks/heed-report.sh start` at session start and `sh .claude/hooks/heed-report.sh stop` at session end, with the same environment variables.

## Write workspace guidance

Open **Guidance** in Heed and save up to 2,000 characters of standing instructions. Use the names of your projects, say where new work belongs, and give specific criteria for urgency and push notifications. Include how much detail you want in the workspace. If a handoff can wait, an agent can flag it for **Needs me** with `notify: false`.

Agents receive guidance when they connect and in `get_canvas`. The command bar also uses it, if enabled. Permissions, field locks, and limits still apply.

### Example guidance

**Billing week**

> Put invoice and payment work in Billing and schedule it for Today at high priority. Park routine marketing in the backlog unless it has a deadline. Flag decisions I owe you and send a push only if production payments are affected.

**Release checklist**

> Use one goal in Release for the rollout. Add a child item for each independently reviewable step. Keep progress notes to one line and link each completed step to its PR. Flag the go/no-go decision when checks pass. Send a push only if a failed check blocks today's release.

**Support triage**

> Keep one item per support case in Support. Schedule cases with a customer deadline for that day and keep routine follow-ups in the backlog. In handoff notes, include the decision you need and when you need it. Send a push if a customer cannot use the product and you need my input to restore access.

## MCP usage

Workspace owners can see the last seven UTC dates of MCP tool calls, broken
down by tool and by connected credential. The connection breakdown is capped;
workspace totals still include every measured call, including calls from the
in-app assistant and since-revoked credentials.

Estimated input and output tokens are each one logical JSON payload's UTF-8
byte count divided by four and rounded up. This gives a rough comparison of
which tools move the most data, not a provider's tokenizer, model context,
or billable usage. Output is measured once even when MCP carries both text
and structured versions. Inline `attach_file` base64 contributes to estimated
input; bytes sent separately with an upload ticket are not MCP arguments.
Accepted tool calls, including errors and unknown tools, are counted; discovery,
tool listing, rejected requests before tool dispatch, and framing are not.
Usage tracking stores only daily counts and estimates, not arguments, responses,
raw unknown tool names, or credentials.

## Token scopes

| Scope    | What it can do                                                                                                                                                                                                                                                                                                                  |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `report` | Read the canvas and guidance, add items and sub-items, record progress or status, edit unlocked fields, manage dependencies, reopen completed work, and flag handoffs. Handoffs can request push when Web Push is enabled and guidance calls for it. Updates to human-locked fields are ignored and listed in `ignored_fields`. |
| `steer`  | Do everything a report token can do, plus answer handoffs, replace guidance, move an existing item between projects, change visibility, change sort order and layout position, and unlock fields. Steering writes to lockable fields set human locks.                                                                           |

Create a token by typing "create a token for <label>" (or "new steer token for <label>") on the text line, and disconnect it from the **Agents** panel. Give each reporting agent or hook its own report token and reserve steer tokens for clients you operate yourself.
