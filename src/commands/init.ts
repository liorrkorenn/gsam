import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../context.ts";
import { MANIFEST, type Manifest, toJson } from "../data/project.ts";
import { type GameModule, games } from "../games/index.ts";
import { logSuccess, logWarning } from "../terminal/messages.ts";
import { GsamError } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";

const SHOWN = 10;

/**
 * `gsam init`: finds out which game this is, and creates gsam.json. Changes no
 * server files.
 */
export async function init(context: Context): Promise<void> {
  const { root, os } = context;
  if (existsSync(join(root, MANIFEST)))
    throw new GsamError("GSAM is already set up here.");
  const game = findGame(root);
  logSuccess(context, `Found a ${game.name} server`);
  showAddons(context, game.findAddons(root));

  const manifest: Manifest = { game: game.id, os, addons: {} };
  writeFileSync(join(root, MANIFEST), toJson(manifest), { flag: "wx" });
  logSuccess(context, `Created ${MANIFEST}`);
  context.log(
    "\nFind addons with: gsam search\nInstall one with: gsam add <name>",
  );
}

function findGame(root: string): GameModule {
  const all = Object.values(games);
  const game = all.find(({ markers }) =>
    markers.every((path) => existsSync(join(root, path))),
  );
  if (game) return game;
  const names = all.map(({ name }) => name).join(" or ");
  const folders = all.map(
    ({ name, markers }) =>
      `  ${name}: the folder that contains ${markers.join(" and ")}`,
  );
  throw new GsamError(
    `There is no ${names} server here. Run this in your server's main folder:\n${folders.join("\n")}`,
  );
}

function showAddons(context: Context, found: string[]): void {
  if (found.length === 0) return;
  const more = found.length > SHOWN ? ` and ${found.length - SHOWN} more` : "";
  logWarning(
    context,
    `Found ${plural(found.length, "addon")} GSAM didn't install: ${found.slice(0, SHOWN).join(", ")}${more}`,
  );
  context.log("  They won't be changed.");
}
