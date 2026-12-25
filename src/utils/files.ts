import { hash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const sha256 = (data: Uint8Array | string): string =>
  hash("sha256", data);

/** Also true for a link to a file. */
export const isFile = (path: string): boolean =>
  existsSync(path) && statSync(path).isFile();
const isFolder = (path: string): boolean =>
  existsSync(path) && statSync(path).isDirectory();

/** Undefined if there is no file. */
export const readIfFile = (path: string): Buffer | undefined =>
  isFile(path) ? readFileSync(path) : undefined;
export const hasContent = (path: string, content: Uint8Array): boolean =>
  readIfFile(path)?.equals(content) ?? false;

/**
 * Files under the server's `folder`, which ends with "/". Returns paths from
 * the server folder.
 */
export function walk(root: string, folder: string): string[] {
  if (!isFolder(join(root, folder))) return [];

  return readdirSync(join(root, folder), { withFileTypes: true }).flatMap(
    (entry) => {
      const path = folder + entry.name;
      if (entry.isDirectory()) return walk(root, `${path}/`);

      const linksToFile = entry.isSymbolicLink() && isFile(join(root, path));
      return entry.isFile() || linksToFile ? [path] : [];
    },
  );
}
