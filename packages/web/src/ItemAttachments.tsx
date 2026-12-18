import { useId, useRef, useState } from "react";
import { useApi, useResource } from "./api";

type Attachment = {
  id: string;
  name: string;
  mime: string;
  bytes: number;
  width?: number | null;
  height?: number | null;
};

const inlineImages = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

function displaySize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function ItemAttachments({
  itemId,
  revision,
  canEdit,
}: {
  itemId: string;
  revision: string;
  canEdit: boolean;
}) {
  const titleId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const busy = useRef(false);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string>();
  const path = `/api/items/${encodeURIComponent(itemId)}/attachments`;
  const resources = useResource<Attachment[]>(path, revision);
  const { requestJson } = useApi();

  async function change(perform: () => Promise<unknown>) {
    if (!canEdit || busy.current) return;
    busy.current = true;
    setSaving(true);
    setFailure(undefined);
    try {
      await perform();
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : "The attachment could not be saved.",
      );
    } finally {
      resources.reload();
      busy.current = false;
      setSaving(false);
      if (picker.current) picker.current.value = "";
    }
  }

  const upload = (files: FileList | File[]) =>
    void change(async () => {
      for (const file of Array.from(files).slice(0, 50)) {
        await requestJson<Attachment>(path, {
          method: "POST",
          headers: {
            "Content-Type": file.type || "application/octet-stream",
            "X-Heed-Filename": encodeURIComponent(file.name),
            "X-Heed-Bytes": String(file.size),
          },
          body: file,
        });
      }
    });

  return (
    <section
      className="item-card-section item-attachments"
      aria-labelledby={titleId}
      aria-busy={saving}
      tabIndex={canEdit ? 0 : undefined}
      onDragOver={(event) => {
        if (canEdit && event.dataTransfer.types.includes("Files"))
          event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        if (canEdit) upload(event.dataTransfer.files);
      }}
      onPaste={(event) => {
        if (!canEdit || !event.clipboardData.files.length) return;
        event.preventDefault();
        upload(event.clipboardData.files);
      }}
    >
      <div className="item-attachments-heading">
        <h3 id={titleId}>Attachments</h3>
        {canEdit && (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => picker.current?.click()}
            >
              {saving ? "Saving…" : "Add files"}
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                if (event.currentTarget.files?.length)
                  upload(event.currentTarget.files);
              }}
            />
          </>
        )}
      </div>
      {canEdit && (
        <p className="item-attachments-hint">
          Drop files or paste an image here.
        </p>
      )}
      {(failure || resources.error) && (
        <p role="alert">{failure ?? resources.error?.message}</p>
      )}
      {!resources.loading && !resources.error && !resources.data?.length && (
        <p className="item-attachments-hint">No attachments yet.</p>
      )}
      <ul className="item-attachment-list">
        {resources.data?.map(({ id, name, mime, bytes, width, height }) => {
          const url = `/api/attachments/${encodeURIComponent(id)}`;
          return (
            <li key={id}>
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Open ${name}`}
              >
                {inlineImages.has(mime) && width && height ? (
                  <img src={url} alt="" loading="lazy" />
                ) : null}
                <span>{name}</span>
                <small>
                  {displaySize(bytes)} · {mime}
                </small>
              </a>
              {canEdit && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void change(() => requestJson(url, { method: "DELETE" }))
                  }
                  aria-label={`Remove ${name}`}
                >
                  Remove
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
