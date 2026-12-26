// Which files on the server belong to which addon, and which of them are the
// admin's to change.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../context.ts";
import type { Configs, Installed, InstalledAddons } from "../data/project.ts";
import type { InstalledRecipe, Os } from "../data/recipe.ts";
import { games } from "../games/index.ts";
import { walk } from "../utils/files.ts";
import { isSafePath, matchesAny } from "../utils/paths.ts";

/**
 * The end of the names of the copies GSAM saves beside an edited config, such
 * as "x.cfg.new2".
 */
const COPY = /\.(new|old)\d*$/;

/** Windows sees names that differ only in case as the same file. */
export const toKey = (os: Os, path: string): string =>
  os === "windows" ? path.toLowerCase() : path;

/**
 * A path from the game's addon folder, as recipes write them. All other paths
 * start in the server folder. It has its own type, because a glob would
 * silently match nothing when it gets the wrong kind.
 */
type RecipePath = string & { readonly startsIn: "addon folder" };

function toRecipePath({ game }: InstalledRecipe, path: string): RecipePath {
  const { addonRoot } = games[game];
  if (!path.startsWith(addonRoot))
    throw new Error(`${path} isn't in ${addonRoot}`);
  return path.slice(addonRoot.length) as RecipePath;
}

/** The same for a copy that GSAM made as for the config it's a copy of. */
const toOriginal = (path: RecipePath): RecipePath =>
  path.replace(COPY, "") as RecipePath;

const matches = (path: RecipePath, globs: string[]): boolean =>
  matchesAny(path, globs);

const ownGlobs = ({ config, data }: InstalledRecipe): string[] => [
  ...config,
  ...data,
];

const othersThan = (
  installed: InstalledAddons,
  { id }: InstalledRecipe,
): Installed[] =>
  Object.values(installed).filter(({ recipe }) => recipe.id !== id);

const toKeys = (
  context: Context,
  records: (Record<string, string> | undefined)[],
): Set<string> =>
  new Set(
    records
      .flatMap((record) => Object.keys(record ?? {}))
      .map((path) => toKey(context.os, path)),
  );

export const isConfig = (recipe: InstalledRecipe, path: string): boolean =>
  matches(toRecipePath(recipe, path), recipe.config);
export const isData = (recipe: InstalledRecipe, path: string): boolean =>
  matches(toRecipePath(recipe, path), recipe.data);
/** Configs and data are the admin's to change and delete. */
export const isOwn = (recipe: InstalledRecipe, path: string): boolean =>
  isConfig(recipe, path) || isData(recipe, path);

/**
 * Files that were once configs or data stay protected, even if a later recipe
 * doesn't list them.
 */
export const keepProtected = (
  recipe: InstalledRecipe,
  old: InstalledRecipe,
): InstalledRecipe => ({
  ...recipe,
  config: [...new Set([...recipe.config, ...old.config])],
  data: [...new Set([...recipe.data, ...old.data])],
});

/**
 * Files on the server that match the addon's globs, including the copies GSAM
 * made.
 */
function findMatching(
  context: Context,
  installed: InstalledAddons,
  recipe: InstalledRecipe,
  globs: string[],
): string[] {
  // Start in each glob's last folder without wildcards, so only that part of
  // the server is read.
  const folders = globs.map(
    (glob) =>
      games[recipe.game].addonRoot + (/^(?:[^*?]*\/)?/.exec(glob)?.[0] ?? ""),
  );
  const taken = toKeys(
    context,
    othersThan(installed, recipe).map(({ files }) => files),
  );
  return [...new Set(folders.flatMap((folder) => walk(context.root, folder)))]
    .filter((path) => matches(toOriginal(toRecipePath(recipe, path)), globs))
    .filter((path) => !taken.has(toKey(context.os, path)))
    .sort();
}

/**
 * The addon's configs and data, without the ones that belong at least as much
 * to another addon.
 */
export function findDeletable(
  context: Context,
  installed: InstalledAddons,
  recipe: InstalledRecipe,
): string[] {
  const others = othersThan(installed, recipe);
  return findMatching(context, installed, recipe, ownGlobs(recipe)).filter(
    (path) => {
      const original = toOriginal(toRecipePath(recipe, path));
      return others.every(
        (other) =>
          closeness(original, other.recipe) < closeness(original, recipe),
      );
    },
  );
}

/**
 * How exactly the addon's globs name this file: the most characters before a
 * wildcard, or -1 if none match.
 */
function closeness(path: RecipePath, recipe: InstalledRecipe): number {
  const matching = ownGlobs(recipe).filter((glob) => matches(path, [glob]));
  return Math.max(-1, ...matching.map((glob) => glob.split(/[*?]/)[0]!.length));
}

/** The addon's config files as they are now, for `gsam rollback`. */
export function readConfigs(
  context: Context,
  installed: InstalledAddons,
  recipe: InstalledRecipe,
): Configs {
  const copies = toKeys(
    context,
    Object.values(installed).map((addon) => addon.copies),
  );
  const paths = findMatching(context, installed, recipe, recipe.config)
    .filter((path) => !copies.has(toKey(context.os, path)))
    // Linux allows names that GSAM can't save, such as "a:b".
    .filter(isSafePath);
  return Object.fromEntries(
    paths.map((path) => {
      const file = join(context.root, path);
      return [
        path,
        {
          content: readFileSync(file).toString("base64"),
          mode: statSync(file).mode & 0o777,
        },
      ];
    }),
  );
}

/**
 * True if nothing is left of an installed addon, except maybe some configs and
 * data. Then the admin didn't delete the others on purpose.
 */
export function isGone(
  { root }: Context,
  { recipe, files }: Installed,
): boolean {
  const normal = Object.keys(files).filter((path) => !isOwn(recipe, path));
  return (
    normal.length > 0 && !normal.some((path) => existsSync(join(root, path)))
  );
}

/** Files to put back. Leaves out configs and data that the admin deleted. */
export function findMissing(context: Context, addon: Installed): string[] {
  const all = isGone(context, addon);
  return Object.keys(addon.files).filter(
    (path) =>
      (all || !isOwn(addon.recipe, path)) &&
      !existsSync(join(context.root, path)),
  );
}
