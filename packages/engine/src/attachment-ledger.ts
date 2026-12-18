import { attachmentRefusal } from "./attachment-limits.js";
import type { AttachmentAllowance } from "./attachment-limits.js";
import { safeAttachmentName } from "./attachment-storage.js";
import { acceptableRasterSize } from "./attachment-raster.js";
import type { RasterSize } from "./attachment-raster.js";
import { isTokenSecret } from "./token-secrets.js";
import type { AttachmentMime } from "./attachment-storage.js";

const UPLOAD_INTENT_MS = 5 * 60 * 1000;
const UPLOAD_LEASE_MS = 60 * 1000;

const ATTACHMENT_DRAIN_MS = 60_000;

export type AttachmentSubject = { kind: "human" | "agent"; id: string };
export type AttachmentIntent = {
  id: string;
  itemId: string;
  name: string;
  mime: AttachmentMime;
  bytes: number;
  subject: AttachmentSubject;
  /** Digest only. The Worker issues the secret outside the Durable Object. */
  digest: string;
};

export type AttachmentMetadata = {
  id: string;
  item_id: string;
  name: string;
  mime: AttachmentMime;
  bytes: number;
  created_at: number;
  created_by: string;
  width: number | null;
  height: number | null;
};

export function createAttachmentSchema(sql: SqlStorage) {
  sql.exec(`
    CREATE TABLE attachments (
      id TEXT PRIMARY KEY NOT NULL,
      -- Keep the cleanup record when the item (or an ancestor) is deleted.
      item_id TEXT REFERENCES items(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      bytes INTEGER NOT NULL CHECK (bytes > 0),
      created_by TEXT NOT NULL,
      created_kind TEXT NOT NULL CHECK (created_kind IN ('human', 'agent')),
      created_at INTEGER NOT NULL,
      width INTEGER,
      height INTEGER,
      state TEXT NOT NULL CHECK (state IN ('reserved', 'uploading', 'ready', 'removed')),
      digest TEXT,
      until INTEGER,
      retry_at INTEGER,
      retry_count INTEGER NOT NULL DEFAULT 0,
      CHECK ((width IS NULL AND height IS NULL) OR (width > 0 AND height > 0)),
      CHECK (state <> 'reserved' OR (digest IS NOT NULL AND until IS NOT NULL)),
      CHECK (state <> 'uploading' OR (digest IS NULL AND until IS NOT NULL)),
      CHECK (state <> 'ready' OR (digest IS NULL AND until IS NULL))
    );
    CREATE INDEX idx_attachments_item ON attachments(item_id);
    CREATE TRIGGER attachment_after_item_deleted
      AFTER UPDATE OF item_id ON attachments
      WHEN OLD.item_id IS NOT NULL AND NEW.item_id IS NULL
      BEGIN
        UPDATE attachments
        SET state = 'removed', digest = NULL,
            until = CASE WHEN OLD.state = 'uploading' THEN OLD.until ELSE NULL END
        WHERE id = NEW.id;
      END;
  `);
}

/**
 * Workspace-local ledger; entry points must authenticate and authorize the item
 * operation before invoking it. Database transactions do not perform I/O.
 */
export class AttachmentLedger {
  constructor(private readonly storage: DurableObjectStorage) {}

  private get sql() {
    return this.storage.sql;
  }

  reserve(
    intent: AttachmentIntent,
    allowance: AttachmentAllowance,
    now = Date.now(),
  ) {
    if (
      !isTokenSecret(intent.digest) ||
      !intent.name.trim() ||
      intent.name.length > 180 ||
      safeAttachmentName(intent.name) !== intent.name
    ) {
      return {
        ok: false,
        reason: "Invalid attachment name or upload intent.",
      } as const;
    }
    return this.storage.transactionSync(() => {
      if (
        !this.sql
          .exec("SELECT 1 FROM items WHERE id = ?", intent.itemId)
          .toArray().length
      ) {
        return { ok: false, reason: "Item not found." } as const;
      }
      const reason = attachmentRefusal(
        this.limitContext(intent, now),
        allowance,
      );
      if (reason) return { ok: false, reason } as const;
      const expiresAt = now + UPLOAD_INTENT_MS;
      this.sql.exec(
        `INSERT INTO attachments
          (id, item_id, name, mime, bytes, created_by, created_kind, created_at, state, digest, until)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`,
        intent.id,
        intent.itemId,
        intent.name,
        intent.mime,
        intent.bytes,
        intent.subject.id,
        intent.subject.kind,
        now,
        intent.digest,
        expiresAt,
      );
      return { ok: true, expiresAt } as const;
    });
  }

  limitContext(
    intent: Pick<AttachmentIntent, "itemId" | "bytes" | "mime">,
    now = Date.now(),
  ) {
    const totals = this.sql
      .exec<{ count: number; bytes: number }>(
        `SELECT
          COALESCE(SUM(CASE WHEN item_id = ?1 AND state <> 'removed' THEN 1 ELSE 0 END), 0) AS count,
          COALESCE(SUM(bytes), 0) AS bytes
         FROM attachments
         WHERE state <> 'reserved' OR until > ?2`,
        intent.itemId,
        now,
      )
      .one();
    return {
      bytes: intent.bytes,
      mime: intent.mime,
      itemAttachmentCount: totals.count,
      workspaceBytes: totals.bytes,
    };
  }

  /** Atomically consumes an intent; failure does not reveal who owns it. */
  begin(
    requested: Pick<
      AttachmentIntent,
      "id" | "itemId" | "digest" | "subject" | "bytes" | "mime" | "name"
    >,
    now = Date.now(),
  ) {
    return this.sql
      .exec<{ id: string; until: number }>(
        `UPDATE attachments SET state = 'uploading', digest = NULL, until = ?
       WHERE id = ? AND item_id = ? AND digest = ? AND created_by = ?
         AND created_kind = ? AND bytes = ? AND mime = ? AND name = ? AND state = 'reserved'
         AND until > ?
       RETURNING id, until`,
        now + UPLOAD_LEASE_MS,
        requested.id,
        requested.itemId,
        requested.digest,
        requested.subject.id,
        requested.subject.kind,
        requested.bytes,
        requested.mime,
        requested.name,
        now,
      )
      .toArray()[0];
  }

  /** Finalize only after a successful private store write, rechecking actor and item. */
  finish(
    id: string,
    itemId: string,
    subject: AttachmentSubject,
    now = Date.now(),
    dimensions?: RasterSize,
  ) {
    if (dimensions && !acceptableRasterSize(dimensions)) return undefined;
    return this.sql
      .exec<AttachmentMetadata>(
        `UPDATE attachments SET state = 'ready', until = NULL, width = ?, height = ?
       WHERE id = ? AND item_id = ? AND created_by = ? AND created_kind = ?
         AND state = 'uploading' AND until > ?
       RETURNING id, item_id, name, mime, bytes, created_at, created_by, width, height`,
        dimensions?.width ?? null,
        dimensions?.height ?? null,
        id,
        itemId,
        subject.id,
        subject.kind,
        now,
      )
      .toArray()[0];
  }

  counts(itemIds: string[]): Map<string, number> {
    return new Map(
      this.sql
        .exec<{ id: string; count: number }>(
          `SELECT item_id AS id, COUNT(*) AS count FROM attachments
         WHERE state = 'ready' AND item_id IN (SELECT value FROM json_each(?))
         GROUP BY item_id`,
          JSON.stringify(itemIds),
        )
        .toArray()
        .map(({ id, count }) => [id, count]),
    );
  }

  list(itemId: string): AttachmentMetadata[] {
    return this.sql
      .exec<AttachmentMetadata>(
        `SELECT id, item_id, name, mime, bytes, created_at, created_by, width, height
       FROM attachments WHERE item_id = ? AND state = 'ready'
       ORDER BY created_at, id LIMIT 50`,
        itemId,
      )
      .toArray();
  }

  hasEntries(): boolean {
    return (
      this.sql.exec("SELECT 1 FROM attachments LIMIT 1").toArray().length > 0
    );
  }

  abandon(id: string, subject: AttachmentSubject) {
    this.sql.exec(
      `UPDATE attachments SET state = 'removed', digest = NULL, until = NULL
       WHERE id = ? AND created_by = ? AND created_kind = ? AND state = 'uploading'`,
      id,
      subject.id,
      subject.kind,
    );
  }

  get(id: string) {
    return this.sql
      .exec<AttachmentMetadata>(
        `SELECT id, item_id, name, mime, bytes, created_at, created_by, width, height
       FROM attachments WHERE id = ? AND state = 'ready' AND item_id IS NOT NULL`,
        id,
      )
      .toArray()[0];
  }

  remove(id: string, itemId: string) {
    return (
      this.sql
        .exec<{ id: string }>(
          `UPDATE attachments SET state = 'removed'
       WHERE id = ? AND item_id = ? AND state = 'ready' RETURNING id`,
          id,
          itemId,
        )
        .toArray().length > 0
    );
  }

  /** Prune bounded batches. Give expired in-flight writes time to abort before deleting objects. */
  dueForCleanup(now = Date.now()) {
    return this.storage.transactionSync(() => {
      this.sql.exec(
        `DELETE FROM attachments WHERE id IN (
          SELECT id FROM attachments WHERE state = 'reserved' AND until <= ? LIMIT 50
        )`,
        now,
      );
      const rows = this.sql
        .exec<{ id: string }>(
          `SELECT id FROM attachments
         WHERE ((state = 'removed' AND (until IS NULL OR until <= ?1))
            OR (state = 'uploading' AND until <= ?1))
            AND (retry_at IS NULL OR retry_at <= ?2)
         ORDER BY created_at, id LIMIT 50`,
          now - ATTACHMENT_DRAIN_MS,
          now,
        )
        .toArray();
      for (const { id } of rows) {
        this.sql.exec(
          "UPDATE attachments SET state = 'removed', digest = NULL, until = NULL WHERE id = ?",
          id,
        );
      }
      return rows.map(({ id }) => id);
    });
  }

  nextCleanupAt(now = Date.now()) {
    return this.sql
      .exec<{ when_ms: number | null }>(
        `SELECT MIN(CASE
          WHEN state = 'reserved' THEN until
          WHEN until IS NULL THEN COALESCE(retry_at, ?1)
          ELSE until + ?2 END) AS when_ms
        FROM attachments WHERE state <> 'ready'`,
        now,
        ATTACHMENT_DRAIN_MS,
      )
      .one().when_ms;
  }

  retryRemoval(id: string, now = Date.now()) {
    this.sql.exec(
      `UPDATE attachments
       SET retry_at = ? + MIN(3600000, 60000 * (1 << retry_count)),
           retry_count = MIN(retry_count + 1, 6)
       WHERE id = ? AND state = 'removed'`,
      now,
      id,
    );
  }

  confirmRemoved(id: string) {
    this.sql.exec(
      "DELETE FROM attachments WHERE id = ? AND state = 'removed'",
      id,
    );
  }
}
