import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { STATE_FOLDER } from "../data/project.ts";
import { removeEmptyParents } from "../transaction/disk.ts";
import { GsamError } from "../utils/errors.ts";

/**
 * Each command has its own lock file, which ends in its process number. It is
 * empty until the command may run.
 */
const PREFIX = "lock.";
const OWN = `${PREFIX}${process.pid}`;
const HELD = "held";
/** How often to look again at a command that is starting too. */
const TRIES = 100;
const WAIT = 50;

function isRunning(pid: number): boolean {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0); // Only checks that the process exists.
    return true;
  } catch (error) {
    // It exists, but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isHeld(file: string): boolean {
  try {
    return readFileSync(file, "utf8") === HELD;
  } catch {
    return false; // Its command just finished.
  }
}

function removeLeftover(file: string): void {
  try {
    rmSync(file, { force: true });
  } catch {
    // On Windows this fails while another command deletes it too. It does no
    // harm if it stays.
  }
}

/**
 * Lock files of other processes. The ones that aren't `running` were left
 * behind by a crash.
 */
function findOthers(
  root: string,
): { file: string; pid: number; running: boolean; held: boolean }[] {
  const folder = join(root, STATE_FOLDER);
  return (existsSync(folder) ? readdirSync(folder) : [])
    .filter((name) => name.startsWith(PREFIX) && name !== OWN)
    .map((name) => {
      const pid = Number(name.slice(PREFIX.length));
      return {
        file: `${STATE_FOLDER}/${name}`,
        pid,
        running: isRunning(pid),
        held: isHeld(join(folder, name)),
      };
    });
}

/**
 * Fails for a moment when a command that is finishing removes the folder, so
 * this tries a few times.
 */
async function createLock(folder: string, file: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      mkdirSync(folder, { recursive: true });
      return writeFileSync(file, "");
    } catch (error) {
      if (tries === 20) throw error;
      await sleep(10);
    }
  }
}

/** True while another gsam process may be changing this server. */
export const isLockedByOther = (root: string): boolean =>
  findOthers(root).some(({ running, held }) => running && held);

/**
 * Call this only after making our own lock file, so that of two commands
 * starting together, at least one sees the other. Then the lowest process
 * number goes first: the others stop, and it waits until they did.
 */
async function waitForTurn(root: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    const others = findOthers(root);
    for (const { file, running } of others)
      if (!running) removeLeftover(join(root, file));
    const running = others.filter((other) => other.running);
    if (running.length === 0) return;
    const first = running.find(
      ({ held, pid }) => held || pid < process.pid || tries === TRIES,
    );
    if (first)
      throw new GsamError(
        `Another gsam command is running here. Finish it first. If there is none, delete ${first.file}`,
      );
    await sleep(WAIT);
  }
}

/** Runs a command that changes the server, while no other one can. */
export async function withLock(
  root: string,
  run: () => Promise<void>,
): Promise<void> {
  const folder = join(root, STATE_FOLDER);
  const own = join(folder, OWN);
  const release = () => {
    removeLeftover(own);
    removeEmptyParents(root, `${STATE_FOLDER}/${OWN}`);
  };
  // Ctrl+C and the like. Files are changed in one go, so this never runs
  // halfway through that.
  const stop = () => {
    release();
    process.exit(130);
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.once(signal, stop);
  try {
    await createLock(folder, own);
    await waitForTurn(root);
    writeFileSync(own, HELD);
    await run();
  } finally {
    for (const signal of signals) process.off(signal, stop);
    release();
  }
}
