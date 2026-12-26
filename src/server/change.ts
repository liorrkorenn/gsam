import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Context } from "../context.ts";
import {
  type Configs,
  FORMAT,
  INSTALLED,
  type InstalledAddons,
  type InstalledFile,
  MANIFEST,
  type Manifest,
  PREVIOUS,
  type Previous,
  type Project,
  toJson,
} from "../data/project.ts";
import type { InstalledRecipe } from "../data/recipe.ts";
import { fetchPackages, type Package } from "../download/package.ts";
import { games } from "../games/index.ts";
import {
  sortByDependencies,
  type Versions,
  withPicks,
} from "../resolve/dependencies.ts";
import type { PickedAddon } from "../resolve/resolver.ts";
import { Transaction } from "../transaction/transaction.ts";
import { GsamError, UnavailableError } from "../utils/errors.ts";
import { isFile, walk } from "../utils/files.ts";
import { requireNotByHand } from "./by-hand.ts";
import { findMissing, isOwn, toKey } from "./ownership.ts";
import { type Draft, Replacement } from "./replacement.ts";

/**
 * Downloads and installs addons in one change. `picks` come dependencies first.
 */
export async function installPicks(
  context: Context,
  project: Project,
  picks: PickedAddon[],
): Promise<Change> {
  const change = new Change(context, project);
  for (const addon of await fetchPackages(context, picks)) change.put(addon);
  change.commit("Installing");
  return change;
}

/**
 * Finds what would stop these addons from being installed, as far as that shows
 * without downloading them.
 */
export function checkPicks(
  context: Context,
  project: Project,
  picks: Versions[string][],
): void {
  for (const { recipe } of picks) requireNotByHand(project, recipe);
  const planned = withPicks(project.installed, picks);
  checkGameConfig(context, project.manifest, planned);
}

/** One all-or-nothing change to the server, gsam.json and .gsam/. */
export class Change {
  readonly manifest: Manifest;
  readonly installed: InstalledAddons;
  readonly byHand: Project["byHand"];
  readonly #before: Project;
  readonly #draft: Draft;
  readonly #removed: string[] = [];

  constructor(context: Context, project: Project) {
    this.manifest = structuredClone(project.manifest);
    this.installed = { ...project.installed };
    this.byHand = project.byHand;
    this.#before = project;
    const files = Object.values(project.installed).flatMap((addon) =>
      Object.entries(addon.files),
    );
    this.#draft = {
      context,
      transaction: new Transaction(context.root),
      shipped: new Map(
        files.map(([path, hash]) => [toKey(context.os, path), hash]),
      ),
      created: new Map(),
      dropped: [],
      warnings: [],
    };
  }

  get warnings(): string[] {
    return this.#draft.warnings;
  }

  /**
   * Installs a package, replacing the installed version if there is one.
   * `configs` also puts older config files back.
   */
  put(next: Package, configs?: Configs): void {
    const {
      recipe: { id },
      version,
      url,
      sha256,
    } = next;
    const old = this.#before.installed[id];
    this.installed[id] = new Replacement(this.#draft, next, old, configs).run();
    if (old) this.#dropCache(old.recipe);
    this.#dropCache(next.recipe);
    this.manifest.addons[id] = { version, url, sha256 };
  }

  /** Writes only the files that are missing. */
  repair(addon: Package): void {
    const installed = this.installed[addon.recipe.id]!;
    this.#dropCache(installed.recipe);
    for (const path of findMissing(this.#draft.context, installed)) {
      const file = addon.files.get(path);
      if (!file) continue;
      this.#requireRoom(addon.recipe.id, path, new Set());
      this.#draft.transaction.write(path, file.body, file.mode);
    }
  }

  /** `ownFiles` are the configs and data to delete with it. */
  remove(id: string, ownFiles: string[]): void {
    const { recipe, files } = this.installed[id]!;
    this.#draft.dropped.push(
      ...Object.keys(files).filter((path) => !isOwn(recipe, path)),
      ...ownFiles,
    );
    this.#dropCache(recipe);
    delete this.installed[id];
    delete this.manifest.addons[id];
    this.#removed.push(id);
  }

  setPrevious(previous: Previous | undefined): void {
    const { transaction } = this.#draft;
    if (previous)
      // Configs can hold passwords.
      transaction.write(PREVIOUS, toJson(previous), 0o600);
    else transaction.remove(PREVIOUS);
  }

  /** `label` says what is happening, such as "Installing". */
  commit(label: string): void {
    const { context, transaction } = this.#draft;
    const { manifest } = this.#before;
    this.#deleteDropped();
    const config = checkGameConfig(
      context,
      manifest,
      this.installed,
      this.#removed,
    );
    if (!config.isRight)
      transaction.write(
        games[manifest.game].configFile,
        Buffer.from(config.text, "latin1"),
      );
    const file: InstalledFile = { format: FORMAT, addons: this.installed };
    transaction.write(INSTALLED, toJson(file));
    if (toJson(this.manifest) !== toJson(manifest))
      transaction.write(MANIFEST, toJson(this.manifest));
    transaction.commit((done, total) =>
      context.progress({ label, done, total, unit: "steps" }),
    );
  }

  #dropCache({ game, cache }: InstalledRecipe): void {
    const { addonRoot } = games[game];
    this.#draft.dropped.push(...cache.map((path) => addonRoot + path));
  }

  #key = (path: string): string => toKey(this.#draft.context.os, path);

  /**
   * Deletes the dropped files that no addon has now, and checks that the new
   * files fit in their place.
   */
  #deleteDropped(): void {
    const { dropped, created, transaction } = this.#draft;
    const owners = this.#findOwners();
    const deleted = dropped.filter((path) => !owners.has(this.#key(path)));
    for (const path of deleted) transaction.remove(path);
    const deletedKeys = new Set(deleted.map(this.#key));
    for (const [path, id] of created) this.#requireRoom(id, path, deletedKeys);
  }

  /** Which addon has each file after this change. */
  #findOwners(): Map<string, string> {
    const owners = new Map<string, string>();
    for (const [id, { files }] of Object.entries(this.installed)) {
      for (const path of Object.keys(files)) {
        const other = owners.get(this.#key(path));
        if (other) {
          const hadIt = Object.hasOwn(
            this.#before.installed[id]?.files ?? {},
            path,
          );
          throw new UnavailableError(
            hadIt ? other : id,
            id === other
              ? `${id} has two files that differ only in upper and lower case, which Windows can't keep apart: ${path}`
              : `${id} and ${other} both install ${path}, so they can't be used together.`,
          );
        }
        owners.set(this.#key(path), id);
      }
    }
    return owners;
  }

  /**
   * A file can become a folder, and a folder a file, but only if everything in
   * the way is `deleted`.
   */
  #requireRoom(id: string, path: string, deleted: Set<string>): void {
    const { root } = this.#draft.context;
    const stays = (each: string): boolean => !deleted.has(this.#key(each));
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
      if (!isFile(join(root, folder)) || !stays(folder)) continue;
      throw new UnavailableError(
        id,
        `There is a file at ${folder}, where a folder has to go.`,
        "Nothing was changed.",
      );
    }
    if (!existsSync(join(root, path)) || isFile(join(root, path))) return;
    const inside = walk(root, `${path}/`);
    if (inside.length > 0 && !inside.some(stays)) return;
    throw new UnavailableError(
      id,
      `There is a folder at ${path}, where a file has to go.`,
      "Nothing was changed.",
    );
  }
}

/**
 * What the game's config file should contain, and if it already does. Read as
 * latin1 so unknown characters survive unchanged.
 */
export function checkGameConfig(
  context: Context,
  manifest: Manifest,
  installed: Versions,
  removed: string[] = [],
): { text: string; isRight: boolean } {
  const game = games[manifest.game];
  const file = join(context.root, game.configFile);
  if (!existsSync(file))
    throw new GsamError(
      `${game.configFile} is missing. Run gsam in the server's main folder.`,
    );
  const current = readFileSync(file, "latin1");
  const addons = sortByDependencies(Object.values(installed)).map(
    ({ recipe }) => recipe,
  );
  const { root } = context;
  const text = game.updateConfig({ root, text: current, addons, removed });
  return { text, isRight: text === current };
}
