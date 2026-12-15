import type { ReactNode } from "react";
import type { SettingsGroup } from "./web-options.js";

/** Which icon `SettingsIcon` draws: a Settings group, or the sign-out row. */
export type SettingsIconName = SettingsGroup | "sign-out";

/** The strokes of each icon, on a 16 × 16 grid. */
const PATHS: Record<SettingsIconName, ReactNode> = {
  // A person: head and shoulders.
  account: (
    <>
      <circle cx="8" cy="5.5" r="2.75" />
      <path d="M2.75 14c0-2.9 2.35-4.75 5.25-4.75s5.25 1.85 5.25 4.75" />
    </>
  ),
  // A grid of four squares.
  workspace: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </>
  ),
  // A gauge: a three-quarter dial with a needle.
  usage: (
    <>
      <path d="M3.76 12.74a6 6 0 1 1 8.48 0" />
      <path d="M8 8.5l2.5-2.5" />
      <circle cx="8" cy="8.5" r="0.75" />
    </>
  ),
  // A warning triangle.
  danger: (
    <>
      <path d="M8 2.25 14.25 13.5H1.75Z" />
      <path d="M8 6.5v3" />
      <path d="M8 11.75v.01" />
    </>
  ),
  // An arrow leaving a door.
  "sign-out": (
    <>
      <path d="M6.5 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3" />
      <path d="M10.5 5 13.5 8l-3 3" />
      <path d="M13.5 8H6.5" />
    </>
  ),
};

/**
 * A small inline icon for a Settings group, or for the account menu's
 * Sign out row: `currentColor` strokes 1.5 px wide with round caps, hidden
 * from assistive technology. The danger triangle is always drawn in the
 * danger colour. Hosts can use these in their account menu rows so they
 * match the Settings nav.
 */
export function SettingsIcon({
  group,
  size = 16,
}: {
  group: SettingsIconName;
  /** Width and height in px; 16 by default. */
  size?: number;
}) {
  return (
    <svg
      className="settings-icon"
      data-icon={group}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={group === "danger" ? { color: "var(--danger)" } : undefined}
    >
      {PATHS[group]}
    </svg>
  );
}
