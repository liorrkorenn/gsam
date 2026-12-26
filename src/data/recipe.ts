// The recipe format. The files in recipes/ are examples.
import { z } from "zod";
import { isSafePath } from "../utils/paths.ts";
import { isRange } from "../utils/version.ts";

export const Game = z.enum(["cs2", "fivem"]);
export type Game = z.infer<typeof Game>;

export const Os = z.enum(["linux", "windows"]);
export type Os = z.infer<typeof Os>;

/** Stable addon ID. Independent of the repo name, because addons move repos. */
export const AddonId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/, "use lowercase letters, digits, - and _")
  // Such as "constructor".
  .refine((id) => !(id in {}), "is a word JavaScript uses itself");

/**
 * Relative path or glob with single forward slashes that cannot leave its root
 * folder.
 */
export const SafePath = z
  .string()
  .refine(
    isSafePath,
    "must be a relative path with single forward slashes and no . or .. segments",
  );

const FolderPath = SafePath.refine(
  (p) => p.endsWith("/"),
  "folder must end with /",
);
const FileGlob = SafePath.refine(
  (p) => !p.endsWith("/"),
  "must match files. For a whole folder, end with /**",
);

/** GSAM deletes these without asking, so each one has to be named. */
const CacheFile = FileGlob.refine(
  (p) => !/[*?]/.test(p),
  "must be one file, without wildcards",
);

/** "./" is the whole archive. */
const ArchiveFolder = z.union([z.literal("./"), FolderPath]);

/**
 * Copies one archive folder to the server. `to` defaults to `from`, and is
 * always set after parsing.
 */
const InstallStep = z
  .strictObject({ from: ArchiveFolder, to: FolderPath.optional() })
  .refine((s) => s.from !== "./" || s.to !== undefined, {
    path: ["to"],
    message: 'required when from is "./"',
  })
  .transform((s) => ({ from: s.from, to: s.to ?? s.from }));

/** A GitHub repo whose releases contain the addon. */
const Source = z.strictObject({
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "must be owner/repo"),
  /** Release tag, e.g. "v{version}". */
  tag: z
    .string()
    .refine(
      (t) => t.split("{version}").length === 2,
      "must contain {version} once",
    ),
  /** Also use releases marked as pre-release. */
  prerelease: z.boolean().optional(),
});

/**
 * Release file name. May contain {version}, and * for text that varies. Must
 * match one file.
 */
const AssetName = z
  .string()
  .regex(/^[^/\\]+$/, "must be a file name, not a path");

/** Either one file for every OS, or one per supported OS. */
const Assets = z.union([
  z.strictObject({ any: AssetName }),
  z
    .partialRecord(Os, AssetName)
    .refine(
      (a) => Object.keys(a).length > 0,
      `needs at least one of ${Os.options.join(" or ")}`,
    ),
]);

/** Version ranges by addon ID, such as "*" for any version or ">=1.2 <2". */
const Dependencies = z.record(
  AddonId,
  z.string().refine(isRange, 'must be "*" or a range like ">=1.2 <2"'),
);

/** Names of FiveM resources to start in server.cfg, in order. */
const Ensure = z
  .array(z.string().regex(/^[\w.-]+$/, "must be a resource name"))
  .min(1);

const base = {
  id: AddonId,
  name: z.string().min(1),
  description: z.string().min(1),
  source: Source,
  assets: Assets,
  /**
   * Folders to copy from the archive to the game's addon root. Unlisted files
   * are skipped.
   */
  install: z.array(InstallStep).min(1),
  /** Globs for files admins edit. Updates must not overwrite edited ones. */
  config: z.array(FileGlob),
  /**
   * Globs for files created at runtime. GSAM must never change or delete them.
   */
  data: z.array(FileGlob),
  /**
   * Files in which the addon remembers what it downloaded itself. GSAM deletes
   * them when it changes the addon's files, so that it downloads that again.
   */
  cache: z.array(CacheFile).default([]),
  dependencies: Dependencies,
  /** Shown to the admin after install. */
  notes: z.string().min(1).optional(),
};

/** Paths are relative to game/csgo. */
const Cs2Recipe = z.strictObject({
  ...base,
  game: z.literal(Game.enum.cs2),
});

/** Paths are relative to GSAM's folder inside resources/. */
const FivemRecipe = z.strictObject({
  ...base,
  game: z.literal(Game.enum.fivem),
  ensure: Ensure,
  requires: z
    .strictObject({
      /** Minimum FXServer build. */
      server: z.int().positive().optional(),
      onesync: z.boolean().optional(),
    })
    .optional(),
});

/** One file in recipes/: where an addon is, and how to install it. */
export const Recipe = z
  .discriminatedUnion("game", [Cs2Recipe, FivemRecipe])
  .refine((r) => !Object.hasOwn(r.dependencies, r.id), {
    path: ["dependencies"],
    message: "an addon cannot depend on itself",
  });

export type Recipe = z.infer<typeof Recipe>;

/**
 * What GSAM still needs from a recipe after installing. It ignores unknown
 * fields and is apart from `Recipe`, so that a change to the recipe format
 * doesn't make the files on existing servers unreadable.
 */
export const InstalledRecipe = z.object({
  id: AddonId,
  game: Game,
  install: z.array(z.object({ from: ArchiveFolder, to: FolderPath })),
  config: z.array(FileGlob),
  data: z.array(FileGlob),
  cache: z.array(CacheFile).default([]),
  dependencies: Dependencies,
  ensure: Ensure.optional(),
});
export type InstalledRecipe = z.infer<typeof InstalledRecipe>;

/** Parses recipe JSON text. Throws an error naming each invalid field. */
export function parseRecipe(json: string): Recipe {
  const result = Recipe.safeParse(JSON.parse(json));
  if (!result.success)
    throw new Error(`Invalid recipe:\n${z.prettifyError(result.error)}`);

  return result.data;
}
