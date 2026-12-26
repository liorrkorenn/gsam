import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Game, InstalledRecipe, Recipe } from "../data/recipe.ts";
import { cs2 } from "./cs2.ts";
import { fivem } from "./fivem.ts";

/** What the game's config file has to match after a change. */
export type ConfigChange = {
  root: string;
  /** What is in the config file now. */
  text: string;
  /** The addons that are installed after the change, dependencies first. */
  addons: InstalledRecipe[];
  /** IDs of the addons that the change removes. */
  removed: string[];
};

/**
 * Everything GSAM knows about one game. All paths are relative to the server
 * folder.
 */
export type GameModule = {
  id: Game;
  name: string;
  /** Files that must exist for a folder to be this game's server. */
  markers: string[];
  /** Where recipe paths start. Ends with "/". */
  addonRoot: string;
  /** The server file that must mention some addons before they load. */
  configFile: string;
  /** What's wrong when updateConfig would change something. */
  configProblem: string;
  /** Folders of the addons on the server, no matter who installed them. */
  findAddons: (root: string) => string[];
  /** Undefined if the addon in this folder doesn't say its version. */
  readVersion?: (root: string, folder: string) => string | undefined;
  /**
   * Returns the config file's new text, or the same text when nothing has to
   * change.
   */
  updateConfig: (change: ConfigChange) => string;
  /** What the server itself must have for this addon, as sentences. */
  describeNeeds?: (recipe: Recipe) => string[];
};

export const games: Record<Game, GameModule> = { cs2, fivem };

/** The game whose server is in this folder, if there is one. */
export const detectGame = (root: string): GameModule | undefined =>
  Object.values(games).find(({ markers }) =>
    markers.every((path) => existsSync(join(root, path))),
  );
