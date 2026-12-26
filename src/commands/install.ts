import type { Context } from "../context.ts";
import type { InstalledAddons, Project } from "../data/project.ts";
import { loadRegistry } from "../download/registry.ts";
import {
  findNewUnmet,
  sortByDependencies,
  withPicks,
} from "../resolve/dependencies.ts";
import type { PickedAddon } from "../resolve/resolver.ts";
import { checkPicks, installPicks } from "../server/change.ts";
import { loadProjectForOs } from "../server/load.ts";
import {
  askToContinue,
  logMessages,
  logSuccess,
  logTable,
  logWarning,
  RESTART,
  showByHand,
  warnAboutMissing,
} from "../terminal/messages.ts";
import { GsamError, SeveralProblems } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";

/**
 * `gsam install`: makes the server match its gsam.json, with exactly the
 * versions in it.
 */
export async function install(context: Context): Promise<void> {
  const project = loadProjectForOs(context);
  warnAboutMissing(context, project);
  const { installed } = project;
  const wanted = await findWanted(context, project);
  if (wanted.length === 0) {
    logSuccess(context, "Everything in gsam.json is already installed.");
    return;
  }

  const missing = wanted.filter(({ recipe }) => !installed[recipe.id]);
  const different = wanted.filter(({ recipe }) => installed[recipe.id]);
  if (missing.length > 0) await askToInstall(context, project, missing);
  const { switched, kept } = await askToSwitch(context, installed, different);
  checkPicks(context, project, switched);
  const picks = sortByDependencies([...missing, ...switched]);
  checkDependencies(context, project, picks);

  if (picks.length > 0) {
    const { warnings } = await installPicks(context, project, picks);
    logSuccess(context, `Installed ${plural(picks.length, "addon")}`);
    logMessages(context, warnings, picks);
  }
  for (const text of kept) logWarning(context, text);
  if (picks.length > 0) context.log(RESTART);
}

/**
 * The addons in gsam.json that this server doesn't have, or has in another
 * version. Dependencies first.
 */
async function findWanted(
  context: Context,
  { manifest, installed }: Project,
): Promise<PickedAddon[]> {
  const ids = Object.keys(manifest.addons).filter(
    (id) => installed[id]?.sha256 !== manifest.addons[id]!.sha256,
  );
  if (ids.length === 0) return [];
  const registry = await loadRegistry(context);
  const { recipes, problems } = registry.findAll(manifest.game, ids);
  if (recipes.length === 0) throw new SeveralProblems(problems);
  for (const problem of problems) logWarning(context, problem);
  return sortByDependencies(
    recipes.map((recipe) => ({ recipe, ...manifest.addons[recipe.id]! })),
  );
}

async function askToInstall(
  context: Context,
  project: Project,
  missing: PickedAddon[],
): Promise<void> {
  checkPicks(context, project, missing);
  context.log("Will install:");
  logTable(
    context,
    missing.map(({ recipe, version }) => [recipe.id, version]),
  );
  showByHand(context, project, missing);
  const foreign = missing.filter((pick) => !isFromOwnRepo(pick));
  for (const pick of foreign) warnAboutSource(context, pick);
  await askToContinue(context, foreign.length === 0);
}

async function askToSwitch(
  context: Context,
  installed: InstalledAddons,
  different: PickedAddon[],
): Promise<{ switched: PickedAddon[]; kept: string[] }> {
  const switched: PickedAddon[] = [];
  const kept: string[] = [];
  for (const pick of different) {
    const { id } = pick.recipe;
    const current = installed[id]!.version;
    context.log("\nDifferent version on this server:");
    context.log(
      `  ${id}  ${current} → ${pick.version}${current === pick.version ? " (a different file)" : ""}`,
    );
    if (!isFromOwnRepo(pick)) warnAboutSource(context, pick);
    if (await context.confirm("Switch it?", false)) switched.push(pick);
    else kept.push(`Kept ${id} ${current}`);
  }
  return { switched, kept };
}

/**
 * Stops if an addon would get a version that another one can't use. A missing
 * addon is only a warning. So are two versions from gsam.json: they worked
 * together, but the addon list only knows what the newest ones need.
 */
function checkDependencies(
  context: Context,
  { manifest, installed, byHand }: Project,
  picks: PickedAddon[],
): void {
  const planned = withPicks(installed, picks);
  for (const { by, id, range } of findNewUnmet(installed, planned)) {
    if (byHand.has(id)) continue;
    const version = planned[id]?.version;
    const isWanted = (addon: string) =>
      planned[addon]!.version === manifest.addons[addon]?.version;
    if (version && isWanted(by) && isWanted(id)) {
      logWarning(
        context,
        `The addon list says ${by} needs ${id} ${range}, but gsam.json has ${version}. If ${by} doesn't work: gsam update`,
      );
      continue;
    }
    if (version)
      throw new GsamError(
        `${by} needs ${id} ${range}, but this server would have ${version}. Nothing was changed.`,
      );
    const reason = manifest.addons[id]
      ? "which GSAM can't install."
      : `which isn't in gsam.json. Install it with: gsam add ${id}`;
    logWarning(context, `${by} needs ${id}, ${reason}`);
  }
}

/** The full address, without any "..", and with odd characters escaped. */
const addressOf = ({ url }: PickedAddon): string => new URL(url).href;

const isFromOwnRepo = (pick: PickedAddon): boolean =>
  addressOf(pick)
    .toLowerCase()
    .startsWith(
      `https://github.com/${pick.recipe.source.repo}/releases/download/`.toLowerCase(),
    );

function warnAboutSource(context: Context, pick: PickedAddon): void {
  const { id, source } = pick.recipe;
  logWarning(
    context,
    `${id} comes from ${addressOf(pick)}, which isn't in ${source.repo}. Continue only if you trust it.`,
  );
}
