import type { InstalledRecipe } from "../data/recipe.ts";
import { satisfies } from "../utils/version.ts";

/** The addons on a server, now or after a change. */
export type Versions = Record<
  string,
  { recipe: InstalledRecipe; version: string }
>;

/** The addons there will be once `picks` are installed. */
export const withPicks = (
  installed: Versions,
  picks: Versions[string][],
): Versions => ({
  ...installed,
  ...Object.fromEntries(picks.map((pick) => [pick.recipe.id, pick])),
});

export const dependenciesOf = (recipe: InstalledRecipe): [string, string][] =>
  Object.entries(recipe.dependencies);

/** Dependencies first, otherwise alphabetical. */
export function sortByDependencies<T extends { recipe: InstalledRecipe }>(
  items: T[],
): T[] {
  const byId = new Map(items.map((item) => [item.recipe.id, item]));
  const sorted = new Set<T>();
  const visiting = new Set<string>();
  const visit = (id: string): void => {
    const item = byId.get(id);
    if (!item || visiting.has(id)) return;
    visiting.add(id);
    for (const [dependency] of dependenciesOf(item.recipe).sort())
      visit(dependency);
    sorted.add(item);
  };
  for (const id of [...byId.keys()].sort()) visit(id);
  return [...sorted];
}

/** IDs of installed addons that depend directly on `id`. */
export const neededBy = (installed: Versions, id: string): string[] =>
  Object.keys(installed)
    .filter((other) => Object.hasOwn(installed[other]!.recipe.dependencies, id))
    .sort();

/**
 * The `candidates` that no addon needs, and the dependencies that only those
 * need.
 */
export function findUnused(
  installed: Versions,
  candidates: string[],
): string[] {
  const unused: string[] = [];
  const left = { ...installed };
  const queue = [...candidates];
  for (const id of queue) {
    if (!left[id] || neededBy(left, id).length > 0) continue;
    queue.push(...Object.keys(left[id].recipe.dependencies));
    delete left[id];
    unused.push(id);
  }
  return unused;
}

/** The addon `by` needs `id` in a version from `range`, and doesn't get it. */
export type Unmet = { by: string; id: string; range: string };

/**
 * The dependencies of `recipe` that are missing or in a version that doesn't
 * fit.
 */
export const findUnmetBy = (
  recipe: InstalledRecipe,
  installed: Versions,
): Unmet[] =>
  dependenciesOf(recipe)
    .filter(
      ([id, range]) =>
        !installed[id] || !satisfies(installed[id].version, range),
    )
    .map(([id, range]) => ({ by: recipe.id, id, range }));

export const findUnmet = (installed: Versions): Unmet[] =>
  Object.values(installed).flatMap(({ recipe }) =>
    findUnmetBy(recipe, installed),
  );

/**
 * Unmet dependencies that `after` has and `before` doesn't. Older problems are
 * for gsam doctor.
 */
export function findNewUnmet(before: Versions, after: Versions): Unmet[] {
  const known = new Set(findUnmet(before).map(({ by, id }) => `${by} ${id}`));
  return findUnmet(after).filter(({ by, id }) => !known.has(`${by} ${id}`));
}
