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
  #changed = 0;
  #requested = 0;
  #moving = false;
  #other = 0;

  /** Records a call that ran, with the tool's reply. */
  ran(call: Call, content: string, isError: boolean) {
    this.#request(call);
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
        this.#added++;
        return;
      case "update_item":
        this.#changed++;
        return;
      case "update_items": {
        const count = field(result, "updated_count");
        if (typeof count === "number") this.#changed += count;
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

  #request({ name, input }: Call) {
    const changes = name === "update_items" ? field(input, "changes") : input;
    if (name === "update_item") this.#requested++;
    else if (name === "update_items") {
      const ids = field(input, "item_ids");
      this.#requested += Array.isArray(ids) ? ids.length : 0;
    } else return;
    if (
      field(changes, "project") !== undefined ||
      field(changes, "parent_id") !== undefined
    )
      this.#moving = true;
  }

  /** The summary for a command that reached its step limit. */
  stepLimitSummary() {
    const parts: string[] = [];
    if (this.#projects.length)
      parts.push(
        `created ${this.#projects.length === 1 ? "project" : "projects"} ${list(this.#projects)}`,
      );
    if (this.#added) parts.push(`added ${plural(this.#added, "item")}`);
    if (this.#changed) {
      const verb = this.#moving ? "moved" : "updated";
      parts.push(
        this.#requested > this.#changed
          ? `${verb} ${this.#changed} of ${plural(this.#requested, "item")}`
          : `${verb} ${plural(this.#changed, "item")}`,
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
