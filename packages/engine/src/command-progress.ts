import { workspaceTools } from "./workspace-tools.js";

const READ_TOOLS = new Set([
  "get_canvas",
  ...workspaceTools.filter(({ read }) => read).map(({ name }) => name),
]);

interface Call {
  name: string;
  input: unknown;
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === "object"
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

function parse(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function list(parts: string[]) {
  return parts.length < 2
    ? parts.join("")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * Tracks what a command's tool calls did, so a command that runs out of steps
 * can say what was applied instead of sending the user to check.
 */
export class CommandProgress {
  readonly #projects: string[] = [];
  #added = 0;
  /** Item edits by kind: requested (run or skipped) and actually applied. */
  readonly #edits = {
    moved: { requested: 0, applied: 0 },
    updated: { requested: 0, applied: 0 },
  };
  #other = 0;

  /** Records a call that ran, with the tool's reply. */
  ran(call: Call, content: string, isError: boolean) {
    const edit = this.#request(call);
    if (isError || READ_TOOLS.has(call.name)) return;
    const result = parse(content);
    switch (call.name) {
      case "create_project": {
        const name = field(field(result, "project"), "name");
        if (field(result, "created") === true && typeof name === "string")
          this.#projects.push(name.slice(0, 60));
        return;
      }
      case "add_item":
        // An existing external_key makes add_item an update, not an addition.
        if (field(result, "created") === true) this.#added++;
        else if (field(result, "created") === false) {
          this.#edits.updated.requested++;
          this.#edits.updated.applied++;
        }
        return;
      case "update_item":
        if (edit) edit.applied++;
        return;
      case "update_items": {
        const count = field(result, "updated_count");
        if (edit && typeof count === "number") edit.applied += count;
        return;
      }
      default:
        this.#other++;
    }
  }

  /** Records a call that the budget left unrun. */
  skipped(call: Call) {
    this.#request(call);
  }

  /** Counts a requested item edit under the kind its own input asks for. */
  #request({ name, input }: Call) {
    let count: number;
    if (name === "update_item") count = 1;
    else if (name === "update_items") {
      const ids = field(input, "item_ids");
      count = Array.isArray(ids) ? ids.length : 0;
    } else return undefined;
    const changes = name === "update_items" ? field(input, "changes") : input;
    const moving =
      field(changes, "project") !== undefined ||
      field(changes, "parent_id") !== undefined;
    const edit = this.#edits[moving ? "moved" : "updated"];
    edit.requested += count;
    return edit;
  }

  /** The summary for a command that reached its step limit. */
  stepLimitSummary() {
    const parts: string[] = [];
    if (this.#projects.length)
      parts.push(
        `created ${this.#projects.length === 1 ? "project" : "projects"} ${list(this.#projects)}`,
      );
    if (this.#added) parts.push(`added ${plural(this.#added, "item")}`);
    for (const [verb, { requested, applied }] of Object.entries(this.#edits)) {
      if (!applied) continue;
      parts.push(
        requested > applied
          ? `${verb} ${applied} of ${plural(requested, "item")}`
          : `${verb} ${plural(applied, "item")}`,
      );
    }
    if (this.#other)
      parts.push(
        `made ${plural(this.#other, parts.length ? "other change" : "change")}`,
      );
    if (!parts.length)
      return "Reached the step limit before making any changes. Ask again with a narrower request.";
    const done = list(parts);
    return `${done[0].toUpperCase()}${done.slice(1)} before reaching the step limit. Ask again to finish.`;
  }
}
