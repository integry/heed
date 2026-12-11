import type { CommandContext } from "@heedwork/core";
import type { ComponentType } from "react";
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
  /** Without a group, the screen gets its own section before the danger one. */
  group?: SettingsGroup;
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
  headerEnd?: ComponentType<HeaderSlotProps>;
  hideScreens?: readonly BuiltInScreenId[];
}

export interface MountedApp {
  onWorkspaceChange: () => void;
  unmount: () => void;
}
