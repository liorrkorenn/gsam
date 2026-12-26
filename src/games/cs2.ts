import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { GsamError } from "../utils/errors.ts";
import type { GameModule } from "./index.ts";

const ADDON_ROOT = "game/csgo/";
const CONFIG_FILE = `${ADDON_ROOT}gameinfo.gi`;
const METAMOD_LINE =
  /^[ \t]*Game[ \t]+"?csgo\/addons\/metamod"?[ \t]*(?:\/\/.*)?\r?\n/gm;
/** Metamod's line must come after this one and before "Game csgo". */
const LOW_VIOLENCE_LINE =
  /^([ \t]*)Game_LowViolence[ \t]+"?csgo_lv"?.*?(\r?\n)/m;
const GAME_LINE = /^([ \t]*)Game[ \t]+"?csgo"?[ \t]*(?:\/\/.*?)?(\r?\n)/m;

/**
 * The addons directly inside this folder. A folder with only configs or data is
 * left over from an addon that is gone.
 */
function findIn(root: string, folder: string): string[] {
  if (!existsSync(join(root, folder))) return [];
  return readdirSync(join(root, folder), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${folder}/${entry.name}`)
    .filter((path) =>
      readdirSync(join(root, path)).some(
        (name) => name === "bin" || name.endsWith(".dll"),
      ),
    );
}

export const cs2: GameModule = {
  id: "cs2",
  name: "CS2",
  markers: [CONFIG_FILE],
  addonRoot: ADDON_ROOT,
  configFile: CONFIG_FILE,
  configProblem:
    "gameinfo.gi is missing the Metamod line, or has it in the wrong place, so no addons will load",

  findAddons(root) {
    const addons = `${ADDON_ROOT}addons`;
    const plugins = `${addons}/counterstrikesharp/plugins`;
    return [...findIn(root, addons), ...findIn(root, plugins)].filter(
      (path) => path !== `${plugins}/disabled`,
    );
  },

  updateConfig({ text, addons, removed }) {
    if (!addons.some(({ id }) => id === "metamod")) {
      return removed.includes("metamod")
        ? text.replace(METAMOD_LINE, "")
        : text;
    }
    if (hasWorkingLine(text)) return text;
    // A line in the wrong place has no effect, so move it.
    return addLine(text.replace(METAMOD_LINE, ""));
  },
};

function hasWorkingLine(text: string): boolean {
  const metamod = text.search(METAMOD_LINE);
  const game = text.search(GAME_LINE);
  return metamod !== -1 && (game === -1 || metamod < game);
}

function addLine(text: string): string {
  const line = (indent: string, end: string) =>
    `${indent}Game\tcsgo/addons/metamod${end}`;
  const game = text.search(GAME_LINE);
  const lowViolence = text.search(LOW_VIOLENCE_LINE);
  if (lowViolence !== -1 && (game === -1 || lowViolence < game)) {
    return text.replace(
      LOW_VIOLENCE_LINE,
      (match, indent, end) => match + line(indent, end),
    );
  }
  if (game !== -1)
    return text.replace(
      GAME_LINE,
      (match, indent, end) => line(indent, end) + match,
    );
  throw new GsamError(
    "GSAM doesn't recognize this gameinfo.gi, so it can't add the Metamod line.",
  );
}
