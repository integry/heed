import {
  INBOX_PROJECT_ID,
  projectCode,
  projectColor,
  resolveProjectColors,
  type Project,
  type ProjectColor,
} from "@heedwork/core";
import { projectBadgeWidth, projectLogoBadgeSize } from "./project-logo";

const resolved = new WeakMap<
  ReadonlyMap<string, Project>,
  Map<string, ProjectColor>
>();

/**
 * Every project's displayed colour (see `resolveProjectColors`), cached per
 * projects map. Workspace state replaces the map on every change.
 */
export function projectColorsOf(projects: ReadonlyMap<string, Project>) {
  let colors = resolved.get(projects);
  if (!colors) {
    colors = resolveProjectColors(projects.values());
    resolved.set(projects, colors);
  }
  return colors;
}

/** What a list badge shows: a project's code, colour and logo. */
export type BadgeProject = {
  name: string;
  code: string;
  color?: ProjectColor;
  logo?: string | null;
};

/** The badge for an item's project in a list; Inbox gets the neutral "IN". */
export function badgeProject(
  projectId: string,
  projects: ReadonlyMap<string, Project>,
): BadgeProject | undefined {
  if (projectId === INBOX_PROJECT_ID) return { name: "Inbox", code: "IN" };
  const project = projects.get(projectId);
  return (
    project && {
      name: project.name,
      code: projectCode(project),
      color: projectColor(project, projectColorsOf(projects)),
      logo: project.logo,
    }
  );
}

/**
 * A project's badge: an 18 px pill in the project colour holding its code, or
 * its logo centred on a light panel so any logo reads and still carries the
 * colour. Every badge is at least 26 px wide (see `projectBadgeWidth`). Inbox,
 * with no colour, is neutral. `slot` puts it in a fixed-width slot so titles in
 * a list line up.
 */
export function ProjectBadge({
  project,
  slot,
  title,
}: {
  project: BadgeProject;
  slot?: boolean;
  title?: string;
}) {
  const size = project.logo ? projectLogoBadgeSize(project.logo) : undefined;
  const badge = (
    <span
      className="attention-project-badge"
      data-project={project.color}
      data-logo={project.logo ? "true" : undefined}
      style={
        project.logo
          ? { width: projectBadgeWidth(project.code, project.logo) }
          : undefined
      }
      title={slot ? undefined : title}
      aria-hidden="true"
    >
      {project.logo ? (
        <span className="attention-project-logo">
          <img
            src={project.logo}
            alt=""
            width={size!.width}
            height={size!.height}
          />
        </span>
      ) : (
        <span>{project.code}</span>
      )}
    </span>
  );
  return slot ? (
    <span className="attention-project-slot" title={title} aria-hidden="true">
      {badge}
    </span>
  ) : (
    badge
  );
}
