import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { usePhone } from "./phone-layout";
import { SettingsIcon } from "./settings-icons";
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
  /** Drawn left of the label in the nav and the phone group list. */
  icon?: ReactNode;
}[] = [
  { id: "account", label: "Account", icon: <SettingsIcon group="account" /> },
  {
    id: "workspace",
    label: "Workspace",
    icon: <SettingsIcon group="workspace" />,
  },
  {
    id: "usage",
    label: "Usage & billing",
    icon: <SettingsIcon group="usage" />,
  },
  { id: "danger", label: "Danger zone", icon: <SettingsIcon group="danger" /> },
];

/** The group last chosen in the dialog, for this browser session only. */
const GROUP_KEY = "heed.settingsGroup";

function rememberedGroup() {
  try {
    return sessionStorage.getItem(GROUP_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberGroup(id: string) {
  try {
    sessionStorage.setItem(GROUP_KEY, id);
  } catch {
    // Private browsing can refuse storage; the choice lasts while it is open.
  }
}

interface Section {
  id: string;
  label: string;
  icon?: ReactNode;
  screens: readonly SettingsScreen[];
}

/**
 * The groups that have screens: Account, Workspace and Usage & billing, then
 * each ungrouped screen under its own label, then the danger zone last.
 */
export function settingsSections(
  screens: readonly SettingsScreen[],
  showAgentUsage = false,
): Section[] {
  const grouped = SETTINGS_GROUPS.map((group) => ({
    ...group,
    screens: screens.filter((screen) => screen.group === group.id),
  }));
  const other = screens.filter(
    ({ group }) => !SETTINGS_GROUPS.some(({ id }) => id === group),
  );
  const danger = grouped.pop()!;
  return [
    ...grouped,
    ...other.map((screen) => ({
      id: screen.id,
      label: screen.label,
      icon: screen.icon,
      screens: [screen],
    })),
    danger,
  ].filter(
    (group) => group.screens.length || (showAgentUsage && group.id === "usage"),
  );
}

/**
 * The Settings dialog. Its screens come from the host (`extraSettingsScreens`),
 * grouped into Account, Workspace and Usage & billing, any ungrouped screen
 * under its own label, and every destructive action together in a marked
 * Danger zone last. On desktop a left tab list picks the one group the right
 * pane shows; on a phone the dialog is a full-height sheet that lists the
 * groups and opens one at a time with a back row. `group` opens it on that
 * group (`openSettings(groupId)`), or on the group holding that screen when
 * given a screen's id, scrolled to it.
 */
export function SettingsPanel({
  screens,
  screenProps,
  group,
  openAgentUsage,
  close,
}: {
  screens: readonly SettingsScreen[];
  screenProps: SettingsScreenProps;
  /** A group (`account`, `workspace`, `usage`) or screen ID to open at. */
  group?: string;
  /** Owner-only entry supplied by the workspace, including for hosted Usage & billing screens. */
  openAgentUsage?: () => void;
  close: () => void;
}) {
  const phone = usePhone();
  const sections = settingsSections(screens, Boolean(openAgentUsage));
  const known = (id: string | undefined) =>
    id === undefined
      ? undefined
      : sections.find(
          (section) =>
            section.id === id ||
            section.screens.some((screen) => screen.id === id),
        )?.id;
  useEffect(() => {
    if (!group) return;
    const target = [
      ...document.querySelectorAll<HTMLElement>(
        ".settings-panel [data-settings-id]",
      ),
    ].find((node) => node.dataset.settingsId === group);
    target?.scrollIntoView?.({ block: "start" });
  }, [group]);
  const [chosen, setChosen] = useState(
    () => known(group) ?? (phone ? undefined : known(rememberedGroup())),
  );
  const selectedId = chosen ?? (phone ? undefined : sections[0]?.id);
  const selected = sections.find(({ id }) => id === selectedId);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const baseId = useId();
  const choose = (id: string) => {
    setChosen(id);
    rememberGroup(id);
  };

  function onTabKey(event: KeyboardEvent, index: number) {
    const last = sections.length - 1;
    const next =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    choose(sections[next].id);
    tabs.current[next]?.focus();
  }

  if (phone)
    return (
      <Panel
        title="Settings"
        close={close}
        className="settings-panel settings-sheet"
      >
        {selected ? (
          <>
            <button
              type="button"
              className="settings-back"
              aria-label="Back to Settings"
              onClick={() => setChosen(undefined)}
            >
              <span aria-hidden="true">‹</span> Settings
            </button>
            <GroupPane
              section={selected}
              screenProps={screenProps}
              openAgentUsage={openAgentUsage}
            />
          </>
        ) : (
          <nav className="settings-list" aria-label="Settings groups">
            {sections.map((section) => (
              <button
                key={section.id}
                type="button"
                data-group={section.id === "danger" ? "danger" : undefined}
                onClick={() => choose(section.id)}
              >
                <span className="settings-list-label">
                  {section.icon}
                  {section.label}
                </span>
                <span className="settings-list-chevron" aria-hidden="true">
                  ›
                </span>
              </button>
            ))}
          </nav>
        )}
      </Panel>
    );

  return (
    <Panel title="Settings" close={close} className="settings-panel">
      <div className="settings-layout">
        <div
          role="tablist"
          aria-orientation="vertical"
          aria-label="Settings groups"
          className="settings-nav"
        >
          {sections.map((section, index) => {
            const active = section.id === selected?.id;
            return (
              <button
                key={section.id}
                ref={(node) => {
                  tabs.current[index] = node;
                }}
                type="button"
                role="tab"
                id={`${baseId}-tab-${section.id}`}
                aria-selected={active}
                aria-controls={`${baseId}-pane`}
                tabIndex={active ? 0 : -1}
                data-group={section.id === "danger" ? "danger" : undefined}
                onClick={() => choose(section.id)}
                onKeyDown={(event) => onTabKey(event, index)}
              >
                {section.icon}
                {section.label}
              </button>
            );
          })}
        </div>
        {selected && (
          <div
            role="tabpanel"
            id={`${baseId}-pane`}
            aria-labelledby={`${baseId}-tab-${selected.id}`}
            className="settings-pane"
          >
            <GroupPane
              key={selected.id}
              section={selected}
              screenProps={screenProps}
              openAgentUsage={openAgentUsage}
            />
          </div>
        )}
      </div>
    </Panel>
  );
}

/** One group's screens; the danger zone outlines only its screens' rows. */
function GroupPane({
  section,
  screenProps,
  openAgentUsage,
}: {
  section: Section;
  screenProps: SettingsScreenProps;
  openAgentUsage?: () => void;
}) {
  const danger = section.id === "danger";
  const several = section.screens.length > 1;
  return (
    <div
      role="group"
      className="settings-group"
      data-settings-id={section.id}
      data-group={danger ? "danger" : undefined}
      aria-label={section.label}
    >
      <h3 className="settings-group-title">{section.label}</h3>
      <div className={danger ? "settings-danger" : "settings-screens"}>
        {section.screens.map(({ id, label, component: Screen }) => (
          <section
            key={id}
            className="settings-screen"
            aria-label={label}
            data-settings-id={id}
          >
            {several && <h4 className="settings-section-title">{label}</h4>}
            <Screen {...screenProps} />
          </section>
        ))}
        {section.id === "usage" && openAgentUsage && (
          <SettingsSection>
            <SettingsRow label="Agent MCP usage">
              <button type="button" className="subtle" onClick={openAgentUsage}>
                View agent usage
              </button>
            </SettingsRow>
          </SettingsSection>
        )}
      </div>
    </div>
  );
}

/**
 * A block of rows in a host's settings screen, with at most one quiet title.
 * The dialog already titles the group, so most screens need none.
 */
export function SettingsSection({
  title,
  children,
}: {
  title?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="settings-section">
      {title && <h4 className="settings-section-title">{title}</h4>}
      {children}
    </div>
  );
}

/**
 * A row of buttons under a host's settings rows: right-aligned, 8 px apart,
 * with 12 px above.
 */
export function SettingsActions({ children }: { children: ReactNode }) {
  return <div className="settings-actions">{children}</div>;
}

/**
 * One row for a host's settings screen: its label on the left and its value or
 * control on the right ("Items · 30 of 2,000"), at least 44 px tall, with a
 * hairline between rows. With `used` and `limit` it also draws a small
 * progress bar.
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
