import { describe, expect, it } from "vitest";
import {
  clickableItemLink,
  describeItemLink,
  ItemLinkInputSchema,
  mergeItemLinks,
  removeItemLink,
} from "./item-links.js";

describe("item links", () => {
  it.each([
    ["https://github.com/acme/app/pull/316?view=1#test", "pr", "PR #316"],
    ["https://github.com/acme/app/issues/9", "issue", "Issue #9"],
    ["https://github.com/acme/app/commit/cafed00d", "commit", "Commit cafed00"],
    [
      "https://gitlab.com/group/subgroup/app/-/merge_requests/12",
      "pr",
      "MR #12",
    ],
    [
      "https://deploy-preview-42--app.netlify.app/",
      "preview",
      "Deploy preview",
    ],
    ["https://branch.app.pages.dev/", "preview", "Preview"],
    ["https://site.pages.dev/details", "preview", "Preview"],
    ["https://site.vercel.app/details", "preview", "Preview"],
    ["https://site-git-main.vercel.app/", "preview", "Preview"],
    ["https://site.vercel.app./", "preview", "Preview"],
    ["https://build-37.a.pages.dev/", "preview", "Preview"],
    ["https://www.pages.dev/", "preview", "Preview"],
    ["https://.pages.dev/", "link", ".pages.dev"],
    ["https://site..vercel.app/", "link", "site..vercel.app"],
    ["https://-site.pages.dev/", "link", "-site.pages.dev"],
    ["https://site-.vercel.app/", "link", "site-.vercel.app"],
    [
      `https://${"a".repeat(64)}.pages.dev/`,
      "link",
      `${"a".repeat(64)}.pages.dev`,
    ],
    ["https://pages.dev/", "link", "pages.dev"],
    ["https://vercel.app/", "link", "vercel.app"],
    ["https://fakepages.dev/", "link", "fakepages.dev"],
    [
      "https://site.vercel.app.example.test/",
      "link",
      "site.vercel.app.example.test",
    ],
    [
      "https://example.test/?url=https://site.pages.dev",
      "link",
      "example.test",
    ],
    ["https://docs.google.com/document/d/42", "doc", "Google Docs"],
    [
      "https://github.com.example.test/acme/app/pull/316",
      "link",
      "github.com.example.test",
    ],
    [
      "https://example.test/?url=https://github.com/acme/app/pull/316",
      "link",
      "example.test",
    ],
  ])("labels %s solely by its parsed destination", (url, kind, label) => {
    expect(describeItemLink({ url })).toEqual({ url, kind, label });
  });

  it.each([
    "javascript:void(0)",
    "data:text/plain,fixture",
    "//example.test/path",
    "https://name@example.test/path",
    "https://exa\tmple.test/path",
    "https:example.test",
  ])(
    "rejects a new invalid destination without making it clickable: %s",
    (url) => {
      expect(ItemLinkInputSchema.safeParse({ url }).success).toBe(false);
      expect(clickableItemLink(url)).toBeUndefined();
    },
  );

  it("retains order and an explicit label unless that exact URL is relabelled", () => {
    const a = { url: "https://github.com/acme/app/pull/316" };
    const b = { url: "https://example.test/pull" };
    const list = mergeItemLinks([], [{ ...a, label: "Review" }, b]);
    expect(mergeItemLinks(list, [a])).toEqual(list);
    expect(mergeItemLinks(list, [{ ...a, label: "Updated" }])).toEqual([
      { ...list[0], label: "Updated" },
      list[1],
    ]);
    expect(removeItemLink(list, "review")).toEqual([list[1]]);
    expect(removeItemLink(list, a.url)).toEqual([list[1]]);
    expect(() =>
      removeItemLink(
        mergeItemLinks(list, [{ ...b, label: "Review" }]),
        "Review",
      ),
    ).toThrow("More than one");
    expect(() =>
      mergeItemLinks(
        list,
        Array.from({ length: 4 }, (_, i) => ({
          url: `https://example.test/${i}`,
        })),
      ),
    ).toThrow("at most 5 links");
    expect(list).toHaveLength(2);
  });
});
