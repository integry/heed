import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";
import { Panel, useAction } from "./workspace-controls";
import type {
  SettingsGroup,
  SettingsScreen,
  SettingsScreenProps,
} from "./web-options.js";

/** The settings groups, in the order they are shown; danger is always last. */
export const SETTINGS_GROUPS: readonly {
  id: SettingsGroup;
  label: string;
}[] = [
  { id: "account", label: "Account" },
  { id: "workspace", label: "Workspace" },
  { id: "usage", label: "Usage & billing" },
  { id: "danger", label: "Danger zone" },
];

/**
 * The Settings dialog. Its screens come from the host (`extraSettingsScreens`),
 * grouped into Account, Workspace and Usage & billing, with every destructive
 * action together in a marked danger section at the bottom. A screen without
 * a group sits between Usage & billing and the danger section.
 */
export function SettingsPanel({
  screens,
  screenProps,
  close,
  focus,
}: {
  screens: readonly SettingsScreen[];
  screenProps: SettingsScreenProps;
  close: () => void;
  /** A group (`account`, `workspace`, `usage`) or screen ID to open at. */
  focus?: string;
}) {
  useEffect(() => {
    if (!focus) return;
    const target = [
      ...document.querySelectorAll<HTMLElement>(
        ".settings-panel [data-settings-id]",
      ),
    ].find((node) => node.dataset.settingsId === focus);
    target?.scrollIntoView?.({ block: "start" });
  }, [focus]);
  const grouped = SETTINGS_GROUPS.map((group) => ({
    ...group,
    screens: screens.filter((screen) => screen.group === group.id),
  }));
  const other = screens.filter(
    ({ group }) => !SETTINGS_GROUPS.some(({ id }) => id === group),
  );
  const danger = grouped.pop()!;
  const sections = [
    ...grouped,
    ...other.map((screen) => ({
      id: screen.id,
      label: screen.label,
      screens: [screen],
    })),
    danger,
  ].filter((group) => group.screens.length);
  return (
    <Panel title="Settings" close={close} className="settings-panel">
      {sections.map((group) => (
        <div
          key={group.id}
          role="group"
          className="settings-group"
          data-settings-id={group.id}
          data-group={group.id === "danger" ? "danger" : undefined}
          aria-label={group.label}
        >
          <h3 className="settings-group-title">{group.label}</h3>
          {group.screens.map(({ id, label, component: Screen }) => (
            <section
              key={id}
              className="settings-screen"
              aria-label={label}
              data-settings-id={id}
            >
              {group.screens.length > 1 && (
                <h4 className="settings-screen-title">{label}</h4>
              )}
              <Screen {...screenProps} />
            </section>
          ))}
        </div>
      ))}
    </Panel>
  );
}

/**
 * One key/value row for a host's settings screen ("Items · 30 of 2,000").
 * With `used` and `limit` it also draws a small progress bar.
 */
export function SettingsRow({
  label,
  children,
  used,
  limit,
}: {
  label: ReactNode;
  children?: ReactNode;
  used?: number;
  limit?: number;
}) {
  const share =
    used !== undefined && limit ? Math.min(1, Math.max(0, used / limit)) : null;
  return (
    <div className="settings-row">
      <span className="settings-row-key">{label}</span>
      <span className="settings-row-value">{children}</span>
      {share !== null && (
        <span
          className="settings-row-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={used}
          aria-label={typeof label === "string" ? label : undefined}
          data-full={share >= 0.9 || undefined}
        >
          <span style={{ width: `${share * 100}%` }} />
        </span>
      )}
    </div>
  );
}

/**
 * A labelled text field with a normal-sized Save button that is enabled only
 * once the value differs from the saved one, for a host's settings screen
 * ("Workspace name").
 */
export function SettingsTextField({
  label,
  value,
  save,
  maxLength,
}: {
  label: string;
  value: string;
  save: (value: string) => Promise<unknown>;
  maxLength?: number;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const { busy, error, run } = useAction();
  const next = (draft ?? value).trim();
  const changed = next !== value && next.length > 0;
  return (
    <form
      className="settings-field"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed || busy) return;
        void run(async () => {
          await save(next);
          setDraft(undefined);
        });
      }}
    >
      <label htmlFor={id}>{label}</label>
      <div className="settings-field-input">
        <input
          id={id}
          value={draft ?? value}
          maxLength={maxLength}
          disabled={busy}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          className={changed ? "primary" : "subtle"}
          disabled={!changed || busy}
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
