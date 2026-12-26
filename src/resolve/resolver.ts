import type { Project } from "../data/project.ts";
import type { Game, InstalledRecipe, Recipe } from "../data/recipe.ts";
import { UnavailableError } from "../utils/errors.ts";
import { compareVersions, satisfies } from "../utils/version.ts";
import { findUnmetBy, sortByDependencies } from "./dependencies.ts";

/** One addon at one version, ready to download. */
export type PickedAddon = {
  recipe: Recipe;
  version: string;
  url: string;
  sha256: string | undefined;
};

/**
 * A version that could be installed. It's `ambiguous` when the recipe matches
 * more than one of its files.
 */
export type Candidate = Omit<PickedAddon, "recipe"> & { ambiguous: boolean };

/**
 * Finds the versions of an addon that work on this server. Newest first, and
 * never empty.
 */
export type Lookup = (recipe: Recipe) => Promise<Candidate[]>;

/** Where recipes come from. */
type Recipes = {
  find: (game: Game, id: string) => Recipe | undefined;
  /**
   * Throws if there is no such recipe. `neededBy` is the addon that depends on
   * it, for the message.
   */
  get: (game: Game, id: string, neededBy?: string) => Recipe;
};

type Requirement = { by: string; range: string };

/**
 * `pick` is undefined when the addon is already new enough. `note` says why it
 * doesn't get the newest version.
 */
type Decision = {
  id: string;
  pick: PickedAddon | undefined;
  note: string | undefined;
};

/** Picks addon versions that work together on one server. */
export class Resolver {
  readonly #project: Project;
  readonly #recipes: Recipes;
  readonly #lookup: Lookup;

  constructor(project: Project, recipes: Recipes, lookup: Lookup) {
    this.#project = project;
    this.#recipes = recipes;
    this.#lookup = lookup;
  }

  /**
   * Picks the newest versions of `targets`, plus any dependency that is missing
   * or doesn't fit. Each recipe has one dependency list for all its versions,
   * so requirements never depend on the picks.
   */
  async pick(
    targets: string[],
  ): Promise<{ picks: PickedAddon[]; notes: string[] }> {
    const notes: string[] = [];
    for (let left = await this.#findOutdated(targets); ; ) {
      const decisions = await this.#decide(left);
      const staying = decisions.filter(({ pick }) => !pick);
      const final = staying.length === 0;
      notes.push(
        ...(final ? decisions : staying).flatMap(({ note }) => note ?? []),
      );
      if (final) {
        const picks = decisions.flatMap(({ pick }) => pick ?? []);
        return { picks: sortByDependencies(picks), notes };
      }
      // An addon that keeps its version also keeps its installed recipe, so
      // choose again without it.
      left = left.filter((target) => !staying.some(({ id }) => id === target));
    }
  }

  /** The targets to skip when `id` can't be installed. */
  async findBlamed(targets: string[], id: string): Promise<string[]> {
    if (targets.includes(id)) return [id];
    const outdated = await this.#findOutdated(targets);
    return outdated.filter((target) => this.#findChanging([target]).has(id));
  }

  /**
   * Leaves out installed targets that have nothing newer. What their newest
   * version needs doesn't matter then, and can't be a problem.
   */
  async #findOutdated(targets: string[]): Promise<string[]> {
    const { manifest, installed } = this.#project;
    const isOutdated = async (id: string): Promise<boolean> => {
      const current = installed[id]?.version;
      if (!current || !fits(current, this.#findRequirements(id, new Map())))
        return true;
      const recipe = this.#recipes.get(manifest.game, id);
      const [newest] = await this.#lookup(recipe);
      return compareVersions(newest!.version, current) > 0;
    };
    const outdated = await Promise.all(targets.map(isOutdated));
    return targets.filter((_, i) => outdated[i]);
  }

  async #decide(targets: string[]): Promise<Decision[]> {
    const { game } = this.#project.manifest;
    const recipes = [...this.#findChanging(targets)].map(([id, neededBy]) =>
      this.#recipes.get(game, id, neededBy),
    );
    const changing = new Map(recipes.map((recipe) => [recipe.id, recipe]));
    const candidates = await Promise.all(recipes.map(this.#lookup));
    return recipes.map((recipe, i) =>
      this.#decideOne(recipe, candidates[i]!, changing),
    );
  }

  /**
   * The IDs of `targets`, and of every dependency that is missing or doesn't
   * fit, with an addon that needs it. Leaves out the ones the admin installed.
   */
  #findChanging(targets: string[]): Map<string, string | undefined> {
    const { manifest, installed, byHand } = this.#project;
    const changing = new Map<string, string | undefined>(
      targets.map((id) => [id, undefined]),
    );
    // This also visits the IDs it adds.
    for (const id of changing.keys()) {
      const recipe = this.#recipes.find(manifest.game, id);
      if (!recipe) continue;
      for (const needed of findUnmetBy(recipe, installed))
        if (!changing.has(needed.id) && !byHand.has(needed.id))
          changing.set(needed.id, id);
    }
    return changing;
  }

  #decideOne(
    recipe: Recipe,
    versions: Candidate[],
    changing: Map<string, Recipe>,
  ): Decision {
    const { id } = recipe;
    const current = this.#project.installed[id]?.version;
    const requirements = this.#findRequirements(id, changing);
    const best = versions.find(({ version }) => fits(version, requirements));
    const note = explainOlder(id, versions[0]!.version, requirements);
    if (
      current &&
      fits(current, requirements) &&
      (!best || compareVersions(best.version, current) <= 0)
    )
      return { id, pick: undefined, note };
    if (!best)
      throw new UnavailableError(
        findCulprit(requirements, versions, changing, current) ?? id,
        `No version of ${id} fits: ${listRequirements(requirements)}.`,
      );
    const { ambiguous, ...file } = best;
    if (ambiguous)
      throw new UnavailableError(
        id,
        `The ${id} recipe matches more than one file in version ${best.version}.`,
      );
    return { id, pick: { recipe, ...file }, note };
  }

  /** What the installed and changing addons need `id` to be. */
  #findRequirements(id: string, changing: Map<string, Recipe>): Requirement[] {
    const { manifest, installed } = this.#project;
    const current = installed[id]?.version;
    const requirements: Requirement[] = [];
    for (const by of new Set([...Object.keys(installed), ...changing.keys()])) {
      const recipe: InstalledRecipe = changing.get(by) ?? installed[by]!.recipe;
      const range = recipe.dependencies[id];
      if (range) requirements.push({ by, range });
      // An addon that stays keeps its installed recipe, but the list can know
      // by now which versions break it.
      const listed = this.#recipes.find(manifest.game, by)?.dependencies[id];
      if (listed && listed !== range && current && satisfies(current, listed))
        requirements.push({ by, range: listed });
    }
    return requirements;
  }
}

const fits = (version: string, requirements: Requirement[]): boolean =>
  requirements.every(({ range }) => satisfies(version, range));

const listRequirements = (requirements: Requirement[]): string =>
  requirements.map(({ by, range }) => `${by} needs ${range}`).join(", ");

/** Says which addons keep `id` from getting its newest version, if any do. */
function explainOlder(
  id: string,
  newest: string,
  requirements: Requirement[],
): string | undefined {
  const limits = requirements.filter(({ range }) => !satisfies(newest, range));
  if (limits.length === 0) return undefined;
  return `${id} ${newest} is out, but ${listRequirements(limits)}`;
}

/**
 * The addon that keeps another one from having a version that fits, if one of
 * the changing addons does.
 */
function findCulprit(
  requirements: Requirement[],
  versions: Candidate[],
  changing: Map<string, Recipe>,
  current: string | undefined,
): string | undefined {
  // Without these, nothing has to change.
  const asking = requirements.filter(
    ({ by, range }) =>
      changing.has(by) && !(current && satisfies(current, range)),
  );
  const culprit = asking.find((one) => {
    const others = requirements.filter(({ by }) => by !== one.by);
    return versions.some(({ version }) => fits(version, others));
  });
  return (culprit ?? asking[0])?.by;
}
