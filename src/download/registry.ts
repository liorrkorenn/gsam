import { readFile } from "node:fs/promises";
import type { Context } from "../context.ts";
import { type Game, Recipe } from "../data/recipe.ts";
import { games } from "../games/index.ts";
import { GsamError, UnavailableError } from "../utils/errors.ts";
import { isSimilar, parseJson } from "../utils/text.ts";
import { fetchText } from "./download.ts";

/** The addon list. */
export class Registry {
  readonly recipes: Recipe[] = [];
  /** Recipes this version of GSAM can't read. */
  readonly #unreadable = new Set<string>();

  constructor(entries: unknown[]) {
    for (const entry of entries) {
      const result = Recipe.safeParse(entry);
      if (result.success) this.recipes.push(result.data);
      else {
        const { game, id } = (entry ?? {}) as { game?: unknown; id?: unknown };
        this.#unreadable.add(`${game}/${id}`);
      }
    }
  }

  find(game: Game, id: string): Recipe | undefined {
    return this.recipes.find(
      (recipe) => recipe.game === game && recipe.id === id,
    );
  }

  /**
   * Finds addons that used to be in the list. `problems` says why the others
   * can't be found.
   */
  findAll(
    game: Game,
    ids: string[],
  ): { recipes: Recipe[]; problems: string[] } {
    const recipes = ids.flatMap((id) => this.find(game, id) ?? []);
    const problems = ids
      .filter((id) => !this.find(game, id))
      .map((id) => this.#explainMissing(game, id));
    return { recipes, problems };
  }

  #explainMissing = (game: Game, id: string): string =>
    this.#unreadable.has(`${game}/${id}`)
      ? `${id} needs a newer version of GSAM. Run: npm update -g gsam`
      : `${id} is no longer in the addon list, so GSAM can't install or update it.`;

  /**
   * `neededBy` is the addon that depends on this one, for the message when it
   * can't be found.
   */
  get(game: Game, id: string, neededBy?: string): Recipe {
    const recipe = this.find(game, id);
    if (recipe) return recipe;
    if (this.#unreadable.has(`${game}/${id}`)) {
      const start = neededBy ? `${neededBy} needs ${id}, and ` : "";
      throw new UnavailableError(id, start + this.#explainMissing(game, id));
    }
    if (neededBy)
      throw new UnavailableError(
        id,
        `${neededBy} needs ${id}, which isn't in the addon list.`,
      );
    const foreign = this.recipes.find((other) => other.id === id);
    if (foreign)
      throw new UnavailableError(
        id,
        `${id} is for ${games[foreign.game].name}, and this is a ${games[game].name} server.`,
      );
    const similar = this.recipes
      .filter(
        (other) => other.game === game && isSimilar(id.toLowerCase(), other.id),
      )
      .map((other) => other.id);
    const hint =
      similar.length > 0
        ? `Did you mean: ${similar.join(", ")}?`
        : "Find addons with: gsam search";
    throw new UnavailableError(id, `There is no addon named "${id}". ${hint}`);
  }
}

/**
 * Gets the addon list from the internet, or from a local file for development.
 */
export async function loadRegistry(context: Context): Promise<Registry> {
  const location = context.registry;
  const text = /^https?:\/\//.test(location)
    ? await fetchText(context, location)
    : await readLocal(location);
  const index = parseJson(text);
  if (!Array.isArray(index))
    throw new GsamError(`The addon list at ${location} is damaged.`);
  return new Registry(index);
}

async function readLocal(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new GsamError(
      `Couldn't read the addon list at ${path}. (${(error as Error).message})`,
    );
  }
}
