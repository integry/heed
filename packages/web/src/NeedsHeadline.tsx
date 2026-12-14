import { useLayoutEffect, useRef, useState } from "react";
import type { CanvasItem, Project } from "@heedwork/core";
import { asker, asks, itemOwner } from "./agent-state";
import { flattenRows, type AttentionGroups } from "./workspace-view";

function describe(item: CanvasItem) {
  const title = item.short_title?.trim() || item.title;
  if (!item.handoff) {
    const who = itemOwner(item) ?? "The agent";
    return { prefix: who + " went quiet on ", title };
  }
  const who = asker(item);
  const question = item.handoff_note?.trim().replace(/\s+/g, " ");
  return {
    prefix: question
      ? asks(item) + " about "
      : who === "You"
        ? "Waiting for your review of "
        : who + " is waiting for your review of ",
    title,
    question,
  };
}

type Parts = { group?: string; prefix: string; detail: string; suffix: string };

export function headlineParts(
  needs: CanvasItem[],
  projects: ReadonlyMap<string, Project>,
): Parts {
  const [first, second] = needs;
  const { prefix, title, question } = describe(first);
  if (needs.length === 1 && question) {
    if (!/[\p{L}\p{N}]/u.test(question)) {
      return {
        prefix:
          asker(first) === "You"
            ? "You have a question about "
            : asker(first) + " has a question about ",
        detail: title,
        suffix: ".",
      };
    }
    return { prefix: asks(first) + ": ", detail: question, suffix: "" };
  }
  let group;
  if (needs.length === 2 && title) {
    const other = describe(second);
    if (other.prefix === prefix && other.title) {
      const a = projects.get(first.project_id)?.name;
      const b = projects.get(second.project_id)?.name;
      if (title !== other.title)
        group = prefix + title + " and " + other.title + ".";
      else if (a && b && a !== b)
        group = prefix + title + ", in " + a + " and " + b + ".";
    }
  }
  const rest = needs.length - 1;
  return {
    group,
    prefix,
    detail: title,
    suffix: rest
      ? `, and ${rest} more ${rest === 1 ? "needs" : "need"} you.`
      : ".",
  };
}

// Keep the count intact even if an agent's display name alone would overflow.
export function fitHeadline(
  { group, prefix, detail, suffix }: Parts,
  fits: (text: string) => boolean,
) {
  if (group && fits(group)) return group;
  const full = prefix + detail + suffix;
  if (fits(full)) return full;
  const end = suffix === "." ? "" : suffix;
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const chars = Array.from(graphemes.segment(detail), (part) => part.segment);
  if (!fits(prefix + "…" + end)) {
    chars.unshift(
      ...Array.from(graphemes.segment(prefix), (part) => part.segment),
    );
    prefix = "";
  }
  const clip = (n: number) =>
    prefix + chars.slice(0, n).join("").trimEnd() + "…" + end;
  let low = 0,
    high = chars.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(clip(mid))) low = mid;
    else high = mid - 1;
  }
  return clip(low);
}

export function NeedsHeadline({
  rows,
  projects,
  open,
}: {
  rows: AttentionGroups["needs"];
  projects: ReadonlyMap<string, Project>;
  open: (id: string) => void;
}) {
  const needs = flattenRows(rows);
  const { group, prefix, detail, suffix } = headlineParts(needs, projects);
  const [text, setText] = useState(group || prefix + detail + suffix);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const el = button.current!;
    function measure() {
      // Measure in the real font and available column, including after font swap.
      const sample = document.createElement("span");
      sample.setAttribute("aria-hidden", "true");
      el.append(sample);
      const height = el.clientHeight;
      const fitted = fitHeadline(
        { group, prefix, detail, suffix },
        (candidate) => {
          sample.textContent = candidate;
          return (
            sample.offsetHeight <= height &&
            sample.scrollWidth <= el.clientWidth
          );
        },
      );
      sample.remove();
      setText(fitted);
    }
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : null;
    observer?.observe(el);
    document.fonts?.addEventListener("loadingdone", measure);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener("loadingdone", measure);
    };
  }, [group, prefix, detail, suffix]);
  return (
    <button
      type="button"
      ref={button}
      className="needs-headline"
      onClick={() => open(needs[0].id)}
    >
      {text}
    </button>
  );
}
