import type { Context } from "../context.ts";
import type { Project } from "../data/project.ts";
import type { Recipe } from "../data/recipe.ts";
import { games } from "../games/index.ts";
import { findUnmetBy } from "../resolve/dependencies.ts";
import type { PickedAddon } from "../resolve/resolver.ts";
import { findMissing } from "../server/ownership.ts";
import { Cancelled } from "../utils/errors.ts";
import { plural } from "../utils/text.ts";
import { satisfies } from "../utils/version.ts";

export const RESTART = "  Restart your server to load the changes.";
export const NO_ADDONS =
  "No addons are installed yet. Install one with: gsam add <name>";

/** How a line starts that isn't just information. */
export const MARK = { success: "✔", warning: "!", problem: "✖" } as const;

export const logSuccess = (context: Context, text: string): void =>
  context.log(`${MARK.success} ${text}`);
export const logWarning = (context: Context, text: string): void =>
  context.log(`${MARK.warning} ${text}`);
export const logProblem = (context: Context, text: string): void =>
  context.log(`${MARK.problem} ${text}`);

/** Prints rows with aligned columns, indented under a heading. */
export function logTable(context: Context, rows: string[][]): void {
  const widths =
    rows[0]?.map((_, column) =>
      Math.max(...rows.map((row) => row[column]?.length ?? 0)),
    ) ?? [];

  for (const row of rows) {
    context.log(
      `  ${row.map((cell, column) => cell.padEnd(widths[column]!)).join("  ")}`.trimEnd(),
    );
  }
}

/** Stops the command if the admin says no. */
export async function askToContinue(
  context: Context,
  enter = true,
): Promise<void> {
  if (!(await context.confirm("Continue?", enter))) throw new Cancelled();
}

/**
 * Warns about addons that get another version than gsam.json has. Returns true
 * if it warned.
 */
export function warnAboutVersions(
  context: Context,
  { manifest, installed }: Project,
  picks: PickedAddon[],
): boolean {
  const changed = picks.filter(({ recipe: { id }, version }) => {
    const wanted = manifest.addons[id]?.version;

    return !installed[id] && wanted && wanted !== version;
  });

  for (const {
    recipe: { id },
    version,
  } of changed) {
    const wanted = manifest.addons[id]!.version;

    logWarning(
      context,
      `gsam.json has ${id} ${wanted}, and this changes it to ${version}. To keep ${wanted}, run gsam install first.`,
    );
  }

  return changed.length > 0;
}

/** Warns about installed addons whose files are gone. Returns true if it did. */
export function warnAboutMissing(
  context: Context,
  { installed }: Project,
): boolean {
  const broken = Object.values(installed)
    .map((addon) => ({ addon, missing: findMissing(context, addon).length }))
    .filter(({ missing }) => missing > 0);
  for (const { addon, missing } of broken)
    logWarning(
      context,
      `${addon.recipe.id} is missing ${plural(missing, "file")}. Put ${missing === 1 ? "it" : "them"} back with: gsam doctor`,
    );
  return broken.length > 0;
}

/**
 * Shows which addons the admin installed that `picks` need, and warns if they
 * may be too old or too new.
 */
export function showByHand(
  context: Context,
  { manifest, byHand }: Project,
  picks: PickedAddon[],
): void {
  const needs = picks.flatMap(({ recipe }) =>
    findUnmetBy(recipe, {}).filter(({ id }) => byHand.has(id)),
  );
  if (needs.length === 0) return;

  const { readVersion } = games[manifest.game];
  const versions = new Map(
    needs.map(({ id }) => [id, readVersion?.(context.root, byHand.get(id)!)]),
  );
  context.log("Already on this server, so GSAM uses them as they are:");
  logTable(
    context,
    [...versions].map(([id, version = ""]) => [id, version]),
  );

  for (const { by, id, range } of needs) {
    const version = versions.get(id);
    if (range === "*" || (version && satisfies(version, range))) continue;
    const problem = version
      ? `but yours is ${version}.`
      : "and GSAM can't tell which version yours is.";
    logWarning(context, `${by} needs ${id} ${range}, ${problem}`);
  }
}

/**
 * Shows the warnings of a change, and then what the admin still has to do or
 * know about the `added` addons.
 */
export function logMessages(
  context: Context,
  warnings: string[],
  added: { recipe: Recipe }[],
): void {
  for (const warning of warnings) logWarning(context, warning);

  for (const { recipe } of added) {
    const needs = games[recipe.game].describeNeeds?.(recipe) ?? [];
    const text = [...needs, recipe.notes].filter(Boolean).join(" ");

    if (text) logWarning(context, `${recipe.id}: ${text}`);
  }
}
