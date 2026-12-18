import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import {
  attachmentKey,
  attachmentResponse,
  checkedAttachmentBody,
  r2Attachments,
} from "./attachment-storage";
import {
  attachmentRefusal,
  openAttachmentAllowance,
} from "./attachment-limits";

function stream(...values: number[][]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const bytes of values) controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
}

it("validates attachment paths and defaults file, item and workspace limits", () => {
  const id = "ff5ccb8c-650a-49a7-af79-d64610e19c47";
  expect(attachmentKey("workspace-1", id)).toBe(`workspace-1/${id}`);
  expect(() => attachmentKey("../other", id)).toThrow("Invalid attachment");
  expect(() => attachmentKey("default", "../other")).toThrow(
    "Invalid attachment",
  );
  const allowance = openAttachmentAllowance({
    ATTACHMENT_MAX_BYTES: "400",
    ATTACHMENT_MAX_PER_ITEM: "2",
    ATTACHMENT_ALLOWED_MIME: "image/png,text/plain",
  });
  const metadata = {
    bytes: 100,
    mime: "image/png",
    itemAttachmentCount: 0,
    workspaceBytes: 0,
  } as const;
  expect(attachmentRefusal(metadata, allowance)).toBeUndefined();
  expect(attachmentRefusal({ ...metadata, bytes: 401 }, allowance)).toBe(
    "File too large (max 0.0003815 MB).",
  );
  expect(
    attachmentRefusal({ ...metadata, mime: "image/jpeg" }, allowance),
  ).toMatch("not allowed");
  expect(
    attachmentRefusal({ ...metadata, itemAttachmentCount: 2 }, allowance),
  ).toMatch("maximum of 2");
  expect(() =>
    openAttachmentAllowance({ ATTACHMENT_ALLOWED_MIME: "image/svg+xml" }),
  ).toThrow("misconfigured");
});

it("bounds streams by their declared size and verifies inline raster prefixes incrementally", async () => {
  const png = stream([137, 80], [78, 71, 13, 10, 26], [10, 42, 42, 42, 42, 42]);
  const result = await new Response(
    checkedAttachmentBody(png, 13, "image/png"),
  ).arrayBuffer();
  expect([...new Uint8Array(result)].slice(0, 8)).toEqual([
    137, 80, 78, 71, 13, 10, 26, 10,
  ]);
  for (const declared of [1, 3]) {
    const body = checkedAttachmentBody(
      stream([48, 49]),
      declared,
      "text/plain",
    );
    await expect(new Response(body).arrayBuffer()).rejects.toThrow();
  }
  await expect(
    new Response(
      checkedAttachmentBody(stream([60, 33, 72]), 3, "image/gif"),
    ).arrayBuffer(),
  ).rejects.toThrow("File does not match image type");
});

it("declines executable inline content, prevents header injection and marks downloads private", () => {
  const active = attachmentResponse(
    stream([60]),
    "evil\r\n.svg",
    "image/svg+xml",
    1,
  );
  expect(active.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(active.headers.get("Content-Disposition")).toMatch(
    /^attachment; filename\*=UTF-8''evil__\.svg$/,
  );
  expect(active.headers.get("Cache-Control")).toBe("private, no-store");
  expect(active.headers.get("X-Content-Type-Options")).toBe("nosniff");
  const raster = attachmentResponse(
    stream([137]),
    "sample.png",
    "image/png",
    1,
  );
  expect(raster.headers.get("Content-Disposition")).toMatch(/^inline;/);
});

it("uses private keys and never overwrites an attachment through the storage adapter", async () => {
  const objects = new Map<string, Uint8Array>();
  const bucket = {
    async put(
      key: string,
      body: ReadableStream<Uint8Array>,
      options: R2PutOptions,
    ) {
      expect(options.onlyIf).toEqual({ etagDoesNotMatch: "*" });
      if (objects.has(key)) {
        await body.cancel();
        return null;
      }
      objects.set(key, new Uint8Array(await new Response(body).arrayBuffer()));
      return { key };
    },
    async get(key: string) {
      const value = objects.get(key);
      return value ? { body: stream([...value]) } : null;
    },
    async delete(key: string) {
      objects.delete(key);
    },
  } as unknown as R2Bucket;
  const store = r2Attachments(bucket);
  const key = "workspace-1/attachment";
  expect(await store.get(key)).toBeNull();
  await store.put(key, checkedAttachmentBody(stream([1]), 1, "text/plain"));
  const body = await store.get(key);
  expect([...new Uint8Array(await new Response(body).arrayBuffer())]).toEqual([
    1,
  ]);
  await expect(store.put(key, stream([2]))).rejects.toThrow("already exists");
  await store.delete(key);
  expect(await store.get(key)).toBeNull();
});

it("checks actual local R2 retention and conditional writes", async () => {
  const local = env as typeof env & { TEST_ATTACHMENTS: R2Bucket };
  const id = crypto.randomUUID();
  const key = attachmentKey("synthetic-workspace", id);
  const store = r2Attachments(local.TEST_ATTACHMENTS);
  try {
    await store.put(
      key,
      checkedAttachmentBody(stream([1], [2]), 2, "text/plain"),
    );
    await expect(
      store.put(key, checkedAttachmentBody(stream([3]), 1, "text/plain")),
    ).rejects.toThrow("already exists");
    const body = await store.get(key);
    expect([...new Uint8Array(await new Response(body).arrayBuffer())]).toEqual(
      [1, 2],
    );
    expect(await store.get(attachmentKey("other-workspace", id))).toBeNull();
  } finally {
    await store.delete(key);
  }
  expect(await store.get(key)).toBeNull();
});
