#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { add } from "./commands/add.ts";
import { doctor } from "./commands/doctor.ts";
import { init } from "./commands/init.ts";
import { install } from "./commands/install.ts";
import { list } from "./commands/list.ts";
import { remove } from "./commands/remove.ts";
import { rollback } from "./commands/rollback.ts";
import { search } from "./commands/search.ts";
import { update } from "./commands/update.ts";
import type { Context } from "./context.ts";
import { isLockedByOther, withLock } from "./server/lock.ts";
import { leaveRoot } from "./server/user.ts";
import { logWarning, MARK } from "./terminal/messages.ts";
import { Terminal } from "./terminal/terminal.ts";
import { explainDiskError } from "./transaction/disk.ts";
import { isInterrupted, recover } from "./transaction/journal.ts";
import { GsamError, SeveralProblems } from "./utils/errors.ts";
import { toPrintable } from "./utils/text.ts";

const REGISTRY =
  "https://raw.githubusercontent.com/liorrkorenn/gsam/registry/index.json";

type Command = {
  run: (context: Context, word: string) => Promise<void>;
  help: string;
  /**
   * What comes after the command: a required <word>, an optional [word], or
   * nothing.
   */
  word?: `<${string}>` | `[${string}]`;
  /** Changes installed addons, so only one may run at a time. */
  changes?: true;
};

const COMMANDS: Record<string, Command> = {
  init: { run: init, help: "Set up GSAM for this server" },
  search: { run: search, word: "[word]", help: "Find addons" },
  add: {
    run: add,
    word: "<name>",
    help: "Install an addon and everything it needs",
    changes: true,
  },
  remove: {
    run: remove,
    word: "<name>",
    help: "Remove an addon",
    changes: true,
  },
  update: {
    run: update,
    word: "[name]",
    help: "Update all addons, or just one",
    changes: true,
  },
  rollback: { run: rollback, help: "Undo the last update", changes: true },
  install: {
    run: install,
    help: "Install everything in gsam.json",
    changes: true,
  },
  list: { run: list, help: "Show installed addons" },
  doctor: { run: doctor, help: "Find and fix problems", changes: true },
};

const HELP = `GSAM installs and updates addons on CS2 and FiveM servers.
Run it in your server's main folder.

${Object.entries(COMMANDS)
  .map(
    ([name, { word = "", help }]) =>
      `  ${`gsam ${name} ${word}`.padEnd(20)}  ${help}`,
  )
  .join("\n")}

GSAM's addon list says where addons come from. It doesn't mean their code was checked for safety.`;

const terminal = new Terminal(process.stdout, process.stdin);

function parse(): {
  values: { help?: boolean; version?: boolean };
  positionals: string[];
} {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    throw new GsamError(
      `${(error as Error).message}\nSee all commands with: gsam --help`,
    );
  }
}

function findCommand(name: string, words: string[]): Command {
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command)
    throw new GsamError(
      `There is no command named "${name}". See all commands with: gsam --help`,
    );
  if (command.word?.startsWith("<") && !words[0])
    throw new GsamError(`Which addon? Use: gsam ${name} ${command.word}`);
  if (words.length > 1 || (words[0] && !command.word)) {
    throw new GsamError(
      `Too many words after gsam ${name}. See how to use it with: gsam --help`,
    );
  }

  return command;
}

function createContext(): Context {
  if (process.platform !== "win32" && process.platform !== "linux") {
    throw new GsamError("GSAM only works on Windows and Linux servers.");
  }

  return {
    root: process.cwd(),
    os: process.platform === "win32" ? "windows" : "linux",
    fetch,
    registry: process.env.GSAM_REGISTRY || REGISTRY,
    githubToken: process.env.GITHUB_TOKEN,
    log: terminal.log,
    progress: terminal.progress,
    confirm: terminal.confirm,
  };
}

/**
 * Only a command that has the lock may undo a change that was cut off. Without
 * it, the change can still be going on.
 */
async function runCommand(
  { run, changes }: Command,
  context: Context,
  word: string,
): Promise<void> {
  const { root } = context;
  if (!changes) {
    if (isInterrupted(root) && !isLockedByOther(root))
      logWarning(
        context,
        "The last change was cut off, so this can be wrong. Undo it with: gsam doctor",
      );
    return run(context, word);
  }
  await withLock(root, async () => {
    if (recover(root))
      logWarning(context, "The last change was cut off, so GSAM undid it.");
    await run(context, word);
  });
}

async function main(): Promise<void> {
  const {
    values,
    positionals: [name, ...words],
  } = parse();
  if (values.version) {
    const { version } = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    console.log(version);
    return;
  }
  if (values.help || !name) {
    console.log(HELP);
    return;
  }

  const command = findCommand(name, words);
  const context = createContext();
  if (leaveRoot(context.root))
    logWarning(context, "Running as the owner of this folder instead of root.");
  await runCommand(command, context, words[0] ?? "");
}

// Whoever reads the output may stop early, such as `gsam list | head -1`.
// Finish the command anyway.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
});

try {
  await main();
} catch (error) {
  terminal.endLine();

  const { code, path, message, syscall } = error as NodeJS.ErrnoException;
  const fail = (text: string) =>
    console.error(`${MARK.problem} ${toPrintable(text)}`);
  if (error instanceof SeveralProblems)
    for (const problem of error.problems) fail(problem);
  else if (error instanceof GsamError) fail(message);
  else if (code === "EACCES" || code === "EPERM")
    fail(`You don't have permission to use ${path}.`);
  else if (syscall) fail(explainDiskError(error));
  else
    console.error(
      `${MARK.problem} GSAM ran into a bug. Please report this:\n`,
      error,
    );

  process.exitCode = 1;
} finally {
  terminal.close();
}
