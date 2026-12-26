import type { Context } from "../context.ts";
import type { InstalledAddons, Project } from "../data/project.ts";
import { createLookup } from "../download/github.ts";
import { loadRegistry } from "../download/registry.ts";
import { neededBy, withPicks } from "../resolve/dependencies.ts";
import { type PickedAddon, Resolver } from "../resolve/resolver.ts";
import { checkPicks, installPicks } from "../server/change.ts";
import { loadProjectForOs } from "../server/load.ts";
import { findMissing } from "../server/ownership.ts";
import {
  askToContinue,
  logMessages,
  logSuccess,
  logTable,
  logWarning,
  RESTART,
  showByHand,
  warnAboutMissing,
  warnAboutVersions,
} from "../terminal/messages.ts";
import { plural } from "../utils/text.ts";
import { doctor } from "./doctor.ts";

/** `gsam add`: installs an addon and everything it needs. */
export async function add(context: Context, id: string): Promise<void> {
  const project = await loadRepaired(context);
  if (Object.hasOwn(project.installed, id)) {
    const addon = project.installed[id]!;
    if (findMissing(context, addon).length === 0)
      context.log(
        `${id} ${addon.version} is already installed. To look for a newer version: gsam update ${id}`,
      );
    return;
  }
  const registry = await loadRegistry(context);
  const resolver = new Resolver(project, registry, createLookup(context));
  const { picks, notes } = await resolver.pick([id]);

  checkPicks(context, project, picks);
  showPlan(context, project.installed, picks);
  showByHand(context, project, picks);
  for (const note of notes) logWarning(context, note);
  warnAboutVersions(context, project, picks);
  await askToContinue(context);

  const { warnings } = await installPicks(context, project, picks);
  logSuccess(context, `Installed ${plural(picks.length, "addon")}`);
  logMessages(context, warnings, picks);
  context.log(RESTART);
}

/** Offers to run `gsam doctor` first if files of installed addons are gone. */
async function loadRepaired(context: Context): Promise<Project> {
  const project = loadProjectForOs(context);
  const isBroken = warnAboutMissing(context, project);
  if (!isBroken || !(await context.confirm("Run gsam doctor now?", true)))
    return project;
  await doctor(context);
  return loadProjectForOs(context);
}

function showPlan(
  context: Context,
  installed: InstalledAddons,
  picks: PickedAddon[],
): void {
  const planned = withPicks(installed, picks);
  context.log("Will install:");
  logTable(
    context,
    picks.map(({ recipe: { id }, version }) => {
      const old = installed[id]?.version;
      const by = neededBy(planned, id);
      return [
        id,
        old ? `${old} → ${version}` : version,
        by.length > 0 ? `(needed by ${by.join(", ")})` : "",
      ];
    }),
  );
}
