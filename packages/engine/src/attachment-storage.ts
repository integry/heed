import {
  acceptableRasterSize,
  rasterSize,
  RASTER_PREFIX_LIMIT,
} from "./attachment-raster.js";
import type { RasterSize } from "./attachment-raster.js";
/** A host's private attachment storage. Only the Worker handles file bytes. */
export interface AttachmentStore {
  /** Create a new object; never silently replace an existing attachment. */
  put(key: string, body: ReadableStream<Uint8Array>): Promise<void>;
  get(key: string): Promise<ReadableStream<Uint8Array> | null>;
  delete(key: string): Promise<void>;
}

export function r2Attachments(bucket: R2Bucket): AttachmentStore {
  return {
    async put(key, body) {
      const created = await bucket.put(key, body, {
        onlyIf: { etagDoesNotMatch: "*" },
      });
      if (!created) throw new Error("Attachment object already exists");
    },
    async get(key) {
      return (await bucket.get(key))?.body ?? null;
    },
    async delete(key) {
      await bucket.delete(key);
    },
  };
}

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** Workspace names are server-resolved, not chosen from an upload URL. */
export function attachmentKey(workspaceId: string, attachmentId: string) {
  if (
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(workspaceId) ||
    !UUID.test(attachmentId)
  ) {
    throw new Error("Invalid attachment identifier");
  }
  return `${workspaceId}/${attachmentId}`;
}

export const ATTACHMENT_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/zip",
] as const;
export type AttachmentMime = (typeof ATTACHMENT_MIMES)[number];

export const ATTACHMENT_BYTES_HARD_LIMIT = 25 * 1024 * 1024;
export const ATTACHMENT_ITEM_COUNT_HARD_LIMIT = 50;
export const ATTACHMENT_WORKSPACE_BYTES_HARD_LIMIT = 100 * 1024 ** 3;

const RASTER_PREFIXES: ReadonlyMap<string, (bytes: Uint8Array) => boolean> =
  new Map([
    ["image/png", (b) => startsWith(b, [137, 80, 78, 71, 13, 10, 26, 10])],
    ["image/jpeg", (b) => startsWith(b, [255, 216, 255])],
    [
      "image/gif",
      (b) =>
        startsWith(b, [71, 73, 70, 56, 55, 97]) ||
        startsWith(b, [71, 73, 70, 56, 57, 97]),
    ],
    [
      "image/webp",
      (b) =>
        startsWith(b, [82, 73, 70, 70]) &&
        startsWith(b.subarray(8), [87, 69, 66, 80]),
    ],
  ]);

function startsWith(bytes: Uint8Array, prefix: number[]) {
  return (
    bytes.length >= prefix.length && prefix.every((n, i) => bytes[i] === n)
  );
}

function matchesRaster(prefix: Uint8Array, mime: AttachmentMime) {
  const match = RASTER_PREFIXES.get(mime);
  return !match || match(prefix);
}

/** R2 receives an exact-length stream, not a byte buffer or an untrusted header. */
export function checkedAttachmentBody(
  body: ReadableStream<Uint8Array>,
  bytes: number,
  mime: AttachmentMime,
  signal?: AbortSignal,
  dimensions?: (size: RasterSize | undefined) => void,
  onRefusal?: (reason: string) => void,
) {
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > ATTACHMENT_BYTES_HARD_LIMIT ||
    !ATTACHMENT_MIMES.includes(mime)
  ) {
    throw new Error("Invalid attachment size or type");
  }
  const length = new FixedLengthStream(bytes);

  // Buffer at most the signature prefix, retaining streaming backpressure.
  const prefix = new Uint8Array(
    Math.min(bytes, dimensions ? RASTER_PREFIX_LIMIT : 12),
  );
  let buffered = 0;
  let checked = !RASTER_PREFIXES.has(mime);
  let received = 0;
  const refuse = (
    controller: TransformStreamDefaultController<Uint8Array>,
    reason: string,
  ) => {
    // Report why before aborting: storage adapters can replace the stream error.
    onRefusal?.(reason);
    controller.error(new Error(reason));
  };
  const sniff = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.length;
      if (received > bytes)
        return refuse(controller, "Attachment length does not match");
      if (checked) {
        controller.enqueue(chunk);
        return;
      }
      const copy = Math.min(chunk.length, prefix.length - buffered);
      prefix.set(chunk.subarray(0, copy), buffered);
      buffered += copy;
      if (buffered < prefix.length) return;
      // Reject the stream explicitly instead of throwing in its Worker
      // callback: an ordinary refusal must not be logged as an uncaught error.
      if (!matchesRaster(prefix, mime))
        return refuse(controller, "File does not match image type");
      if (dimensions) {
        const size = rasterSize(prefix, mime);
        if (size && !acceptableRasterSize(size))
          return refuse(controller, "Image dimensions are too large");
        dimensions(size);
      }
      checked = true;
      controller.enqueue(prefix);
      if (chunk.length > copy) controller.enqueue(chunk.subarray(copy));
    },
    flush(controller) {
      if (received !== bytes)
        return refuse(controller, "Attachment length does not match");
      if (!checked && !matchesRaster(prefix.subarray(0, buffered), mime))
        refuse(controller, "File does not match image type");
    },
  });
  return body.pipeThrough(sniff, { signal }).pipeThrough(length, { signal });
}

export function safeAttachmentName(name: string) {
  return Array.from(name.slice(0, 180), (char) => {
    const code = char.codePointAt(0)!;
    if (code <= 31 || code === 127 || char === "/" || char === "\\") return "_";
    if (code >= 0xd800 && code <= 0xdfff) return "\uFFFD";
    return char;
  }).join("");
}

/** Use only with verified, committed metadata and after authenticating the read. */
export function attachmentResponse(
  body: ReadableStream<Uint8Array>,
  name: string,
  mime: string,
  bytes: number,
  renderInline = true,
) {
  const safeName = safeAttachmentName(name);
  const encoded = encodeURIComponent(safeName || "attachment").replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const inline = renderInline && RASTER_PREFIXES.has(mime);
  const type = (ATTACHMENT_MIMES as readonly string[]).includes(mime)
    ? mime
    : "application/octet-stream";
  return new Response(body, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encoded}`,
      "Content-Length": String(bytes),
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Type": type,
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
