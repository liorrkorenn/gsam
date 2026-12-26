import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { GsamError } from "../utils/errors.ts";
import { isFile, readIfFile } from "../utils/files.ts";
import { isVersion } from "../utils/version.ts";
import type { GameModule } from "./index.ts";

const ADDON_ROOT = "resources/[gsam]/";
const START =
  "# gsam start (GSAM rewrites these lines, but you can move the whole block)";
const END = "# gsam end";
const BLOCK =
  /^# gsam start.*\r?\n(?:(?!# gsam start).*\r?\n)*?# gsam end[ \t]*(?:\r?\n|$)/m;

/**
 * Finds resource folders and links to them, looking inside [category] folders
 * like the server does.
 */
function findResources(
  root: string,
  folder = "resources",
  seen = new Set<string>(),
): string[] {
  if (!existsSync(join(root, folder))) return [];
  const real = realpathSync(join(root, folder));
  // A link back to a folder we already looked in.
  if (seen.has(real)) return [];
  seen.add(real);
  return readdirSync(join(root, folder)).flatMap((entry) => {
    const path = `${folder}/${entry}`;
    // existsSync is false for broken links, where statSync can throw.
    if (
      !existsSync(join(root, path)) ||
      !statSync(join(root, path)).isDirectory()
    )
      return [];
    if (/^\[.*\]$/.test(entry)) return findResources(root, path, seen);
    return ["fxmanifest.lua", "__resource.lua"].some((name) =>
      existsSync(join(root, path, name)),
    )
      ? [path]
      : [];
  });
}

/**
 * What the commands with these names get, such as "chat" in "ensure chat".
 * Reads them like the server does: in any letter case, and with ";" between
 * commands on one line.
 */
function findArguments(text: string, names: string): string[] {
  const command = new RegExp(
    `^\\s*(?:${names})\\s+(?:"([^"]+)"|([^\\s"]+))`,
    "i",
  );
  const withoutComments = text.replace(
    /("[^"\r\n]*")|(?:#|\/\/).*/g,
    (_, quoted = "") => quoted,
  );
  const parts = withoutComments.match(/(?:"[^"\r\n]*"|[^;\r\n])+/g) ?? [];
  return parts.flatMap((part) => {
    const [, quoted, plain] = command.exec(part) ?? [];
    return quoted ?? plain ?? [];
  });
}

/** Text of the files that `exec` lines load, and of the files those load. */
function readExecuted(
  root: string,
  text: string,
  seen = new Set([resolve(root, "server.cfg")]),
): string {
  return findArguments(text, "exec")
    .map((path) => resolve(root, path))
    .map((file) => {
      if (seen.has(file) || !isFile(file)) return "";
      seen.add(file);
      const inner = readFileSync(file, "latin1");
      return `${inner}\n${readExecuted(root, inner, seen)}`;
    })
    .join("\n");
}

function formatBlock(resources: string[], newline: string): string {
  if (resources.length === 0) return "";
  const lines = resources.map((resource) => `ensure ${resource}`);
  return [START, ...lines, END, ""].join(newline);
}

/** Leaves one empty line above the block. */
function append(text: string, block: string, newline: string): string {
  if (text === "" || /\n\r?\n$/.test(text)) return text + block;
  return text + (text.endsWith("\n") ? "" : newline) + newline + block;
}

export const fivem: GameModule = {
  id: "fivem",
  name: "FiveM",
  markers: ["server.cfg", "resources"],
  addonRoot: ADDON_ROOT,
  configFile: "server.cfg",
  configProblem:
    "server.cfg is missing some ensure lines, or has them in the wrong order",

  findAddons: (root) => findResources(root),

  readVersion(root, folder) {
    const manifest = readIfFile(join(root, folder, "fxmanifest.lua"));
    const version = /^[ \t]*version[ \t(]*["']([^"'\r\n]*)/m.exec(
      manifest?.toString() ?? "",
    )?.[1];
    return version && isVersion(version) ? version : undefined;
  },

  describeNeeds(recipe) {
    const { server, onesync } = ("requires" in recipe && recipe.requires) || {};
    return [
      ...(server ? [`Needs FXServer build ${server} or newer.`] : []),
      ...(onesync ? ["Needs OneSync to be on."] : []),
    ];
  },

  updateConfig({ root, text, addons }) {
    const rest = text.replace(BLOCK, "");
    if (/^# gsam start/m.test(rest)) {
      throw new GsamError(
        `server.cfg must have one GSAM block, from "# gsam start" to "${END}". Add the missing end line below its ensure lines, or delete the extra block.`,
      );
    }
    // Starting a resource twice restarts it, so leave out the ones the admin
    // starts elsewhere.
    const elsewhere = new Set(
      findArguments(`${rest}\n${readExecuted(root, text)}`, "ensure|start"),
    );
    const resources = elsewhere.has(basename(ADDON_ROOT))
      ? []
      : addons
          .flatMap(({ ensure = [] }) => ensure)
          .filter((resource) => !elsewhere.has(resource));
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const block = formatBlock(resources, newline);
    if (BLOCK.test(text)) return text.replace(BLOCK, () => block);
    // The end of the file is after every setting that resources read when they
    // start.
    return block ? append(text, block, newline) : text;
  },
};
