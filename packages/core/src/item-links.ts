import { z } from "zod";

export const MAX_ITEM_LINKS = 5;
export const ITEM_LINK_LIMIT_MESSAGE =
  "An item can have at most 5 links. Remove one before adding another.";

export const ITEM_LINK_AMBIGUOUS_LABEL_MESSAGE =
  "More than one link has that label. Use its URL.";
export const ITEM_LINK_NOT_FOUND_MESSAGE = "Link not found on this item.";
export const ITEM_LINK_MIXED_EDIT_MESSAGE =
  "Add and remove links in separate updates.";

export function clickableItemLink(
  value: string,
): { href: string; hostname: string; pathname: string } | undefined {
  if (!/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return undefined;
  const url = URL.parse(value);
  return url &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password
    ? url
    : undefined;
}

export const ItemLinkUrlSchema = z
  .string()
  .trim()
  .max(2048, "Use a link of at most 2048 characters")
  .refine(
    (url) => !!clickableItemLink(url),
    "Use an absolute HTTP or HTTPS URL without embedded credentials",
  )
  .meta({ format: "uri" });

export const ItemLinkInputSchema = z.strictObject({
  url: ItemLinkUrlSchema,
  label: z.string().trim().min(1).max(80).optional(),
});

export const ItemLinksInputSchema = z
  .array(ItemLinkInputSchema)
  .max(MAX_ITEM_LINKS, ITEM_LINK_LIMIT_MESSAGE)
  .describe(
    "Add or update links by exact URL; omitting a label keeps an existing one.",
  );

const ItemLinkSchema = z.object({
  url: z.string(),
  label: z.string(),
  kind: z.enum(["pr", "issue", "commit", "preview", "doc", "link"]),
});

export type ItemLink = z.infer<typeof ItemLinkSchema>;
type ItemLinkInput = z.infer<typeof ItemLinkInputSchema>;

const onHost = (actual: string, host: string) =>
  actual === host || actual.endsWith(`.${host}`);

const previewProviderHost =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:pages\.dev|vercel\.app)$/;

/** Classify only the parsed URL. Never inspect a destination or its metadata. */
export function describeItemLink({ url, label }: ItemLinkInput): ItemLink {
  const parsed = clickableItemLink(url);
  const host = parsed?.hostname.replace(/^www\./, "") ?? "";
  const previewHost = parsed?.hostname.replace(/\.$/, "") ?? "";
  const path = parsed?.pathname ?? "";
  let kind: ItemLink["kind"] = "link";
  let derived = host.slice(0, 80) || "Link";
  let match: RegExpExecArray | null;
  if (host === "github.com" || host === "gitlab.com") {
    const route =
      host === "github.com"
        ? /^\/[^/]+\/[^/]+\/(pull|issues|commit)\/([^/]+)(?:\/|$)/
        : /^\/(?:[^/]+\/){2,}-\/(merge_requests|issues|commit)\/([^/]+)(?:\/|$)/;
    match = route.exec(path);
    if (match) {
      const [, type, id] = match;
      if (type === "commit" && /^[\da-f]{7,64}$/i.test(id)) {
        kind = "commit";
        derived = `Commit ${id.slice(0, 7)}`;
      } else if (type !== "commit" && /^\d{1,20}$/.test(id)) {
        kind = type === "issues" ? "issue" : "pr";
        derived = `${kind === "issue" ? "Issue" : type === "pull" ? "PR" : "MR"} #${id}`;
      }
    }
    if (kind === "link") derived = host === "github.com" ? "GitHub" : "GitLab";
  } else if (
    host === "linear.app" &&
    (match = /\/issue\/([\w-]{1,60})(?:\/|$)/.exec(path))
  ) {
    kind = "issue";
    derived = match[1];
  } else if (
    onHost(host, "atlassian.net") &&
    (match = /^\/browse\/([\w-]{1,60})(?:\/|$)/.exec(path))
  ) {
    kind = "issue";
    derived = match[1];
  } else if (
    previewHost.length <= 253 &&
    previewProviderHost.test(previewHost)
  ) {
    kind = "preview";
    derived = "Preview";
  } else if (
    onHost(host, "netlify.app") &&
    /^deploy-preview-\d+--/.test(host)
  ) {
    kind = "preview";
    derived = "Deploy preview";
  } else if (
    host === "docs.google.com" ||
    onHost(host, "notion.so") ||
    onHost(host, "notion.site")
  ) {
    kind = "doc";
    derived = host === "docs.google.com" ? "Google Docs" : "Notion doc";
  } else if (host === "chatgpt.com" || host === "chat.openai.com") {
    derived = "ChatGPT thread";
  } else if (host === "claude.ai") {
    derived = "Claude thread";
  }
  return { url, label: label ?? derived, kind };
}

export function readItemLinks(value: string): ItemLink[] {
  return ItemLinkSchema.array().parse(JSON.parse(value));
}

export function mergeItemLinks(
  current: ItemLink[],
  additions: ItemLinkInput[],
): ItemLink[] {
  const next = new Map(current.map((link) => [link.url, link]));
  for (const input of additions) {
    next.set(
      input.url,
      describeItemLink({
        ...input,
        label: input.label ?? next.get(input.url)?.label,
      }),
    );
  }
  if (next.size > MAX_ITEM_LINKS) throw new Error(ITEM_LINK_LIMIT_MESSAGE);
  return [...next.values()];
}

export function removeItemLink(
  current: ItemLink[],
  labelOrUrl: string,
): ItemLink[] {
  const exact = current.find((link) => link.url === labelOrUrl);
  const matches = exact
    ? [exact]
    : current.filter(
        (link) => link.label.toLowerCase() === labelOrUrl.toLowerCase(),
      );
  if (matches.length > 1) throw new Error(ITEM_LINK_AMBIGUOUS_LABEL_MESSAGE);
  if (!matches.length) throw new Error(ITEM_LINK_NOT_FOUND_MESSAGE);
  return current.filter((link) => link !== matches[0]);
}
