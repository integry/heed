import {
  ATTACHMENT_BYTES_HARD_LIMIT,
  ATTACHMENT_ITEM_COUNT_HARD_LIMIT,
  ATTACHMENT_MIMES,
  ATTACHMENT_WORKSPACE_BYTES_HARD_LIMIT,
} from "./attachment-storage.js";
import type { AttachmentMime } from "./attachment-storage.js";

export interface AttachmentLimitsEnv {
  ATTACHMENT_MAX_BYTES?: string;
  ATTACHMENT_ALLOWED_MIME?: string;
  ATTACHMENT_MAX_PER_ITEM?: string;
  ATTACHMENT_MAX_WORKSPACE_BYTES?: string;
}

export interface AttachmentAllowance {
  fileBytes: number;
  allowed: readonly AttachmentMime[];
  perItem: number;
  workspaceBytes: number;
}

export interface AttachmentLimitContext {
  bytes: number;
  mime: AttachmentMime;
  itemAttachmentCount: number;
  workspaceBytes: number;
}

export const ATTACHMENT_DEFAULT_ALLOWANCE: AttachmentAllowance = {
  fileBytes: 10 * 1024 ** 2,
  allowed: ATTACHMENT_MIMES,
  perItem: 10,
  workspaceBytes: 1024 ** 3,
};

export function openAttachmentAllowance(
  env: AttachmentLimitsEnv,
): AttachmentAllowance {
  const max = (raw: string | undefined, fallback: number, ceiling: number) => {
    const value = Number(raw ?? fallback);
    if (!Number.isSafeInteger(value) || value < 1 || value > ceiling)
      throw new Error("Attachment limits are misconfigured");
    return value;
  };
  const allowed = env.ATTACHMENT_ALLOWED_MIME
    ? env.ATTACHMENT_ALLOWED_MIME.split(",").map((mime) => mime.trim())
    : ATTACHMENT_MIMES;
  if (
    !allowed.every((v) => (ATTACHMENT_MIMES as readonly string[]).includes(v))
  )
    throw new Error("Attachment MIME allowlist is misconfigured");
  return {
    fileBytes: max(
      env.ATTACHMENT_MAX_BYTES,
      ATTACHMENT_DEFAULT_ALLOWANCE.fileBytes,
      ATTACHMENT_BYTES_HARD_LIMIT,
    ),
    allowed: allowed as readonly AttachmentMime[],
    perItem: max(
      env.ATTACHMENT_MAX_PER_ITEM,
      ATTACHMENT_DEFAULT_ALLOWANCE.perItem,
      ATTACHMENT_ITEM_COUNT_HARD_LIMIT,
    ),
    workspaceBytes: max(
      env.ATTACHMENT_MAX_WORKSPACE_BYTES,
      ATTACHMENT_DEFAULT_ALLOWANCE.workspaceBytes,
      ATTACHMENT_WORKSPACE_BYTES_HARD_LIMIT,
    ),
  };
}

export function attachmentFileLimit(allowance: AttachmentAllowance) {
  return Math.min(allowance.fileBytes, ATTACHMENT_BYTES_HARD_LIMIT);
}

export function attachmentFileTooLarge(maxBytes: number) {
  const size = new Intl.NumberFormat("en-US", {
    maximumSignificantDigits: 4,
  }).format(maxBytes / 1024 ** 2);
  return `File too large (max ${size} MB).`;
}

export function attachmentRefusal(
  context: AttachmentLimitContext,
  allowance: AttachmentAllowance,
): string | undefined {
  const { bytes, mime, itemAttachmentCount, workspaceBytes } = context;
  const fileMax = attachmentFileLimit(allowance);
  const itemMax = Math.min(allowance.perItem, ATTACHMENT_ITEM_COUNT_HARD_LIMIT);
  const workspaceMax = Math.min(
    allowance.workspaceBytes,
    ATTACHMENT_WORKSPACE_BYTES_HARD_LIMIT,
  );
  if (!Number.isSafeInteger(bytes) || bytes < 1)
    return "Invalid attachment size.";
  if (
    ![fileMax, itemMax, workspaceMax].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    )
  )
    return "Attachment limits are misconfigured.";
  if (bytes > fileMax) return attachmentFileTooLarge(fileMax);
  if (!ATTACHMENT_MIMES.includes(mime) || !allowance.allowed.includes(mime))
    return "File type is not allowed.";
  if (itemAttachmentCount >= itemMax)
    return `This item already has the maximum of ${itemMax} attachments.`;
  if (workspaceBytes + bytes > workspaceMax)
    return "This workspace has reached its attachment storage limit.";
}
