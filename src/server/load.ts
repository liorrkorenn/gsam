import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Context } from "../context.ts";
import {
  INSTALLED,
  InstalledFile,
  MANIFEST,
  Manifest,
  PREVIOUS,
  Previous,
  type Project,
} from "../data/project.ts";
import { detectGame, games } from "../games/index.ts";
import { GsamError } from "../utils/errors.ts";
import { findByHand } from "./by-hand.ts";

/** Stops if this server has no gsam.json, or one from another game. */
export function loadProject(context: Context): Project {
  const manifest = read(context.root, MANIFEST, Manifest);
  if (!manifest)
    throw new GsamError("GSAM isn't set up here. Run `gsam init` first.");
  const game = detectGame(context.root);
  if (game && game.id !== manifest.game)
    throw new GsamError(
      `This gsam.json is for a ${games[manifest.game].name} server, but this is a ${game.name} server.`,
    );
  const installed = read(context.root, INSTALLED, InstalledFile)?.addons ?? {};
  const byHand = findByHand(context.root, manifest.game, installed);
  return { manifest, installed, byHand };
}

/**
 * For commands that pick new files for the server, which can be different for
 * each OS.
 */
export function loadProjectForOs(context: Context): Project {
  const project = loadProject(context);
  const { os } = project.manifest;
  if (os === context.os) return project;
  throw new GsamError(
    `This gsam.json is for a ${os} server, but this is ${context.os}. Some addons have different files for each.`,
  );
}

export const loadPrevious = (context: Context): Previous | undefined =>
  read(context.root, PREVIOUS, Previous);

/** Undefined if there is no such file. */
function read<T>(
  root: string,
  path: string,
  schema: z.ZodType<T>,
): T | undefined {
  const file = join(root, path);
  if (!existsSync(file)) return undefined;
  let json: unknown;
  try {
    // Some Windows tools add this mark.
    json = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (error) {
    throw new GsamError(
      `${path} isn't valid JSON: ${(error as Error).message}`,
    );
  }
  const result = schema.safeParse(json);
  if (!result.success)
    throw new GsamError(
      `${path} has a mistake in it:\n${z.prettifyError(result.error)}`,
    );
  return result.data;
}
