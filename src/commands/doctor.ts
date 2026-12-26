import type { Context } from "../context.ts";
import type { Installed, Project } from "../data/project.ts";
import { createLookup } from "../download/github.ts";
import { fetchPackages } from "../download/package.ts";
import { loadRegistry } from "../download/registry.ts";
import { games } from "../games/index.ts";
import { findUnmet, neededBy, type Unmet } from "../resolve/dependencies.ts";
import { type PickedAddon, Resolver } from "../resolve/resolver.ts";
import {
  Change,
  checkGameConfig,
  checkPicks,
  installPicks,
} from "../server/change.ts";
import { loadProjectForOs } from "../server/load.ts";
import { findMissing } from "../server/ownership.ts";
import {
  logMessages,
  logProblem,
  logSuccess,
  RESTART,
  warnAboutVersions,
} from "../terminal/messages.ts";
import { Cancelled, GsamError, SeveralProblems } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";

type Problems = {
  /** Addons with missing files, and how many. */
  broken: { addon: Installed; missing: number }[];
  unmet: Unmet[];
  configIsRight: boolean;
  /**
   * How many addons in gsam.json aren't installed. Only `gsam install` fixes
   * that.
   */
  absent: number;
};

/**
 * `gsam doctor`: finds problems with the installed addons, and offers to fix
 * them.
 */
export async function doctor(context: Context): Promise<void> {
  const project = loadProjectForOs(context);
  const problems = findProblems(context, project);
  showProblems(context, project, problems);
  const { broken, unmet, configIsRight } = problems;
  if (broken.length + unmet.length === 0 && configIsRight) return;
  if (await context.confirm("Fix it?", true))
    await fix(context, project, problems);
}

function findProblems(
  context: Context,
  { manifest, installed, byHand }: Project,
): Problems {
  const { isRight } = checkGameConfig(context, manifest, installed);
  return {
    broken: Object.values(installed)
      .map((addon) => ({ addon, missing: findMissing(context, addon).length }))
      .filter(({ missing }) => missing > 0),
    unmet: findUnmet(installed).filter(({ id }) => !byHand.has(id)),
    configIsRight: isRight,
    absent: Object.keys(manifest.addons).filter((id) => !installed[id]).length,
  };
}

function showProblems(
  context: Context,
  { manifest, installed }: Project,
  { broken, unmet, configIsRight, absent }: Problems,
): void {
  let isNeeded = false;
  for (const { addon, missing } of broken) {
    const users = neededBy(installed, addon.recipe.id);
    isNeeded ||= users.length > 0;
    const verb = users.length === 1 ? "needs" : "need";
    const effect =
      users.length > 0 ? `, and ${users.join(", ")} ${verb} it` : "";
    logProblem(
      context,
      `${addon.recipe.id} is missing ${plural(missing, "file")}${effect}`,
    );
  }
  if (broken.length === 0) logSuccess(context, "All addon files are there");

  for (const each of unmet)
    logProblem(context, describeUnmet(each, installed[each.id]?.version));
  if (unmet.length === 0 && !isNeeded)
    logSuccess(context, "All dependencies are installed");

  const { configFile, configProblem } = games[manifest.game];
  if (configIsRight) logSuccess(context, `${configFile} is right`);
  else logProblem(context, configProblem);

  if (absent > 0)
    logProblem(
      context,
      `${plural(absent, "addon")} in gsam.json ${absent === 1 ? "isn't" : "aren't"} installed. Install with: gsam install`,
    );
  if (broken.length + unmet.length + absent === 0 && configIsRight)
    context.log(
      "No problems found. If an addon still doesn't work, it may need a new version: gsam update",
    );
}

function describeUnmet(
  { by, id, range }: Unmet,
  current: string | undefined,
): string {
  const needed = range === "*" ? id : `${id} ${range}`;
  return `${by} needs ${needed}, ${current ? `but ${current} is installed` : "which isn't installed"}`;
}

/**
 * Fixes one thing. If that fails, remembers why and returns undefined, because
 * the rest can still be fixed.
 */
type Attempt = <T>(
  goal: string,
  run: () => Promise<T>,
) => Promise<T | undefined>;

const createAttempt =
  (failed: string[]): Attempt =>
  async (goal, run) => {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof GsamError) || error instanceof Cancelled)
        throw error;
      failed.push(`Couldn't ${goal}: ${error.reason}`);
      return undefined;
    }
  };

async function fix(
  context: Context,
  project: Project,
  { broken, unmet, configIsRight }: Problems,
): Promise<void> {
  const failed: string[] = [];
  const attempt = createAttempt(failed);

  // Missing dependencies are a change of their own, so that a problem with them
  // doesn't stop the rest.
  const added = await installUnmet(context, project, unmet, attempt);
  const picks = added?.picks ?? [];

  const change = new Change(context, added?.change ?? project);
  const left = broken
    .map(({ addon }) => addon)
    .filter(
      ({ recipe }) => !picks.some((pick) => pick.recipe.id === recipe.id),
    ); // Those just got another version.
  const repaired = await repair(context, change, left, attempt);
  if (configIsRight && !added && !repaired) throw new SeveralProblems(failed);

  const what = added || failed.length > 0 ? "the other problems" : "it";
  const finished = await attempt(`fix ${what}`, async () => {
    change.commit("Fixing"); // Also corrects the game's config file.
    return true;
  });
  if (!added && !finished) throw new SeveralProblems(failed);
  logFixed(context, failed, picks, added?.change.warnings ?? []);
}

async function installUnmet(
  context: Context,
  project: Project,
  unmet: Unmet[],
  attempt: Attempt,
): Promise<{ change: Change; picks: PickedAddon[] } | undefined> {
  if (unmet.length === 0) return undefined;
  const ids = [...new Set(unmet.map(({ id }) => id))];
  return attempt(`install ${ids.join(", ")}`, async () => {
    const registry = await loadRegistry(context);
    const resolver = new Resolver(project, registry, createLookup(context));
    const { picks } = await resolver.pick(ids);
    checkPicks(context, project, picks);
    if (
      warnAboutVersions(context, project, picks) &&
      !(await context.confirm("Continue?", true))
    )
      throw new GsamError("You chose not to change gsam.json.");
    return { change: await installPicks(context, project, picks), picks };
  });
}

/**
 * Puts back the missing files of each addon. Returns true if that worked for at
 * least one.
 */
async function repair(
  context: Context,
  change: Change,
  broken: Installed[],
  attempt: Attempt,
): Promise<boolean> {
  let repaired = false;
  for (const addon of broken) {
    const done = await attempt(`repair ${addon.recipe.id}`, async () => {
      for (const files of await fetchPackages(context, [addon]))
        change.repair(files);
      return true;
    });
    repaired ||= done === true;
  }
  return repaired;
}

function logFixed(
  context: Context,
  failed: string[],
  installed: PickedAddon[],
  warnings: string[],
): void {
  for (const problem of failed) logProblem(context, problem);
  logSuccess(context, failed.length > 0 ? "Fixed the rest" : "Fixed");
  for (const { recipe, version } of installed)
    context.log(`  Installed ${recipe.id} ${version}`);
  logMessages(context, warnings, installed);
  context.log(RESTART);
}
