// The files GSAM keeps in the server folder, and what is in them.
import { z } from "zod";
import { isVersion } from "../utils/version.ts";
import { AddonId, Game, InstalledRecipe, Os, SafePath } from "./recipe.ts";

/** What this server should have. */
export const MANIFEST = "gsam.json";
/** Holds what GSAM remembers about this server. */
export const STATE_FOLDER = ".gsam";
/** What GSAM installed here, down to the hash of each file. */
export const INSTALLED = `${STATE_FOLDER}/installed.json`;
/** What the last update replaced. */
export const PREVIOUS = `${STATE_FOLDER}/previous.json`;

/**
 * Raise this when GSAM changes its files in .gsam/ so much that an older GSAM
 * would misread them.
 */
export const FORMAT = 1;
const Format = z.literal(
  FORMAT,
  "This file is from another version of GSAM. Try: npm update -g gsam",
);

/** The exact download of one addon. */
const Locked = z.strictObject({
  version: z.string().refine(isVersion, "must be a version"),
  url: z
    .string()
    .startsWith("https://")
    .refine(URL.canParse, "must be a web address"),
  sha256: z.string().regex(/^[0-9a-f]{64}$/, "must be a SHA-256 hash"),
});
export type Locked = z.infer<typeof Locked>;

/**
 * The contents of gsam.json. Admins edit it and copy it to other servers, so
 * it's checked strictly.
 */
export const Manifest = z.strictObject({
  game: Game,
  os: Os,
  addons: z.record(AddonId, Locked),
});
export type Manifest = z.infer<typeof Manifest>;

/** One installed addon. */
const Installed = z.object({
  ...Locked.shape,
  /**
   * From the recipe used to install it, so removing it doesn't depend on later
   * recipe changes.
   */
  recipe: InstalledRecipe,
  /**
   * Hash of each file as the addon ships it, by path from the server folder.
   */
  files: z.record(SafePath, z.string()),
  /**
   * Hash of each .new and .old config copy GSAM made, so that it never replaces
   * one it didn't make.
   */
  copies: z.record(SafePath, z.string()).optional(),
});
export type Installed = z.infer<typeof Installed>;
/** Installed addons by ID. */
export type InstalledAddons = Record<string, Installed>;

/**
 * The contents of .gsam/installed.json. Like .gsam/previous.json, it can have
 * fields that only a newer GSAM knows.
 */
export const InstalledFile = z.object({
  format: Format,
  addons: z.record(AddonId, Installed),
});
export type InstalledFile = z.infer<typeof InstalledFile>;

/** Config files by path, with base64 contents and permissions. */
const Configs = z.record(
  SafePath,
  z.object({ content: z.string(), mode: z.int().nonnegative() }),
);
export type Configs = z.infer<typeof Configs>;

/**
 * The contents of .gsam/previous.json, which `gsam rollback` needs to undo the
 * last update.
 */
export const Previous = z.object({
  format: Format,
  /** The updated addons as they were before. */
  addons: z.record(AddonId, Installed),
  /** The versions the update installed, also of the dependencies it added. */
  updatedTo: z.record(AddonId, z.string()),
  /** The config files of each addon as they were before. */
  configs: z.record(AddonId, Configs),
});
export type Previous = z.infer<typeof Previous>;

/** What this server should have, and what it does have. */
export type Project = {
  manifest: Manifest;
  installed: InstalledAddons;
  /**
   * The folders of addons that GSAM didn't install, by name in lowercase like
   * an ID.
   */
  byHand: Map<string, string>;
};

/** The contents of a JSON file GSAM writes. */
export const toJson = (value: unknown): string =>
  `${JSON.stringify(value, null, 2)}\n`;
