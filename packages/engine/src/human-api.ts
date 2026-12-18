import { attachmentsEnabled } from "./attachment-http.js";
import type { ZodType } from "zod";
import {
  AreaChangesSchema,
  ShortcutCommandSchema,
  GuidanceBodySchema,
  HandoffBodySchema,
  HistoryQuerySchema,
  ReopenBodySchema,
  ResetWorkspaceBodySchema,
  TimezoneBodySchema,
} from "@heedwork/core";
import {
  AddItemSchema,
  DependencyBodySchema,
  SetStatusBodySchema,
  UpdateItemSchema,
} from "@heedwork/core";
import {
  CreateProjectSchema,
  CreateTokenSchema,
  UpdateProjectSchema,
} from "@heedwork/core";
import { commandCapabilities, handleCommandApi } from "./command-api.js";
import { proposeUnwantedRule } from "./unwanted-proposal.js";
import type { AppContext, AppEnv } from "./app.js";
import { checkLimit, LimitError } from "./seams.js";
import { addItemWithLimit } from "./workspace.js";
import { apiError, workspaceOperationError } from "./api-response.js";
import type { HumanActor } from "./session.js";
import {
  PushEndpointSchema,
  PushSubscriptionSchema,
  vapidKeys,
} from "./web-push.js";

const updateItemBodySchema = UpdateItemSchema.omit({ item_id: true });

async function withJson<T>(
  request: Request,
  schema: ZodType<T>,
  operation: (input: T) => unknown,
  status = 200,
): Promise<Response> {
  const input = schema.safeParse(await request.json().catch(() => undefined));
  if (!input.success) {
    return apiError(400, "invalid_input", input.error.issues[0].message);
  }
  return Response.json(await operation(input.data), { status });
}

export async function handleHumanApi(
  request: Request,
  url: URL,
  session: HumanActor,
  env: AppEnv,
  app: AppContext,
): Promise<Response> {
  const { method } = request;
  const { pathname } = url;
  if (method === "GET" && pathname === "/api/me") {
    const keys = await app.keys.commandProvider(session.workspaceId);
    const widget = URL.parse(env.SOLV_WIDGET_URL?.trim() ?? "");
    const assistantKey = env.SOLV_ASSISTANT_KEY?.trim();
    const solv =
      widget?.protocol === "https:" &&
      !widget.username &&
      !widget.password &&
      assistantKey
        ? { widgetUrl: widget.href, assistantKey }
        : undefined;
    return Response.json({
      user: session.user,
      workspaceId: session.workspaceId,
      role: session.role,
      managed: keys.managed,
      capabilities: {
        ...commandCapabilities(keys.configuration),
        attachments: attachmentsEnabled(app),
      },
      solv,
    });
  }

  if (method === "POST" && pathname === "/api/unwanted-rules/propose")
    return proposeUnwantedRule(request, session, app);
  if (method === "POST" && pathname === "/api/command")
    return handleCommandApi(request, session, app, "command");
  if (method === "POST" && pathname === "/api/transcribe")
    return handleCommandApi(request, session, app, "transcribe");

  const actor = { kind: "human", user: session.user } as const;
  try {
    const workspace = () => app.workspace(session.workspaceId);
    switch (`${method} ${pathname}`) {
      case "GET /api/export":
      case "POST /api/reset": {
        if (session.role !== "owner")
          return apiError(403, "forbidden", "Workspace owner access required.");
        if (method === "POST") {
          return await withJson(request, ResetWorkspaceBodySchema, async () => {
            await workspace().resetWorkspace();
            return { ok: true };
          });
        }
        return new Response(await workspace().exportWorkspace(), {
          headers: {
            "Content-Type": "application/json",
            "Content-Disposition": 'attachment; filename="heed-workspace.json"',
          },
        });
      }
      case "POST /api/push/status":
        return await withJson(request, PushSubscriptionSchema, (input) =>
          workspace().getPushStatus(input),
        );
      case "POST /api/push/subscribe":
        if (!vapidKeys(env))
          return apiError(
            503,
            "push_unavailable",
            "Push notifications are not configured.",
          );
        return await withJson(request, PushSubscriptionSchema, (input) =>
          workspace().subscribePush(input),
        );
      case "DELETE /api/push/subscribe":
        return await withJson(request, PushEndpointSchema, (input) =>
          workspace().unsubscribePush(input),
        );
      case "POST /api/items":
        return await withJson(
          request,
          AddItemSchema,
          (input) =>
            addItemWithLimit(
              workspace,
              actor,
              input,
              app.limits,
              session.workspaceId,
            ),
          201,
        );
      case "POST /api/dependencies":
      case "DELETE /api/dependencies":
        return await withJson(request, DependencyBodySchema, (input) =>
          workspace().setDependency(actor, {
            ...input,
            action: method === "POST" ? "add" : "remove",
          }),
        );
      case "GET /api/projects":
        return Response.json(await workspace().listProjects());
      case "POST /api/projects":
        return await withJson(
          request,
          CreateProjectSchema,
          async (input) => {
            await checkLimit(app.limits, session.workspaceId, "project.create");
            return workspace().createProject(input);
          },
          201,
        );
      case "GET /api/settings":
        return Response.json(await workspace().getSettings());
      case "PUT /api/settings/timezone":
        return await withJson(
          request,
          TimezoneBodySchema,
          async ({ timezone }) => {
            await workspace().setTimezone(timezone);
            return { timezone };
          },
        );
      case "GET /api/settings/shortcuts":
        return Response.json(await workspace().getShortcuts(actor));
      case "POST /api/settings/shortcuts":
        return await withJson(request, ShortcutCommandSchema, (input) =>
          workspace().updateShortcut(actor, input),
        );
      case "PUT /api/settings/guidance":
        return await withJson(request, GuidanceBodySchema, ({ text }) =>
          workspace().setGuidance(actor, text),
        );
      case "GET /api/mcp-usage":
        if (session.role !== "owner")
          return apiError(403, "forbidden", "Workspace owner access required.");
        return Response.json(await workspace().getMcpUsage(), {
          headers: { "Cache-Control": "no-store" },
        });
      case "GET /api/tokens":
        return Response.json(await workspace().listTokens());
      case "GET /api/connected-apps":
        return Response.json(await workspace().listConnectedApps());
      case "GET /api/judge/agreement":
        return Response.json(await workspace().getJudgeAgreement());
      case "POST /api/tokens":
        return await withJson(
          request,
          CreateTokenSchema,
          async ({ label, scope, default_project_id }) => {
            await checkLimit(app.limits, session.workspaceId, "token.create");
            return workspace().createToken(label, scope, default_project_id);
          },
          201,
        );
      case "GET /api/history": {
        const input = HistoryQuerySchema.safeParse(
          Object.fromEntries(url.searchParams),
        );
        if (!input.success) {
          return apiError(400, "invalid_input", input.error.issues[0].message);
        }
        return Response.json(await workspace().getHistory(input.data));
      }
    }

    const item =
      /^\/api\/items\/([^/]+)(?:\/(status|handoff|reopen|unblock|events))?$/.exec(
        pathname,
      );
    if (item) {
      const item_id = decodeURIComponent(item[1]);
      switch (`${method} ${item[2] ?? ""}`) {
        case "GET ":
          return Response.json(await workspace().getItem({ item_id }));
        case "PATCH ":
          return await withJson(request, updateItemBodySchema, (input) =>
            workspace().updateItem(actor, { ...input, item_id }),
          );
        case "DELETE ":
          return Response.json(
            await workspace().deleteItem(actor, { item_id }),
          );
        case "POST status":
          return await withJson(request, SetStatusBodySchema, (input) =>
            workspace().reportProgress(actor, { ...input, item_id }),
          );
        case "POST handoff":
          return await withJson(request, HandoffBodySchema, (input) =>
            "clear" in input
              ? workspace().clearHandoff(actor, { item_id })
              : "text" in input
                ? workspace().answerHandoff(actor, { ...input, item_id })
                : workspace().flagHandoff(actor, { ...input, item_id }),
          );
        case "POST reopen":
          return await withJson(request, ReopenBodySchema, (input) =>
            workspace().reopenItem(actor, { ...input, item_id }),
          );
        case "POST unblock":
          return Response.json(
            await workspace().unblockItem(actor, { item_id }),
          );
        case "GET events":
          return Response.json(await workspace().getItemEvents({ item_id }));
      }
    }

    if (method === "POST" && pathname === "/api/projects/areas")
      return await withJson(request, AreaChangesSchema, (input) =>
        workspace().setAreas(actor, input),
      );
    const project = /^\/api\/projects\/([^/]+)$/.exec(pathname);
    if (project && method === "PATCH") {
      const id = decodeURIComponent(project[1]);
      return await withJson(request, UpdateProjectSchema, (input) =>
        workspace().updateProject(id, input),
      );
    }
    if (project && method === "DELETE") {
      await workspace().deleteProject(decodeURIComponent(project[1]));
      return Response.json({ ok: true });
    }
    const token = /^\/api\/tokens\/([^/]+)$/.exec(pathname);
    if (token && method === "DELETE") {
      const revoked = await workspace().revokeToken(
        decodeURIComponent(token[1]),
      );
      return revoked
        ? Response.json({ ok: true })
        : apiError(404, "not_found", "Token not found");
    }
    const grant = /^\/api\/connected-apps\/([^/]+)$/.exec(pathname);
    if (grant && method === "DELETE") {
      const revoked = await workspace().revokeConnectedApp(
        decodeURIComponent(grant[1]),
      );
      return revoked
        ? Response.json({ ok: true })
        : apiError(404, "not_found", "Connected app not found");
    }

    return apiError(404, "not_found", "Not found");
  } catch (error) {
    if (error instanceof LimitError) throw error;
    const { status, code, message } = workspaceOperationError(error);
    return apiError(status, code, message);
  }
}
