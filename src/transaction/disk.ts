// Writing and deleting single files on a server that may be running.
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const PARTIAL = ".gsam-partial";
const isRoot = process.getuid?.() === 0;

/**
 * Writes beside the target and then renames, so a running server never sees
 * half a file.
 */
export function replaceFile(
  path: string,
  content: Uint8Array | string,
  mode?: number,
): void {
  const target = followLink(path);
  makeFolder(dirname(target));
  const partial = target + PARTIAL;
  const old = statSync(target, { throwIfNoEntry: false });
  // The addon had a folder here before.
  if (old?.isDirectory()) removeEmptyFolder(target);
  writeFlushed(
    partial,
    content,
    mode ?? (old?.isFile() ? old.mode : undefined),
  );
  // A new file goes to the folder's owner, who must be able to read it even if
  // it's private.
  if (old || isRoot || mode !== undefined)
    giveTo(partial, old ?? statSync(dirname(target)));
  const readOnly =
    process.platform === "win32" && old?.isFile() && !(old.mode & 0o200)
      ? old.mode
      : undefined;
  // Windows doesn't replace read-only files.
  if (readOnly !== undefined) chmodSync(target, 0o666);
  try {
    renameSync(partial, target);
  } catch (error) {
    if (readOnly !== undefined) chmodSync(target, readOnly);
    throw error;
  }
}

/** Removes what `replaceFile` leaves behind when it's cut off. */
export function removePartial(path: string): void {
  const partial = followLink(path) + PARTIAL;
  // On Linux, even a forced delete fails if a parent is a file.
  if (existsSync(partial)) rmSync(partial);
}

/**
 * Waits until the file is on the disk, so that a power loss can't leave it
 * empty.
 */
export function writeFlushed(
  path: string,
  content: Uint8Array | string,
  mode: number | undefined,
): void {
  writeFileSync(path, content, { mode, flush: true });
  if (mode === undefined) return;
  try {
    // The system removes some permissions from new files, such as group write.
    chmodSync(path, mode);
  } catch {
    // Some disks have no permissions. The file still works.
  }
}

/**
 * Creates a folder. When root does it, it belongs to the owner of the folder
 * it's in, so that the server can use it.
 */
export function makeFolder(folder: string): void {
  if (existsSync(folder)) return;
  const parent = dirname(folder);
  makeFolder(parent);
  mkdirSync(folder);
  if (isRoot) giveTo(folder, statSync(parent));
}

/**
 * Windows deletes a link to a folder even when that folder has files in it, so
 * check before every rmdir.
 */
export function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // Linux gives ENOTDIR when a parent is a file.
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

/**
 * Removes the folders above `path` that are empty. Goes last in a change, so
 * that folders still in use keep their permissions.
 */
export function removeEmptyParents(root: string, path: string): void {
  for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) {
    if (isLink(join(root, folder))) return;
    try {
      rmdirSync(join(root, folder));
    } catch {
      return; // Not empty, or already gone.
    }
  }
}

/**
 * Removes a folder that has only empty folders in it. Fails if there is a file.
 */
function removeEmptyFolder(folder: string): void {
  if (isLink(folder)) throw new Error(`${folder} is a link`);
  for (const entry of readdirSync(folder))
    removeEmptyFolder(join(folder, entry));
  rmdirSync(folder);
}

/**
 * The file itself when `path` is a link to it, so that writing keeps the link.
 */
const followLink = (path: string): string =>
  existsSync(path) ? realpathSync(path) : path;

/**
 * Only root can give files away. Without it, the file still works with our own
 * user.
 */
function giveTo(
  path: string,
  { uid, gid }: { uid: number; gid: number },
): void {
  if (process.platform === "win32") return;
  try {
    chownSync(path, uid, gid);
  } catch {
    // Not root.
  }
}

/** What went wrong, in words the admin can act on. */
export function explainDiskError(error: unknown): string {
  const { code, path, message } = error as NodeJS.ErrnoException;
  if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
    return `Couldn't change ${path?.replace(PARTIAL, "")}. Stop the server and check that you may write to its folder.`;
  }
  if (code === "ENOSPC") return "The disk is full.";
  return `Something went wrong: ${message}`;
}
