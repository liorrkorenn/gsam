import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../context.ts";
import { MANIFEST } from "../data/project.ts";
import { loadRegistry } from "../download/registry.ts";
import { games } from "../games/index.ts";
import { loadProject } from "../server/load.ts";
import { logTable } from "../terminal/messages.ts";

/**
 * `gsam search`: finds addons for this game, or for every game when there is no
 * gsam.json.
 */
export async function search(context: Context, word: string): Promise<void> {
  const project = existsSync(join(context.root, MANIFEST))
    ? loadProject(context)
    : undefined;
  const { recipes } = await loadRegistry(context);
  const matches = recipes
    .filter((recipe) => !project || recipe.game === project.manifest.game)
    .filter(({ id, name, description }) =>
      [id, name, description]
        .join("\n")
        .toLowerCase()
        .includes(word.toLowerCase()),
    )
    .sort((a, b) => a.game.localeCompare(b.game) || a.id.localeCompare(b.id));
  if (matches.length === 0) {
    context.log(
      word ? `No addons match "${word}".` : "There are no addons yet.",
    );
    return;
  }
  logTable(
    context,
    matches.map(({ id, game, description }) => [
      id,
      project ? (project.installed[id] ? "installed" : "") : games[game].name,
      description,
    ]),
  );
  context.log("\nInstall one with: gsam add <name>");
}
