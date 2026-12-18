import { z } from "zod";
import {
  AreaNameSchema,
  assignAreas,
  renameArea,
  AddUnwantedRuleSchema,
  ItemIdSchema,
  LinkItemSelectorSchema,
  readItemLinks,
  UnwantedRuleIdSchema,
  ItemShapeSchema,
  PROJECT_COLORS,
  ProjectCodeSchema,
  ProjectColorSchema,
  projectIdentity,
  resolveProjectColors,
  TimezoneSchema,
} from "@heedwork/core";
import type { Actor, Project } from "@heedwork/core";
import type { LimitAction } from "./seams.js";
import type { Workspace } from "./workspace.js";
import { McpListItemsSchema } from "./mcp-canvas-queries.js";

const MAX_PROJECTS = 200;
const MAX_ITEM_EVENTS = 20;
const MAX_TEXT = 500;

const projectRef = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .describe("Project name or ID");
const projectName = z.string().trim().min(1).max(120);
const color = ProjectColorSchema;

interface WorkspaceTool<T> {
  name: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape> & z.ZodType<T>;
  /** What a report-scope caller is refused, as in "Report scope cannot <action>". */
  steer?: string;
  /** Reads are not recorded as agent writes. */
  read?: true;
  limit?: LimitAction;
  run: (
    workspace: Workspace,
    input: T,
    actor: Actor,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

function tool<T>(definition: WorkspaceTool<T>) {
  return definition as WorkspaceTool<unknown>;
}

function clip(value: unknown): unknown {
  if (typeof value === "string")
    return value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)}…` : value;
  if (Array.isArray(value)) return value.slice(0, 20).map(clip);
  if (value && typeof value === "object") return clipped(value);
  return value;
}

function clipped(row: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, clip(value)]),
  );
}

function toolProject(project: Project) {
  const { logo, ...fields } = project;
  return { ...fields, has_logo: Boolean(logo) };
}

/**
 * Workspace operations beyond item reporting. MCP and the text line expose the
 * same list, and the Workspace enforces scope for both.
 */
export const workspaceTools = [
  tool({
    name: "list_projects",
    description:
      "List project names and IDs without loading items. Use these IDs with list_items, or check for an existing project before creating one.",
    schema: z.strictObject({}),
    read: true,
    run: (workspace) => {
      const projects = workspace.listMcpProjects();
      const colors = resolveProjectColors(projects);
      return {
        projects: projects.slice(0, MAX_PROJECTS).map((project) => ({
          id: project.id,
          name: project.name.slice(0, 120),
          color: projectIdentity(project, colors)?.color ?? null,
          code: projectIdentity(project)?.code ?? null,
          area: project.area ?? null,
          hidden: Boolean(project.hidden),
          has_logo: Boolean(project.has_logo),
        })),
        may_have_more: projects.length > MAX_PROJECTS,
      };
    },
  }),
  tool({
    name: "list_items",
    description:
      "Find a small page of items for assigned work. Use list_projects for project IDs. Filter by project, status, title, parent (null for top-level), or updated time (from inclusive, before exclusive, with a timezone). Completed and hidden items are omitted by default; statuses can explicitly select done/cancelled. Reuse the same filters with next_cursor. For details, recent events or prerequisites, call get_item.",
    schema: McpListItemsSchema,
    read: true,
    run: (workspace, input, actor) => workspace.listMcpItems(actor, input),
  }),
  tool({
    name: "create_project",
    description:
      "Create a project so items can be placed in it. Returns the existing project when one already has this name. Then pass its name or ID as project to add_item.",
    schema: z.strictObject({
      name: projectName,
      color: color.optional(),
      code: ProjectCodeSchema.optional(),
    }),
    limit: "project.create",
    run: (workspace, { name, color, code }) => {
      const existing = workspace.findProject(name, false);
      return {
        project: toolProject(
          existing ??
            workspace.createProject({
              name,
              ...(color !== undefined && { color }),
              ...(code !== undefined && { code }),
            }),
        ),
        created: !existing,
      };
    },
  }),
  tool({
    name: "update_project",
    description: `Rename, recolour, re-badge, hide or show a project. Pass only the fields to change. Colours: ${PROJECT_COLORS.join(", ")}. code is the badge shown on its items: one to four letters or digits; null restores the default from the name. Use hidden: true for "hide project X" and hidden: false for "show project X". Inbox cannot be hidden. Pass logo: null to remove a logo.`,
    schema: z.strictObject({
      project: projectRef,
      name: projectName.optional(),
      color: color.nullable().optional(),
      code: ProjectCodeSchema.nullable().optional(),
      logo: z.null().optional(),
      hidden: z.boolean().optional(),
    }),
    steer: "change a project",
    run: (workspace, { project, hidden, ...patch }) => ({
      project: toolProject(
        workspace.updateProject(workspace.findProject(project).id, {
          ...patch,
          ...(hidden !== undefined && { hidden: hidden ? 1 : 0 }),
        }),
      ),
    }),
  }),
  tool({
    name: "set_tag_shape",
    description:
      "Draw items that carry a tag (a type of work such as call, review or research) as a square, diamond or hexagon on the radar. circle removes the shape. Tag the items with add_item or update_item.",
    schema: z.strictObject({
      tag: z.string().trim().min(1).max(40),
      shape: ItemShapeSchema,
    }),
    steer: "change item shapes",
    run: (workspace, { tag, shape }, actor) =>
      workspace.setTagShape(actor, tag, shape),
  }),
  tool({
    name: "set_project_area",
    steer: "change project areas",
    description:
      "Set a project’s Area by name or clear it with null, only on explicit user request. Agents may suggest an Area only for new projects when guidance names it. Never independently move existing projects.",
    schema: z.strictObject({
      project: projectRef,
      area: AreaNameSchema.nullable(),
    }),
    run: (workspace, { project, area }, actor) =>
      workspace.setAreas(
        actor,
        assignAreas(workspace.listProjects(), [
          { id: workspace.findProject(project).id, area },
        ]),
      ),
  }),
  tool({
    name: "rename_area",
    steer: "rename project areas",
    description:
      "Rename an Area across projects or remove it with null, only when explicitly directed by the user.",
    schema: z.strictObject({
      area: AreaNameSchema,
      name: AreaNameSchema.nullable(),
    }),
    run: (workspace, { area, name }, actor) =>
      workspace.setAreas(
        actor,
        renameArea(workspace.listProjects(), area, name),
      ),
  }),
  tool({
    name: "move_project",
    description:
      'Place a project in the radar\'s sector order. Pass exactly one of: direction (one place up or down), before or after (directly before or after that project), or index (0 is first among the visible projects other than Inbox; an index at or past their count puts it last). "Put X next to Y" is after: Y. Inbox keeps its place and cannot be moved or used as a position.',
    schema: z
      .strictObject({
        project: projectRef,
        direction: z.enum(["up", "down"]).optional(),
        before: projectRef.optional(),
        after: projectRef.optional(),
        index: z.int().min(0).optional(),
      })
      .refine(
        (input) =>
          ["direction", "before", "after", "index"].filter(
            (key) => input[key as keyof typeof input] !== undefined,
          ).length === 1,
        { message: "Pass exactly one of direction, before, after or index." },
      ),
    steer: "reorder projects",
    run: (workspace, { project, direction, before, after, index }) => {
      const { id } = workspace.findProject(project);
      const reference = (name: string) => workspace.findProject(name).id;
      const changed = workspace.moveProject(
        direction !== undefined
          ? { project_id: id, direction }
          : before !== undefined
            ? { project_id: id, before: reference(before) }
            : after !== undefined
              ? { project_id: id, after: reference(after) }
              : { project_id: id, index: index! },
      );
      return {
        project_id: id,
        moved: changed.length > 0,
        order: workspace
          .listProjects()
          .filter(({ hidden }) => !hidden)
          .map(({ name }) => name)
          .slice(0, 50),
      };
    },
  }),
  tool({
    name: "delete_project",
    description:
      "Delete an empty project. Move or delete its items first. Inbox cannot be deleted.",
    schema: z.strictObject({ project: projectRef }),
    steer: "delete a project",
    run: (workspace, { project }) => {
      const { id } = workspace.findProject(project);
      workspace.deleteProject(id);
      return { deleted_project_id: id };
    },
  }),
  tool({
    name: "delete_item",
    description:
      "Permanently delete an item and its children. Use only when the user explicitly asks to delete; to stop work on an item, cancel it with report_progress instead.",
    schema: ItemIdSchema,
    steer: "delete an item",
    run: (workspace, input, actor) => {
      const { item_id, deleted_count } = workspace.deleteItem(actor, input);
      return { deleted_item_id: item_id, deleted_count };
    },
  }),
  tool({
    name: "clear_handoff",
    description:
      "Withdraw the open question on an item without answering it, when it no longer needs the user.",
    schema: ItemIdSchema,
    steer: "clear a handoff",
    run: (workspace, input, actor) => ({
      item_id: workspace.clearHandoff(actor, input).item_id,
    }),
  }),
  tool({
    name: "unblock_item",
    description:
      "Unblock a blocked item when the user says it can go ahead: it returns to queued, or active if its agent reported in the last hour, and the block's reason is cleared.",
    schema: ItemIdSchema,
    steer: "unblock an item",
    run: (workspace, input, actor) => {
      const { item_id, items } = workspace.unblockItem(actor, input);
      return {
        item_id,
        status: items.find(({ id }) => id === item_id)?.status,
      };
    },
  }),
  tool({
    name: "set_timezone",
    description:
      "Set the workspace timezone as an IANA name such as Europe/Riga. Dates and 'today' follow it.",
    schema: z.strictObject({ timezone: TimezoneSchema }),
    steer: "change the timezone",
    run: (workspace, { timezone }) => {
      workspace.setTimezone(timezone);
      return { timezone };
    },
  }),
  tool({
    name: "add_unwanted_rule",
    description:
      "Teach Heed a kind of item the user does not want agents to add, when the user says so (\"don't add vehicle research stuff again\"). text is one short, general description of the kind, not one title. Agents' later adds of that kind are refused. Pass example_title and external_key when the rule comes from a specific item.",
    schema: AddUnwantedRuleSchema,
    steer: "change not-wanted rules",
    run: (workspace, input, actor) => {
      const { rule, created } = workspace.addUnwantedRule(actor, input);
      return { rule: { id: rule.id, text: rule.text }, created };
    },
  }),
  tool({
    name: "remove_unwanted_rule",
    description:
      "Remove a not-wanted rule by its ID (from not_wanted in get_canvas) when the user wants that kind of item again.",
    schema: UnwantedRuleIdSchema,
    steer: "change not-wanted rules",
    run: (workspace, input, actor) => {
      const rule = workspace.removeUnwantedRule(actor, input);
      return { removed_rule: { id: rule.id, text: rule.text } };
    },
  }),
  tool({
    name: "get_item",
    description: `Read one item by item_id or an exact link_url. Includes full links, its ${MAX_ITEM_EVENTS} most recent events (status changes, notes, handoffs, answers), and waiting_on (open prerequisites) or ready. Long text except link URLs is shortened.`,
    schema: LinkItemSelectorSchema,
    read: true,
    run: (workspace, input) => {
      const { links, ...item } = workspace.getItem(input);
      const selector = { item_id: item.id };
      const events = workspace.getItemEvents(selector);
      return {
        item: {
          ...clipped(item),
          links: readItemLinks(links),
          ...workspace.getItemDependencies(selector),
        },
        events: events.slice(0, MAX_ITEM_EVENTS).map(clipped),
        events_may_have_more: events.length > MAX_ITEM_EVENTS,
      };
    },
  }),
];

export const workspaceToolDefinitions = workspaceTools.map(
  ({ name, description, schema }) => {
    const parameters = z.toJSONSchema(schema, { io: "input" });
    delete parameters.$schema;
    return { name, description, parameters };
  },
);
