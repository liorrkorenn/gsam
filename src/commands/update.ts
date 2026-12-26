import type { Context } from "../context.ts";
import {
  FORMAT,
  type InstalledAddons,
  type Previous,
  type Project,
} from "../data/project.ts";
import type { Downloads } from "../download/download.ts";
import { createLookup } from "../download/github.ts";
import { fetchPackages } from "../download/package.ts";
import { loadRegistry, type Registry } from "../download/registry.ts";
import { type PickedAddon, Resolver } from "../resolve/resolver.ts";
import { Change, checkPicks } from "../server/change.ts";
import { loadProjectForOs } from "../server/load.ts";
import { readConfigs } from "../server/ownership.ts";
import {
  askToContinue,
  logMessages,
  logSuccess,
  logTable,
  logWarning,
  NO_ADDONS,
  RESTART,
  showByHand,
  warnAboutMissing,
  warnAboutVersions,
} from "../terminal/messages.ts";
import { GsamError, UnavailableError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";

/** `gsam update`: updates every addon, or only the one with this `id`. */
export async function update(context: Context, id: string): Promise<void> {
  const project = loadProjectForOs(context);
  warnAboutMissing(context, project);
  const { installed } = project;
  if (id && !Object.hasOwn(installed, id))
    throw new GsamError(
      `"${id}" isn't installed. Install it with: gsam add ${id}`,
    );
  if (Object.keys(installed).length === 0) {
    context.log(NO_ADDONS);
    return;
  }

  const registry = await loadRegistry(context);
  const targets = findTargets(context, registry, project, id);
  const resolver = new Resolver(project, registry, createLookup(context));
  const warn = warnOnce(context);
  const ask = askOnce(context, project);
  const finished: Downloads = new Map();
  const skipping = id ? withoutSkipping : skipUnavailable(resolver, warn);
  // Some problems only show after downloading. Then this chooses again from all
  // others, because one that was skipped before can fit now.
  await skipping(targets, async (working) => {
    const { left, picks, notes } = await skipping(working, async (left) => {
      const plan = await resolver.pick(left);
      checkPicks(context, project, plan.picks);
      return { left, ...plan };
    });
    for (const note of notes) warn(note);
    if (picks.length === 0) {
      const all = left.length === Object.keys(installed).length;
      const what = id || (all ? "Everything" : "Everything else");
      logSuccess(context, `${what} is up to date.`);
      return;
    }
    await ask(picks);
    await applyUpdate(context, project, picks, finished);
  });
}

/**
 * The addon with this `id`, or else every installed one that is still in the
 * addon list.
 */
function findTargets(
  context: Context,
  registry: Registry,
  { manifest, installed }: Project,
  id: string,
): string[] {
  const ids = id ? [id] : Object.keys(installed);
  const { recipes, problems } = registry.findAll(manifest.game, ids);
  if (id && problems[0]) throw new GsamError(problems[0]);
  for (const problem of problems) logWarning(context, problem);
  return recipes.map((recipe) => recipe.id);
}

type Skipping = <T>(
  targets: string[],
  attempt: (left: string[]) => Promise<T>,
) => Promise<T>;

const withoutSkipping: Skipping = (targets, attempt) => attempt(targets);

/**
 * Tries again without the targets that turn out to be unavailable, until it
 * works for the rest.
 */
const skipUnavailable =
  (resolver: Resolver, warn: (text: string) => void): Skipping =>
  async (targets, attempt) => {
    for (let left = targets; ; ) {
      try {
        return await attempt(left);
      } catch (error) {
        if (!(error instanceof UnavailableError)) throw error;
        const blamed = await resolver.findBlamed(left, error.id);
        if (blamed.length === 0) throw error;
        for (const target of blamed) warn(`Skipped ${target}: ${error.reason}`);
        left = left.filter((target) => !blamed.includes(target));
      }
    }
  };

/** Shows each warning only the first time. */
function warnOnce(context: Context): (text: string) => void {
  const said = new Set<string>();
  return (text) => {
    if (!said.has(text)) logWarning(context, text);
    said.add(text);
  };
}

/** Asks again only when there is something new in the plan. */
function askOnce(
  context: Context,
  project: Project,
): (picks: PickedAddon[]) => Promise<void> {
  let agreed: string[] = [];
  return async (picks) => {
    const plan = picks.map(({ recipe, version }) => `${recipe.id} ${version}`);
    if (plan.every((step) => agreed.includes(step))) return;
    await askToUpdate(context, project, picks);
    agreed = plan;
  };
}

async function askToUpdate(
  context: Context,
  project: Project,
  picks: PickedAddon[],
): Promise<void> {
  context.log("Will update:");
  logTable(
    context,
    picks.map(({ recipe, version }) => {
      const current = project.installed[recipe.id]?.version;
      return [
        recipe.id,
        current ? `${current} → ${version}` : `${version} (new)`,
      ];
    }),
  );
  showByHand(context, project, picks);
  warnAboutVersions(context, project, picks);
  await askToContinue(context);
}

async function applyUpdate(
  context: Context,
  project: Project,
  picks: PickedAddon[],
  finished: Downloads,
): Promise<void> {
  const { installed } = project;
  const packages = await fetchPackages(context, picks, finished);
  const previous = capturePrevious(context, installed, picks);
  const change = new Change(context, project);
  for (const addon of packages) change.put(addon);
  change.setPrevious(previous);
  change.commit("Updating");

  logSuccess(context, `Updated ${plural(picks.length, "addon")}`);
  const added = picks.filter(({ recipe }) => !installed[recipe.id]);
  logMessages(context, change.warnings, added);
  context.log(`${RESTART}\n  If something broke: gsam rollback`);
}

/** What `gsam rollback` needs to undo this update. */
function capturePrevious(
  context: Context,
  installed: InstalledAddons,
  picks: PickedAddon[],
): Previous {
  const previous: Previous = {
    format: FORMAT,
    addons: {},
    updatedTo: {},
    configs: {},
  };
  for (const {
    recipe: { id },
    version,
  } of picks) {
    previous.updatedTo[id] = version;
    const old = installed[id];
    if (!old) continue; // A new dependency.
    previous.addons[id] = old;
    previous.configs[id] = readConfigs(context, installed, old.recipe);
  }
  return previous;
}
