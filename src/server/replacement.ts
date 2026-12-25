import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "../context.ts";
import type { Configs, Installed } from "../data/project.ts";
import { InstalledRecipe } from "../data/recipe.ts";
import type { PackageFile } from "../download/archive.ts";
import type { Package } from "../download/package.ts";
import { games } from "../games/index.ts";
import type { Transaction } from "../transaction/transaction.ts";
import { UnavailableError } from "../utils/errors.ts";
import { hasContent, readIfFile, sha256 } from "../utils/files.ts";
import { listPaths } from "../utils/text.ts";
import { isConfig, isData, isOwn, keepProtected, toKey } from "./ownership.ts";

type SavedConfigs = Map<string, { body: Uint8Array; mode: number }>;

/** What one change has collected so far. */
export type Draft = {
  context: Context;
  transaction: Transaction;
  /** Hash of each file GSAM installed before this change. */
  shipped: Map<string, string>;
  /** New files, and which addon each one is for. */
  created: Map<string, string>;
  /**
   * Files of removed addons and replaced versions. The ones no addon ships
   * anymore are deleted.
   */
  dropped: string[];
  /** What to tell the admin afterwards. */
  warnings: string[];
};

/**
 * One addon getting another version. Decides what happens to each of its files,
 * and adds that to the draft.
 */
export class Replacement {
  readonly #draft: Draft;
  readonly #next: Package;
  readonly #old: Installed | undefined;
  /** The configs from before the update, when undoing one. */
  readonly #saved: SavedConfigs | undefined;
  /** The next recipe, with everything that the old one protects. */
  readonly #recipe: InstalledRecipe;
  /** Hash of each config copy GSAM made. */
  readonly #copies: Record<string, string>;
  /** Files in the way that GSAM didn't install. */
  readonly #conflicts: string[] = [];

  constructor(
    draft: Draft,
    next: Package,
    old: Installed | undefined,
    configs: Configs | undefined,
  ) {
    this.#draft = draft;
    this.#next = next;
    this.#old = old;
    this.#saved = configs && decode(configs);
    this.#recipe = old ? keepProtected(next.recipe, old.recipe) : next.recipe;
    this.#copies = { ...old?.copies };
  }

  /** Returns what to remember about the installed addon. */
  run(): Installed {
    const {
      recipe: { id },
      version,
      url,
      sha256: hash,
    } = this.#next;
    this.#conflicts.push(...this.#findNewCopies());
    for (const [path, file] of this.#next.files) this.#placeFile(path, file);
    this.#dropOldFiles();
    this.#restoreCreatedConfigs();
    if (this.#conflicts.length > 0) {
      const shown = [
        "These files are already there, and GSAM didn't install them:",
        ...listPaths(this.#conflicts, 5),
      ];
      throw new UnavailableError(id, shown.join("\n"), "Nothing was changed.");
    }
    const files = Object.fromEntries(
      [...this.#next.files].map(([path, { body }]) => [path, sha256(body)]),
    );
    const copies =
      Object.keys(this.#copies).length > 0 ? { copies: this.#copies } : {};
    return {
      version,
      url,
      sha256: hash,
      // Leaves out the fields that only matter before installing.
      recipe: InstalledRecipe.parse(this.#recipe),
      files,
      ...copies,
    };
  }

  /**
   * Folders that already hold what this addon installs, and that weren't a
   * problem for the old version.
   */
  #findNewCopies(): string[] {
    const { root } = this.#draft.context;
    const { findCopies } = games[this.#recipe.game];
    const found = findCopies?.(root, this.#recipe) ?? [];
    if (!this.#old || found.length === 0) return found;
    const known = findCopies?.(root, this.#old.recipe) ?? [];
    return found.filter((path) => !known.includes(path));
  }

  #placeFile(path: string, { body, mode }: PackageFile): void {
    const current = this.#read(path);
    const restored = this.#saved?.get(path);
    if (current === undefined) {
      if (!this.#wasDeleted(path))
        this.#create(path, restored?.body ?? body, restored?.mode ?? mode);
      return;
    }
    if (isData(this.#recipe, path)) return;
    const shipped = this.#draft.shipped.get(
      toKey(this.#draft.context.os, path),
    );
    if (isConfig(this.#recipe, path))
      this.#replaceConfig(path, {
        current,
        body: restored?.body ?? body,
        shipped,
      });
    else if (shipped === undefined) this.#conflicts.push(path);
    else if (!current.equals(body))
      this.#draft.transaction.write(path, body, mode);
  }

  /** Everything except data and edited configs. */
  #dropOldFiles(): void {
    for (const [path, hash] of Object.entries(this.#old?.files ?? {})) {
      if (isData(this.#recipe, path)) continue;
      const current = this.#read(path);
      const edited =
        isConfig(this.#recipe, path) &&
        current !== undefined &&
        sha256(current) !== hash;
      if (!edited) this.#draft.dropped.push(path);
    }
  }

  /**
   * Puts back the configs that the addon created itself, so they aren't in the
   * download.
   */
  #restoreCreatedConfigs(): void {
    for (const [path, { body, mode }] of this.#saved ?? []) {
      if (this.#next.files.has(path) || !isConfig(this.#recipe, path)) continue;
      const current = this.#read(path);
      if (current === undefined) this.#create(path, body, mode);
      else
        this.#replaceConfig(path, {
          current,
          body,
          shipped: this.#old?.files[path],
        });
    }
  }

  /**
   * Never overwrites an edited config. Saves the other version beside it
   * instead.
   */
  #replaceConfig(
    path: string,
    {
      current,
      body,
      shipped,
    }: { current: Uint8Array; body: Uint8Array; shipped: string | undefined },
  ): void {
    const {
      context: { root },
      transaction,
      warnings,
    } = this.#draft;
    const kind = this.#saved ? "old" : "new";
    const hash = sha256(current);
    if (hash === sha256(body)) return;
    if (hash === shipped) {
      transaction.write(path, body);
      return;
    }
    // The addon still ships the same file the admin already edited, so there's
    // nothing new to show.
    if (kind === "new" && shipped === sha256(body)) return;
    const copy = this.#findCopyName(`${path}.${kind}`, body);
    if (!hasContent(join(root, copy), body)) {
      const { mode } = statSync(join(root, path));
      this.#copies[copy] = sha256(body);
      // GSAM must be able to replace its copy of a read-only config.
      transaction.write(copy, body, mode | 0o200);
    }
    warnings.push(
      `You edited ${path}, so GSAM kept yours.\n  The ${kind} version is saved as ${copy.split("/").at(-1)}`,
    );
  }

  /**
   * The first of "x.new", "x.new2", ... that is free, already right, or made by
   * GSAM. The admin can have files with such names.
   */
  #findCopyName(first: string, body: Uint8Array): string {
    for (let i = 1; ; i++) {
      const path = i === 1 ? first : `${first}${i}`;
      if (!existsSync(join(this.#draft.context.root, path))) return path;
      const current = this.#read(path);
      if (
        current &&
        [sha256(body), this.#copies[path]].includes(sha256(current))
      )
        return path;
    }
  }

  /**
   * For a file that isn't there: true if it's a config or data file that the
   * admin deleted.
   */
  #wasDeleted(path: string): boolean {
    if (this.#saved)
      return isOwn(this.#next.recipe, path) && !this.#saved.has(path);
    return (
      this.#old !== undefined &&
      isOwn(this.#old.recipe, path) &&
      Object.hasOwn(this.#old.files, path)
    );
  }

  #read = (path: string): Buffer | undefined =>
    readIfFile(join(this.#draft.context.root, path));

  #create(path: string, body: Uint8Array, mode: number | undefined): void {
    this.#draft.created.set(path, this.#next.recipe.id);
    this.#draft.transaction.write(path, body, mode);
  }
}

const decode = (configs: Configs): SavedConfigs =>
  new Map(
    Object.entries(configs).map(([path, { content, mode }]) => [
      path,
      { body: Buffer.from(content, "base64"), mode },
    ]),
  );
