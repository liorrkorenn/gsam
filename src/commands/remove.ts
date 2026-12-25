import type { Context } from "../context.ts";
import type { InstalledAddons, Previous } from "../data/project.ts";
import { findUnused, neededBy } from "../resolve/dependencies.ts";
import { Change } from "../server/change.ts";
import { loadPrevious, loadProject } from "../server/load.ts";
import { findDeletable } from "../server/ownership.ts";
import {
  askToContinue,
  logSuccess,
  logWarning,
  RESTART,
} from "../terminal/messages.ts";
import { GsamError } from "../utils/errors.ts";
import { listPaths } from "../utils/text.ts";

const SHOWN = 10;

/**
 * `gsam remove`: deletes an addon, and also its configs and data if the admin
 * wants that.
 */
export async function remove(context: Context, id: string): Promise<void> {
  const project = loadProject(context);
  const { installed } = project;
  if (!Object.hasOwn(installed, id))
    throw new GsamError(
      `GSAM didn't install "${id}" on this server. See what it did install with: gsam list`,
    );
  const { recipe, version } = installed[id]!;
  context.log(`Will remove ${id} ${version}`);
  warnAboutUsers(context, installed, id);
  await askToContinue(context);
  const own = findDeletable(context, installed, recipe);
  const keep = await askToKeep(context, own);

  const change = new Change(context, project);
  change.remove(id, keep ? [] : own);
  const previous = loadPrevious(context);
  if (previous && !keep) change.setPrevious(forget(previous, id, own));
  change.commit("Removing");

  logSuccess(context, `Removed ${id}`);
  if (own.length > 0)
    context.log(`  ${keep ? "Kept" : "Deleted"} its configs and data`);
  const dependencies = Object.keys(recipe.dependencies);
  const unused = findUnused(change.installed, dependencies);
  if (unused.length > 0)
    context.log(`  No longer needed by other addons: ${unused.join(", ")}`);
  context.log(RESTART);
}

function warnAboutUsers(
  context: Context,
  installed: InstalledAddons,
  id: string,
): void {
  const users = neededBy(installed, id);
  if (users.length === 0) return;
  const verb = users.length === 1 ? "needs" : "need";
  logWarning(
    context,
    `${users.join(", ")} ${verb} this and will stop working without it`,
  );
}

/** Asks about the addon's configs and data. Returns false if there are none. */
async function askToKeep(context: Context, own: string[]): Promise<boolean> {
  if (own.length === 0) return false;
  context.log("\nIts configs and data:");
  for (const line of listPaths(own, SHOWN)) context.log(line);
  return context.confirm("Keep them?", true);
}

/**
 * Leaves out a removed addon and its deleted configs, which can hold passwords.
 */
function forget(
  previous: Previous,
  id: string,
  deleted: string[],
): Previous | undefined {
  const left = structuredClone(previous);
  for (const each of [left.addons, left.updatedTo, left.configs])
    delete each[id];
  // Another addon's globs can match the deleted files too.
  for (const files of Object.values(left.configs)) {
    for (const path of deleted) delete files[path];
  }
  return Object.keys(left.addons).length > 0 ? left : undefined;
}
