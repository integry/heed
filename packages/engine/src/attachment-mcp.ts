import { z } from "zod";
import type { AppContext } from "./app.js";
import { mcpJsonBytes } from "./mcp-usage.js";
import {
  attachmentInfo,
  attachmentLimitCheck,
  AttachmentInputSchema,
  attachmentsEnabled,
  makeAttachmentIntent,
  recordAttachmentUsage,
  writeAttachment,
} from "./attachment-http.js";
import type { AttachmentWriteResult } from "./attachment-http.js";
import type { AttachmentIntent } from "./attachment-ledger.js";
import type {
  AttachmentAllowance,
  AttachmentLimitContext,
} from "./attachment-limits.js";
import type { Actor } from "@heedwork/core";
import type { Workspace } from "./workspace.js";

const MAX_INLINE = 512 * 1024;
const MAX_REQUEST = 1024 * 1024;

export const AttachFileSchema = AttachmentInputSchema.extend({
  content_base64: z
    .string()
    .optional()
    .describe("Optional base64, at most 512 KiB decoded."),
});

export interface AttachmentMcpOptions {
  allowance: AttachmentAllowance;
  origin: string;
  check(context: AttachmentLimitContext): Promise<string | null>;
  inline?: {
    bytes: number;
    /** Original tool argument size, before detaching the inline file. */
    inputBytes: number;
    write(
      intent: Pick<AttachmentIntent, "id" | "bytes" | "mime">,
      until: number,
    ): Promise<AttachmentWriteResult>;
    meter(bytes: number): Promise<void> | void;
  };
}

export interface AttachmentMcpContext extends AttachmentMcpOptions {
  authorized(): Promise<boolean>;
}

async function boundedBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  try {
    let count = 0;
    let input = "";
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
    while (true) {
      const { done, value } = await reader.read();
      if (done) return input + decoder.decode();
      count += value.byteLength;
      if (count > MAX_REQUEST) throw new RangeError();
      input += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
}

function inlineBytes(value: unknown): Uint8Array<ArrayBuffer> {
  if (
    typeof value !== "string" ||
    value.length > Math.ceil(MAX_INLINE / 3) * 4 ||
    !value.length ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value) ||
    value.length % 4
  ) {
    throw new Error("Invalid base64 attachment (max 512 KiB).");
  }
  const bytes = Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
  if (bytes.length > MAX_INLINE)
    throw new Error("Invalid base64 attachment (max 512 KiB).");
  return bytes;
}

function toolName(input: unknown) {
  if (
    input === null ||
    typeof input !== "object" ||
    Reflect.get(input, "method") !== "tools/call"
  )
    return false;
  const params: unknown = Reflect.get(input, "params");
  return (
    params !== null &&
    typeof params === "object" &&
    Reflect.get(params, "name") === "attach_file"
  );
}

function rpcError(id: unknown, message: string, status = 400) {
  return Response.json(
    {
      jsonrpc: "2.0",
      id: typeof id === "string" || typeof id === "number" ? id : null,
      error: { code: -32602, message },
    },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** Detach any inline bytes before the authenticated MCP request crosses the DO boundary. */
export async function prepareAttachmentMcp(
  request: Request,
  app: AppContext,
  workspaceId: string,
): Promise<
  { request: Request; attachments?: AttachmentMcpOptions } | Response
> {
  if (!attachmentsEnabled(app) || request.method !== "POST") return { request };
  let body: string;
  try {
    body = await boundedBody(request);
  } catch (error) {
    return rpcError(
      null,
      "MCP request exceeds the supported size or is not valid UTF-8.",
      error instanceof RangeError ? 413 : 400,
    );
  }
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  const outbound = (value: string) =>
    new Request(request.url, {
      method: request.method,
      headers,
      body: value,
      signal: request.signal,
    });

  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return { request: outbound(body) };
  }
  if (Array.isArray(message) && message.some(toolName))
    return rpcError(null, "Call attach_file separately.");

  const origin = new URL(request.url).origin;
  if (!toolName(message)) {
    return {
      request: outbound(body),
      attachments: {
        origin,
        check: attachmentLimitCheck(app, workspaceId),
        allowance: await app.attachmentAllowance!(workspaceId),
      },
    };
  }
  const rpc = message as { id?: unknown; params: { arguments?: unknown } };
  const args = rpc.params.arguments;
  let inline:
    { bytes: Uint8Array<ArrayBuffer>; inputBytes: number } | undefined;
  if (
    args !== null &&
    typeof args === "object" &&
    Object.hasOwn(args, "content_base64")
  ) {
    try {
      // Measure the logical input before the payload is stripped. Only this
      // number crosses to the usage meter; the file still stays in the Worker.
      const bytes = inlineBytes(Reflect.get(args, "content_base64"));
      inline = { bytes, inputBytes: mcpJsonBytes(JSON.stringify(args)) };
      Reflect.deleteProperty(args, "content_base64");
    } catch {
      return rpcError(rpc.id, "Invalid base64 attachment (max 512 KiB).");
    }
  }
  const options: AttachmentMcpOptions = {
    origin,
    check: attachmentLimitCheck(app, workspaceId),
    allowance: await app.attachmentAllowance!(workspaceId),
  };
  if (inline) {
    let pending: Uint8Array<ArrayBuffer> | undefined = inline.bytes;
    options.inline = {
      bytes: inline.bytes.byteLength,
      inputBytes: inline.inputBytes,
      async write(intent, until) {
        const payload = pending;
        pending = undefined;
        if (!payload || payload.byteLength !== intent.bytes)
          throw new Error("Attachment length does not match");
        const stream = new Blob([payload]).stream();
        return writeAttachment(
          app.attachments!,
          workspaceId,
          intent,
          stream,
          until,
        );
      },
      meter: (size) => recordAttachmentUsage(app, workspaceId, size),
    };
  }
  return { request: outbound(JSON.stringify(message)), attachments: options };
}

type AttachmentWorkspace = Pick<
  Workspace,
  | "reserveAttachment"
  | "beginAttachment"
  | "finishAttachment"
  | "abandonAttachment"
>;

export async function attachFile(
  workspace: AttachmentWorkspace,
  actor: Extract<Actor, { kind: "agent" }>,
  input: z.infer<typeof AttachFileSchema>,
  context: AttachmentMcpContext,
) {
  if (!actor.token_id || input.content_base64 !== undefined)
    throw new Error("Attachments are not available for this request.");
  if (context.inline && context.inline.bytes !== input.bytes)
    throw new Error("Attachment length does not match.");
  const { intent, token } = await makeAttachmentIntent(input, {
    kind: "agent",
    id: actor.token_id,
  });
  const result = await workspace.reserveAttachment(
    intent,
    context.allowance,
    context.check,
  );
  if (!result.ok) throw new Error(result.reason);
  if (context.inline) {
    const started = await workspace.beginAttachment(intent);
    if (!started) throw new Error("Upload expired.");
    let finished = false;
    try {
      const write = await context.inline.write(intent, started.until);
      if (!write.ok) throw new Error(write.reason);
      if (!(await context.authorized()))
        throw new Error("Upload authorization changed.");
      const row = await workspace.finishAttachment(
        intent.id,
        intent.itemId,
        intent.subject,
        write.dimensions,
      );
      if (!row) throw new Error("Upload expired or item no longer exists.");
      finished = true;
      try {
        await context.inline.meter(row.bytes);
      } catch {
        // Usage recording cannot undo a committed file.
      }
      return { attachment: attachmentInfo(row) };
    } finally {
      if (!finished)
        await workspace.abandonAttachment(intent.id, intent.subject);
    }
  }
  return {
    id: intent.id,
    upload_url: new URL(`/api/attachments/${intent.id}/upload`, context.origin)
      .href,
    method: "PUT",
    expires_at: result.expiresAt,
    headers: {
      "Content-Type": input.mime,
      "X-Heed-Filename": encodeURIComponent(input.name),
      "X-Heed-Bytes": String(input.bytes),
      "X-Heed-Item": input.item_id,
      "X-Heed-Upload-Token": token,
    },
    authorization:
      "Use the same Heed bearer token. Do not copy upload headers into reports.",
  };
}
