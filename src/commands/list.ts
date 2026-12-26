import type { Context } from "../context.ts";
import type { Installed, Project } from "../data/project.ts";
import { games } from "../games/index.ts";
import { neededBy, sortByDependencies } from "../resolve/dependencies.ts";
import { loadProject } from "../server/load.ts";
import { logTable, NO_ADDONS, warnAboutMissing } from "../terminal/messages.ts";
import { plural } from "../utils/text.ts";

/** `gsam list`: shows the addons of this server. Works offline. */
export async function list(context: Context): Promise<void> {
  const project = loadProject(context);
  const { manifest, installed } = project;
  const missing = Object.keys(manifest.addons)
    .filter((id) => !installed[id])
    .sort();
  const count = Object.keys(installed).length + missing.length;
  if (count === 0) {
    context.log(NO_ADDONS);
    return;
  }
  context.log(
    `${games[manifest.game].name} server, ${plural(count, "addon")}\n`,
  );
  logTable(context, [
    ...sortByDependencies(Object.values(installed)).map((addon) => [
      addon.recipe.id,
      addon.version,
      describe(project, addon),
    ]),
    ...missing.map((id) => [
      id,
      manifest.addons[id]!.version,
      "not installed, run: gsam install",
    ]),
  ]);
  warnAboutMissing(context, project);
}

/**
 * How an installed addon differs from gsam.json, or else which addons need it.
 */
function describe(
  { manifest, installed }: Project,
  { recipe: { id }, sha256 }: Installed,
): string {
  const wanted = manifest.addons[id];
  if (!wanted) return "not in gsam.json";
  if (wanted.sha256 !== sha256)
    return `gsam.json says ${wanted.version}, run: gsam install`;
  const by = neededBy(installed, id);
  return by.length > 0 ? `needed by ${by.join(", ")}` : "";
}
