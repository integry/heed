import type { CommandContext } from "@heedwork/core";
import type { ComponentType, ReactNode } from "react";
import type { ApiHelpers } from "./api.js";
import type { SolvConfig } from "./solv.js";

export interface SignInProps {
  returnTo: string;
}

export interface AppUser {
  id: string;
  email: string;
  name?: string | null;
}

export interface SettingsScreenProps {
  user: AppUser;
  workspaceId: string;
  role: string;
  api: ApiHelpers;
}

export interface HeaderSlotProps extends SettingsScreenProps {
  onWorkspaceChange: () => void;
  /**
   * Opens the Settings dialog, on the given group when it has screens
   * (`"account"`, `"usage"`, or an ungrouped screen's id), else on the first.
   * Absent when the host adds no settings screens.
   */
  openSettings?: (groupId?: SettingsGroup | (string & {})) => void;
}

/**
 * Which part of the account menu the host's component is drawing:
 * - `trigger`: the picture inside the engine's 28 px round trigger at the
 *   top right of a desktop header;
 * - `row`: the account row at the top of the phone drawer (a 24 px
 *   picture, the name and the muted workspace name);
 * - `menu`: the menu's items. Buttons and links become menu rows with the
 *   same keyboard handling as the heed ▾ menu, and choosing one closes it.
 */
export type AccountSlotPart = "trigger" | "row" | "menu";

export interface AccountSlotProps extends HeaderSlotProps {
  part: AccountSlotPart;
  /**
   * Opens the Settings dialog, scrolled to a screen or group when given one
   * (`account`, `workspace`, `usage`, or a settings screen's `id`).
   */
  openSettings: (screenId?: string) => void;
  /** Signs out through the host's `onSignOut` or the engine's own route. */
  signOut: () => Promise<void>;
}

/**
 * Where a settings screen sits in the Settings dialog: Account, Workspace,
 * Usage & billing, or the danger section at the bottom that holds every
 * destructive action (deleting the workspace or the account).
 */
export type SettingsGroup = "account" | "workspace" | "usage" | "danger";

export interface SettingsScreen {
  id: string;
  label: string;
  /**
   * The Settings group the screen is shown in. Without one, the screen gets
   * its own group, under its label, before the danger zone.
   */
  group?: SettingsGroup;
  /**
   * An icon for an ungrouped screen's own nav tab, best a 16 px inline SVG
   * drawn in `currentColor` with `aria-hidden="true"`. Grouped screens use
   * their group's icon.
   */
  icon?: ReactNode;
  component: ComponentType<SettingsScreenProps>;
}

export type BuiltInScreenId =
  | "notifications"
  | "shadow-judge"
  | "projects"
  | "tokens"
  | "account"
  | "model-keys"
  | "data";

export interface MountAppOptions {
  solv?: SolvConfig;
  freeText?: (
    text: string,
    context: CommandContext,
  ) => Promise<{ text: string }>;
  signIn?: ComponentType<SignInProps>;
  onSignOut?: () => void | Promise<void>;
  extraSettingsScreens?: readonly SettingsScreen[];
  headerStart?: ComponentType<HeaderSlotProps>;
  /**
   * @deprecated Rendered at the foot of the heed ▾ menu for one more
   * release; use `accountMenu` instead.
   */
  headerEnd?: ComponentType<HeaderSlotProps>;
  /**
   * The signed-in account at the top right: the engine draws the trigger and
   * the popover and asks this component for each part. Without it nothing is
   * shown there. With it, Settings leaves the heed ▾ menu for this one.
   */
  accountMenu?: ComponentType<AccountSlotProps>;
  hideScreens?: readonly BuiltInScreenId[];
}

export interface MountedApp {
  onWorkspaceChange: () => void;
  unmount: () => void;
}
