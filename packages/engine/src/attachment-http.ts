import { z } from "zod";
import type { AppContext } from "./app.js";
import { requireAgentToken } from "./agent-auth.js";
import { apiError } from "./api-response.js";
import type {
  AttachmentIntent,
  AttachmentSubject,
} from "./attachment-ledger.js";
import {
  ATTACHMENT_BYTES_HARD_LIMIT,
  ATTACHMENT_MIMES,
  attachmentKey,
  attachmentResponse,
  checkedAttachmentBody,
  safeAttachmentName,
} from "./attachment-storage.js";
import type { AttachmentLimitContext } from "./attachment-limits.js";
import type { RasterSize } from "./attachment-raster.js";
import type { AttachmentStore } from "./attachment-storage.js";
import type { HumanActor } from "./session.js";
import { recordUsage } from "./seams.js";
import { hashSecret, isTokenSecret, newTokenSecret } from "./token-secrets.js";

const attachmentId = z.uuid();
export const AttachmentInputSchema = z.strictObject({
  item_id: z.string().min(1).max(128),
  name: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .refine((name) => safeAttachmentName(name) === name, {
      message: "Invalid attachment name",
    }),
  mime: z.enum(ATTACHMENT_MIMES),
  bytes: z.number().int().positive().max(ATTACHMENT_BYTES_HARD_LIMIT),
});
export type AttachmentInput = z.infer<typeof AttachmentInputSchema>;

const notFound = () =>
  apiError(404, "not_found", "Attachment or item not found.");
const unavailable = () =>
  apiError(503, "attachments_unavailable", "Attachments are not configured.");
const forbidden = () =>
  apiError(403, "forbidden", "Workspace edit access required.");

export function attachmentsEnabled(app: AppContext) {
  return !!(app.attachments && app.attachmentAllowance);
}

export function attachmentLimitCheck(app: AppContext, workspaceId: string) {
  return async (context: AttachmentLimitContext) => {
    const decision = await app.limits.check(
      workspaceId,
      "attachment.create",
      context,
    );
    return decision.ok ? null : decision.reason;
  };
}

export function attachmentInfo(item: {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  created_at: number;
  width: number | null;
  height: number | null;
}) {
  const { id, name, mime, bytes, created_at, width, height } = item;
  return {
    id,
    name,
    mime,
    bytes,
    created_at,
    width,
    height,
    url: `/api/attachments/${id}`,
  };
}

export async function makeAttachmentIntent(
  input: AttachmentInput,
  subject: AttachmentSubject,
) {
  const token = newTokenSecret();
  return {
    token,
    intent: {
      id: crypto.randomUUID(),
      itemId: input.item_id,
      name: input.name,
      mime: input.mime,
      bytes: input.bytes,
      subject,
      digest: await hashSecret(token),
    },
  };
}

export type AttachmentWriteResult =
  { ok: true; dimensions?: RasterSize } | { ok: false; reason: string };

class AttachmentBodyError extends Error {}

export async function writeAttachment(
  store: AttachmentStore,
  workspaceId: string,
  intent: Pick<AttachmentIntent, "id" | "bytes" | "mime">,
  body: ReadableStream<Uint8Array>,
  until: number,
): Promise<AttachmentWriteResult> {
  let dimensions: RasterSize | undefined;
  let refusal: string | undefined;
  try {
    await store.put(
      attachmentKey(workspaceId, intent.id),
      checkedAttachmentBody(
        body,
        intent.bytes,
        intent.mime,
        AbortSignal.timeout(Math.max(0, until - Date.now())),
        (size) => {
          dimensions = size;
        },
        (reason) => {
          refusal = reason;
        },
      ),
    );
  } catch {
    // An ordinary validation refusal must not reject the RPC to the Worker
    // storage callback. Leave unexpected storage failures on the error path.
    if (!refusal)
      throw new AttachmentBodyError("The attachment could not be stored.");
  }
  return refusal ? { ok: false, reason: refusal } : { ok: true, dimensions };
}

function uploadMetadata(request: Request, itemId: string) {
  const rawName = request.headers.get("X-Heed-Filename");
  const rawBytes = request.headers.get("X-Heed-Bytes");
  const rawLength = request.headers.get("Content-Length");
  if (rawLength !== null && rawBytes !== rawLength) return null;
  let name: string;
  try {
    name = rawName ? decodeURIComponent(rawName) : "";
  } catch {
    return null;
  }
  const input = AttachmentInputSchema.safeParse({
    item_id: itemId,
    name,
    mime: request.headers.get("Content-Type"),
    bytes:
      rawBytes && /^[0-9]{1,9}$/.test(rawBytes) ? Number(rawBytes) : undefined,
  });
  return input.success ? input.data : null;
}

type AttachedActor = {
  workspaceId: string;
  subject: AttachmentSubject;
  canEdit: boolean;
  stillAuthorized(): Promise<boolean>;
};

async function writeReserved(
  request: Request,
  app: AppContext,
  actor: AttachedActor,
  intent: AttachmentIntent,
) {
  if (!request.body)
    return apiError(400, "invalid_body", "File body required.");
  const workspace = app.workspace(actor.workspaceId);
  const started = await workspace.beginAttachment(intent);
  if (!started) return notFound();
  let finished = false;
  try {
    const write = await writeAttachment(
      app.attachments!,
      actor.workspaceId,
      intent,
      request.body,
      started.until,
    );
    if (!write.ok) return apiError(400, "invalid_attachment", write.reason);
    if (!(await actor.stillAuthorized())) return forbidden();
    const row = await workspace.finishAttachment(
      intent.id,
      intent.itemId,
      intent.subject,
      write.dimensions,
    );
    if (!row) return notFound();
    finished = true;
    recordAttachmentUsage(app, actor.workspaceId, row.bytes);
    return Response.json(attachmentInfo(row), { status: 201 });
  } catch (error) {
    const message =
      error instanceof AttachmentBodyError
        ? error.message
        : "The attachment could not be stored.";
    return apiError(400, "invalid_attachment", message);
  } finally {
    if (!finished) await workspace.abandonAttachment(intent.id, intent.subject);
  }
}

export function recordAttachmentUsage(
  app: AppContext,
  workspaceId: string,
  bytes: number,
) {
  recordUsage(app.ctx, app.usage, workspaceId, {
    type: "attachment.create",
    bytes,
  });
}

export function matchAttachmentPath(pathname: string) {
  const onItem = /^\/api\/items\/([^/]+)\/attachments$/.exec(pathname);
  if (onItem) return { itemId: onItem[1] };
  const onFile = /^\/api\/attachments\/([a-f0-9-]+)(\/upload)?$/.exec(pathname);
  if (onFile && attachmentId.safeParse(onFile[1]).success)
    return { id: onFile[1], upload: Boolean(onFile[2]) };
}

export async function handleHumanAttachments(
  request: Request,
  session: HumanActor,
  app: AppContext,
  path: NonNullable<ReturnType<typeof matchAttachmentPath>>,
) {
  if (!attachmentsEnabled(app)) return unavailable();
  const canEdit = session.role === "owner" || session.role === "editor";
  const actor: AttachedActor = {
    workspaceId: session.workspaceId,
    subject: { kind: "human", id: session.user.id },
    canEdit,
    async stillAuthorized() {
      const current = await app.auth.session(request);
      return (
        current?.workspaceId === session.workspaceId &&
        current.user.id === session.user.id &&
        (current.role === "owner" || current.role === "editor")
      );
    },
  };
  if ("id" in path && path.id) {
    if (path.upload) return notFound();
    return serveAttachment(request, app, actor, path.id);
  }
  const itemId = path.itemId!;
  const workspace = app.workspace(actor.workspaceId);
  if (request.method === "GET") {
    try {
      return Response.json(
        (await workspace.listAttachments(itemId)).map(attachmentInfo),
      );
    } catch (error) {
      if (error instanceof Error && error.message === "Item not found")
        return notFound();
      throw error;
    }
  }
  if (request.method !== "POST") return notFound();
  if (!canEdit) return forbidden();
  const metadata = uploadMetadata(request, itemId);
  if (!metadata || !request.body)
    return apiError(
      400,
      "invalid_attachment",
      "Valid filename, size, type and file body required.",
    );
  const { intent } = await makeAttachmentIntent(metadata, actor.subject);
  const allowance = await app.attachmentAllowance!(actor.workspaceId);
  const reservation = await workspace.reserveAttachment(
    intent,
    allowance,
    attachmentLimitCheck(app, actor.workspaceId),
  );
  if (!reservation.ok)
    return apiError(409, "attachment_refused", reservation.reason);
  return writeReserved(request, app, actor, intent);
}

export async function handleAgentAttachments(
  request: Request,
  app: AppContext,
  id: string,
  upload: boolean,
) {
  if (!attachmentsEnabled(app)) return unavailable();
  return requireAgentToken(
    request,
    app,
    async (secret, workspace, workspaceId) => {
      const resource = new URL("/mcp", request.url).href;
      const token = await workspace.verifyToken(secret, resource);
      if (!token?.token_id) return forbidden();
      const subject: AttachmentSubject = { kind: "agent", id: token.token_id };
      const actor: AttachedActor = {
        workspaceId,
        subject,
        // Uploads are existing-item reports. Deletion is a separate steer action.
        canEdit: token.scope === "steer",
        async stillAuthorized() {
          return (
            (await workspace.verifyToken(secret, resource))?.token_id ===
            token.token_id
          );
        },
      };
      if (!upload) return serveAttachment(request, app, actor, id);
      if (request.method !== "PUT") return notFound();
      const itemId = request.headers.get("X-Heed-Item") ?? "";
      const raw = uploadMetadata(request, itemId);
      const ticket = request.headers.get("X-Heed-Upload-Token");
      if (!raw || !ticket || !isTokenSecret(ticket)) return notFound();
      return writeReserved(request, app, actor, {
        id,
        itemId,
        subject,
        digest: await hashSecret(ticket),
        bytes: raw.bytes,
        mime: raw.mime,
        name: raw.name,
      });
    },
  );
}

async function serveAttachment(
  request: Request,
  app: AppContext,
  actor: AttachedActor,
  id: string,
) {
  const workspace = app.workspace(actor.workspaceId);
  if (request.method !== "GET" && request.method !== "DELETE")
    return notFound();
  if (request.method === "DELETE" && !actor.canEdit) return forbidden();
  const row = await workspace.getAttachment(id);
  if (!row) return notFound();
  if (request.method === "DELETE") {
    return (await workspace.removeAttachment(id, row.item_id))
      ? new Response(null, { status: 204 })
      : notFound();
  }
  const body = await app.attachments!.get(attachmentKey(actor.workspaceId, id));
  return body
    ? attachmentResponse(
        body,
        row.name,
        row.mime,
        row.bytes,
        row.width !== null && row.height !== null,
      )
    : notFound();
}
