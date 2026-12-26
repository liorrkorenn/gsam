import type { Context } from "../context.ts";
import type {
  Installed,
  InstalledAddons,
  Previous,
  Project,
} from "../data/project.ts";
import { fetchPackages } from "../download/package.ts";
import {
  findNewUnmet,
  findUnused,
  sortByDependencies,
  withPicks,
} from "../resolve/dependencies.ts";
import { Change, checkPicks } from "../server/change.ts";
import { loadPrevious, loadProjectForOs } from "../server/load.ts";
import {
  askToContinue,
  logMessages,
  logSuccess,
  logTable,
  logWarning,
  RESTART,
} from "../terminal/messages.ts";
import { plural } from "../utils/text.ts";

/**
 * `gsam rollback`: goes back to the versions and configs from before the last
 * update.
 */
export async function rollback(context: Context): Promise<void> {
  const project = loadProjectForOs(context);
  const { installed } = project;
  const previous = loadPrevious(context);
  if (!previous) {
    context.log("There is no update to undo.");
    return;
  }
  const old = findUndoable(context, installed, previous);
  if (old.length === 0) {
    context.log("There is nothing left to undo.");
    return;
  }
  const unused = findUnusedAfter(installed, previous, old);
  checkPicks(context, project, old);
  showPlan(context, project, old, unused);
  await askToContinue(context);

  const change = new Change(context, project);
  for (const id of unused) change.remove(id, []);
  for (const addon of await fetchPackages(context, old))
    change.put(addon, previous.configs[addon.recipe.id] ?? {});
  change.setPrevious(undefined);
  change.commit("Rolling back");

  logSuccess(context, `Rolled back ${plural(old.length, "addon")}`);
  logMessages(context, change.warnings, []);
  context.log(RESTART);
}

/**
 * The old versions of the addons that didn't change after the update,
 * dependencies first.
 */
function findUndoable(
  context: Context,
  installed: InstalledAddons,
  { addons, updatedTo }: Previous,
): Installed[] {
  return sortByDependencies(Object.values(addons)).filter(
    ({ recipe: { id } }) => {
      const current = installed[id];
      if (current?.version === updatedTo[id]) return true;
      logWarning(
        context,
        `Skipping ${id}, because it was ${current ? "changed" : "removed"} after the update.`,
      );
      return false;
    },
  );
}

/**
 * The dependencies that the update added, and that nothing needs with the `old`
 * versions back.
 */
function findUnusedAfter(
  installed: InstalledAddons,
  { addons, updatedTo }: Previous,
  old: Installed[],
): string[] {
  const added = Object.keys(updatedTo).filter(
    (id) => !addons[id] && installed[id]?.version === updatedTo[id],
  );
  return findUnused(withPicks(installed, old), added).filter((id) =>
    added.includes(id),
  );
}

function showPlan(
  context: Context,
  { installed, byHand }: Project,
  old: Installed[],
  unused: string[],
): void {
  context.log("Will go back to:");
  logTable(context, [
    ...old.map(({ recipe: { id }, version }) => [
      id,
      `${installed[id]!.version} → ${version}`,
    ]),
    ...unused.map((id) => [id, `${installed[id]!.version} → removed`]),
  ]);
  const planned = withPicks(installed, old);
  for (const id of unused) delete planned[id];
  for (const { by, id, range } of findNewUnmet(installed, planned))
    if (!byHand.has(id))
      logWarning(context, `${by} needs ${id} ${range} and may stop working`);
}
