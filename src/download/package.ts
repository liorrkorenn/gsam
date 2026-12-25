import type { Context } from "../context.ts";
import type { Locked } from "../data/project.ts";
import type { InstalledRecipe, Os } from "../data/recipe.ts";
import { games } from "../games/index.ts";
import type { PickedAddon } from "../resolve/resolver.ts";
import { UnavailableError } from "../utils/errors.ts";
import { isSafePath } from "../utils/paths.ts";
import { type PackageFiles, readArchive } from "./archive.ts";
import { type Downloads, downloadAll } from "./download.ts";

/** An addon that was just picked, or an installed one to download again. */
type Wanted = Omit<PickedAddon, "recipe"> & { recipe: InstalledRecipe };

/** A downloaded and checked addon. File paths start in the server folder. */
export type Package = Locked & {
  recipe: InstalledRecipe;
  files: PackageFiles;
};

/** Pass the same `finished` again to not download the same files twice. */
export async function fetchPackages(
  context: Context,
  addons: Wanted[],
  finished: Downloads = new Map(),
): Promise<Package[]> {
  const downloads = await downloadAll(
    context,
    addons.map(({ recipe, url, sha256 }) => ({ id: recipe.id, url, sha256 })),
    finished,
  );
  return Promise.all(
    addons.map(async ({ recipe, version, url }, i) => {
      const { data, sha256 } = downloads[i]!;
      const fileName = new URL(url).pathname.split("/").at(-1)!;
      const archive = await readArchive(recipe.id, fileName, data);
      const files = mapFiles(recipe, archive, context.os);
      return { recipe, version, url, sha256, files };
    }),
  );
}

/**
 * Applies the recipe's install steps, leaving out empty folders. Returns paths
 * from the server folder.
 */
function mapFiles(
  recipe: InstalledRecipe,
  archive: PackageFiles,
  os: Os,
): PackageFiles {
  const { addonRoot } = games[recipe.game];
  const result: PackageFiles = new Map();
  for (const step of recipe.install) {
    const from = step.from === "./" ? "" : step.from;
    const names = [...archive.keys()].filter(
      (name) => name.startsWith(from) && !name.endsWith("/"),
    );
    if (names.length === 0)
      throw new UnavailableError(
        recipe.id,
        `This ${recipe.id} release has no files in "${step.from}". Its recipe needs an update.`,
      );
    for (const name of names) {
      const target = step.to + name.slice(from.length);
      requireUsable(recipe.id, name, target, os);
      result.set(addonRoot + target, archive.get(name)!);
    }
  }
  return result;
}

function requireUsable(id: string, name: string, target: string, os: Os): void {
  if (!isSafePath(target))
    throw new UnavailableError(id, `${id} contains an unsafe path: ${name}`);
  if (os === "windows" && /[<>"|?*\p{Cc}]/u.test(target))
    throw new UnavailableError(
      id,
      `${id} has a file that Windows can't create: ${name}`,
    );
}
