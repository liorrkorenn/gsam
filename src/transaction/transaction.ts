import {
  mkdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { GsamError } from "../utils/errors.ts";
import { isFile } from "../utils/files.ts";
import {
  explainDiskError,
  isLink,
  removeEmptyParents,
  replaceFile,
  writeFlushed,
} from "./disk.ts";
import {
  type Entry,
  recover,
  removeBackups,
  removeJournal,
  TEMP,
  writeJournal,
} from "./journal.ts";

/**
 * Collects file changes, then makes all of them or none. Paths are relative to
 * the server folder.
 */
export class Transaction {
  readonly #root: string;
  readonly #written = new Map<
    string,
    { content: Uint8Array | string; mode: number | undefined }
  >();
  readonly #removed = new Set<string>();

  constructor(root: string) {
    this.#root = root;
  }

  /** The file keeps its permissions, unless `mode` sets them. */
  write(path: string, content: Uint8Array | string, mode?: number): void {
    this.#removed.delete(path);
    this.#written.set(path, { content, mode });
  }

  /** Does nothing if the same change also writes the file. */
  remove(path: string): void {
    if (!this.#written.has(path)) this.#removed.add(path);
  }

  commit(report: (done: number, total: number) => void = () => {}): void {
    const root = this.#root;
    // Every file is backed up first and changed after.
    const total = (this.#written.size + this.#removed.size) * 2;
    let done = 0;
    const step = () => report(++done, total);
    recover(root);
    try {
      this.#backUp(step);
      // Deleting goes first, so that a file can become a folder, and a folder a
      // file.
      for (const path of this.#removed) {
        // The admin can have a folder there now.
        if (isFile(join(root, path))) rmSync(join(root, path));
        step();
      }
      for (const [path, { content, mode }] of this.#written) {
        replaceFile(join(root, path), content, mode);
        step();
      }
      for (const path of this.#removed) removeEmptyParents(root, path);
      removeJournal(root);
    } catch (error) {
      try {
        recover(root);
      } catch {
        throw new GsamError(
          `Something went wrong (${(error as Error).message}), and GSAM couldn't undo all of it.\n` +
            "Stop the server and finish undoing with: gsam doctor",
        );
      }
      removeEmptyParents(root, TEMP);
      throw new GsamError(explainDiskError(error), "Everything was undone.");
    }
    removeBackups(root);
  }

  /** Saves every file this change touches, and then the journal. */
  #backUp(step: () => void): void {
    const root = this.#root;
    const entries: Entry[] = [];
    mkdirSync(join(root, TEMP), { recursive: true });
    for (const path of [...this.#removed, ...this.#written.keys()]) {
      const file = join(root, path);
      const backup = isFile(file) ? `${TEMP}/${entries.length}` : null;
      if (backup)
        writeFlushed(
          join(root, backup),
          readFileSync(file),
          statSync(file).mode,
        );
      const isDeletedLink =
        this.#removed.has(path) && backup !== null && isLink(file);
      entries.push({
        path,
        backup,
        ...(isDeletedLink ? { link: readlinkSync(file) } : {}),
      });
      step();
    }
    writeJournal(root, entries);
  }
}
