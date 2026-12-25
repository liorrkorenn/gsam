// The list of what a change is about to do. It's on the disk during the change,
// so that a cut-off one can be undone.
import {
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { STATE_FOLDER } from "../data/project.ts";
import { GsamError } from "../utils/errors.ts";
import { hasContent, isFile } from "../utils/files.ts";
import {
  explainDiskError,
  makeFolder,
  removeEmptyParents,
  removePartial,
  replaceFile,
  writeFlushed,
} from "./disk.ts";

/** Holds the journal, and the backups of the files that change. */
export const TEMP = `${STATE_FOLDER}/tmp`;
const JOURNAL = `${TEMP}/journal.json`;

/**
 * Not `SafePath`, because Linux allows names that GSAM can't install, such as
 * "a:b".
 */
const InnerPath = z
  .string()
  .refine((path) => !path.split(/[\\/]/).includes(".."));
/** `link` is where a deleted link pointed. */
const Entry = z.strictObject({
  path: InnerPath,
  backup: InnerPath.nullable(),
  link: z.string().optional(),
});
export type Entry = z.infer<typeof Entry>;
const Journal = z.strictObject({ folder: z.number(), entries: z.array(Entry) });

/**
 * The system's own number for the folder with the journal. A copy of the folder
 * gets another one.
 */
const folderNumber = (root: string): number => statSync(join(root, TEMP)).ino;

/** True during a change, and after one that was cut off. */
export const isInterrupted = (root: string): boolean =>
  existsSync(join(root, JOURNAL));

/**
 * A server folder from someone else can contain a journal too, and that one
 * could change any file.
 */
function readJournal(root: string): Entry[] {
  const text = readFileSync(join(root, JOURNAL), "utf8");
  try {
    const { folder, entries } = Journal.parse(JSON.parse(text));
    if (folder === folderNumber(root)) return entries;
  } catch {
    // Damaged, for example because someone edited it.
  }
  throw new GsamError(
    `GSAM can't undo the change that was cut off, because ${JOURNAL} is damaged or was copied from another folder.\n` +
      `To go on without undoing it, delete the ${TEMP} folder. The old files are in there.`,
  );
}

/** From here on, `recover` undoes the change. */
export function writeJournal(root: string, entries: Entry[]): void {
  const journal: z.infer<typeof Journal> = {
    folder: folderNumber(root),
    entries,
  };
  writeFlushed(
    join(root, `${JOURNAL}.new`),
    JSON.stringify(journal),
    undefined,
  );
  renameSync(join(root, `${JOURNAL}.new`), join(root, JOURNAL));
}

/**
 * Virus scanners can lock a file for a moment. Retries only work together with
 * `recursive`.
 */
const RETRY = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 };

/**
 * From here on the change is final. The journal goes before the backups,
 * because it must never outlive them.
 */
export const removeJournal = (root: string): void =>
  rmSync(join(root, JOURNAL), RETRY);

export function removeBackups(root: string): void {
  try {
    rmSync(join(root, TEMP), RETRY);
  } catch {
    // Without a journal they do no harm. The next change removes them.
  }
}

/** Finishes undoing a change that was cut off, for example by a power loss. */
export function recover(root: string): boolean {
  const interrupted = isInterrupted(root);
  try {
    if (interrupted) undo(root, readJournal(root));
    removeJournal(root);
  } catch (error) {
    if (error instanceof GsamError) throw error;
    throw new GsamError(
      explainDiskError(error),
      "The change that was cut off isn't undone yet. To try again: gsam doctor",
    );
  }
  removeBackups(root);
  return interrupted;
}

function undo(root: string, entries: Entry[]): void {
  // New files go first, because one of their folders may have been a file
  // before.
  for (const { path, backup } of entries) {
    const target = join(root, path);
    removePartial(target);
    if (backup === null && isFile(target)) rmSync(target);
  }
  for (const { path, backup, link } of entries) {
    if (backup === null) continue;
    const target = join(root, path);
    // The running server may have locked the files that were never changed, so
    // leave those alone.
    const content = readFileSync(join(root, backup));
    if (
      hasContent(target, content) ||
      (link !== undefined && restoreLink(target, link))
    )
      continue;
    replaceFile(target, content, statSync(join(root, backup)).mode);
  }
  for (const { path, backup } of entries)
    if (backup === null) removeEmptyParents(root, path);
}

function restoreLink(target: string, link: string): boolean {
  try {
    makeFolder(dirname(target));
    symlinkSync(link, target);
    return true;
  } catch {
    return false; // On Windows, not every user may create links.
  }
}
