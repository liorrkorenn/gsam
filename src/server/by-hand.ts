// Addons on the server that GSAM didn't install. It uses them when another addon
// needs them, and never changes them.
import { basename } from "node:path";
import type { InstalledAddons, Project } from "../data/project.ts";
import type { Game, InstalledRecipe } from "../data/recipe.ts";
import { games } from "../games/index.ts";
import { UnavailableError } from "../utils/errors.ts";

/** What the addon's folders are called on a server, in lowercase like an ID. */
const namesOf = ({ id, ensure = [id] }: InstalledRecipe): string[] =>
  ensure.map((name) => name.toLowerCase());

/** The folder of each addon by its name, in lowercase like an ID. */
export function findByHand(
  root: string,
  game: Game,
  installed: InstalledAddons,
): Map<string, string> {
  const found = new Map(
    games[game]
      .findAddons(root)
      .map((folder) => [basename(folder).toLowerCase(), folder]),
  );
  for (const { recipe } of Object.values(installed))
    for (const name of namesOf(recipe)) found.delete(name);
  return found;
}

/** Stops if the admin already has this addon, or a part of it. */
export function requireNotByHand(
  { byHand }: Project,
  recipe: InstalledRecipe,
): void {
  const folders = namesOf(recipe).flatMap((name) => byHand.get(name) ?? []);
  if (folders.length === 0) return;
  const shown = folders.map((folder) => `  ${folder}`).join("\n");
  throw new UnavailableError(
    recipe.id,
    `These folders are already there, and GSAM didn't install them:\n${shown}`,
    `Nothing was changed. To let GSAM manage ${recipe.id}, move them out of the server first.`,
  );
}
