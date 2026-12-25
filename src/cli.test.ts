import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { World } from "./testing/world.ts";

const CLI = join(import.meta.dirname, "cli.ts");
const run = (world: World, args: string[], input = "") =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd: world.root,
    input,
    encoding: "utf8",
  });

test("help lists every command, and mistakes are explained", (t) => {
  const world = new World(t);
  const help = run(world, []);
  assert.equal(help.status, 0);
  assert.equal(run(world, ["add", "--help"]).stdout, help.stdout);
  assert.match(run(world, ["--version"]).stdout, /^\d+\.\d+\.\d+\n$/);
  const commands =
    "init search add remove update rollback install list doctor".split(" ");
  for (const name of commands)
    assert.ok(help.stdout.includes(`gsam ${name}`), name);
  for (const [args, message] of [
    [["fly"], /no command named "fly"/],
    [["add"], /Which addon\?/],
    [["list", "extra"], /Too many words/],
    [["add", "a", "b"], /Too many words/],
    [["list", "--wat"], /--wat/],
  ] as const) {
    const { status, stderr } = run(world, [...args]);
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.doesNotMatch(stderr, /\n\s+at /);
  }
});

test("problems with the disk aren't reported as bugs", (t) => {
  const world = new World(t, "cs2");
  world.delete("gsam.json");
  for (const [code, message] of [
    ["ENOSPC", "The disk is full."],
    ["EROFS", "Something went wrong: EROFS"],
  ]) {
    const script = `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      fs.writeFileSync = () => { throw Object.assign(new Error("${code}"), { code: "${code}", syscall: "open" }); };
      syncBuiltinESMExports();
    `;
    const { stderr } = spawnSync(
      process.execPath,
      [
        "--import",
        `data:text/javascript,${encodeURIComponent(script)}`,
        CLI,
        "init",
      ],
      { cwd: world.root, encoding: "utf8" },
    );
    assert.equal(stderr, `✖ ${message}\n`);
  }
});

/** A server where GSAM installed Metamod. */
function metamodWorld(t: TestContext): World {
  const world = new World(t);
  world.write("game/csgo/gameinfo.gi", "\tGame\tcsgo\n");
  assert.equal(run(world, ["init"]).status, 0);
  const recipe = {
    id: "metamod",
    name: "m",
    game: "cs2",
    description: "d",
    source: { repo: "a/b", tag: "{version}" },
    assets: { any: "a.zip" },
    install: [{ from: "a/", to: "a/" }],
    config: [],
    data: [],
    dependencies: {},
  };
  const locked = {
    version: "1.0",
    url: "https://example.com/a.zip",
    sha256: "a".repeat(64),
  };
  world.write(
    ".gsam/installed.json",
    JSON.stringify({
      format: 1,
      addons: { metamod: { ...locked, recipe, files: {} } },
    }),
  );
  return world;
}

test("answers can be piped in, and no answer means nothing changes", (t) => {
  const world = metamodWorld(t);
  const none = run(world, ["remove", "metamod"]);
  assert.match(none.stderr, /Cancelled/);
  // Enter means yes here.
  const yes = run(world, ["remove", "metamod"], "maybe\n\n");
  assert.match(
    yes.stdout,
    /Continue\? \(Y\/n\) Continue\? \(Y\/n\) .*Removed metamod/s,
  );
  assert.equal(yes.status, 0);
});

test("a second command that changes the server has to wait for the first", async (t) => {
  const world = metamodWorld(t);
  const first = spawn(process.execPath, [CLI, "remove", "metamod"], {
    cwd: world.root,
  });
  await once(first.stdout, "data");
  const seconds = ["add x", "remove metamod", "update", "rollback"]
    .concat("install", "doctor")
    .map((command) => run(world, command.split(" "), "y\n"));
  const list = run(world, ["list"]);
  first.stdin.end("y\n");
  const [status] = (await once(first, "close")) as [number];
  for (const { stderr } of seconds)
    assert.match(stderr, /Another gsam command is running/);
  assert.match(list.stdout, /metamod {2}1\.0/);
  assert.equal(status, 0);
  assert.ok(!world.has(`.gsam/lock.${first.pid}`));
});

test("a change that was cut off is only undone by commands that change the server", (t) => {
  const world = metamodWorld(t);
  world.write("a.dll", "new");
  world.write(".gsam/tmp/0", "old");
  world.interrupt([{ path: "a.dll", backup: ".gsam/tmp/0" }]);
  const lock = `.gsam/lock.${process.pid}`;
  world.write(lock, "held"); // Another process is still making the change.
  assert.doesNotMatch(run(world, ["list"]).stdout, /cut off/);
  world.delete(lock);
  assert.match(run(world, ["list"]).stdout, /cut off.*gsam doctor/);
  assert.equal(world.read("a.dll"), "new");
  const { stdout } = run(world, ["remove", "metamod"]);
  assert.match(stdout, /cut off, so GSAM undid it/);
  assert.equal(world.read("a.dll"), "old");
});

test("Ctrl+C releases the lock", (t) => {
  const world = metamodWorld(t);
  // Windows can't send Ctrl+C to one process, so this raises the signal from
  // inside.
  const lock = pathToFileURL(join(import.meta.dirname, "server/lock.ts")).href;
  const script = `
    const { withLock } = await import(${JSON.stringify(lock)});
    await withLock(".", async () => { process.emit("SIGINT"); await new Promise((done) => setTimeout(done, 5000)); });
  `;
  const { status, pid } = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: world.root },
  );
  assert.equal(status, 130);
  assert.ok(!world.has(`.gsam/lock.${pid}`));
  assert.ok(world.has(".gsam/installed.json"));
});

test("a program that stops reading the output early doesn't break the command", async (t) => {
  const world = metamodWorld(t);
  const child = spawn(process.execPath, [CLI, "remove", "metamod"], {
    cwd: world.root,
  });
  let errors = "";
  child.stderr.on("data", (data) => {
    errors += data;
  });
  await once(child.stdout, "data");
  child.stdout.destroy();
  child.stdin.end("y\n");
  const [status] = (await once(child, "close")) as [number];
  assert.equal(errors, "");
  assert.equal(status, 0);
  assert.deepEqual(JSON.parse(world.read(".gsam/installed.json")).addons, {});
  assert.ok(!world.has(`.gsam/lock.${child.pid}`));
});
