import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { World } from "../testing/world.ts";
import { withLock } from "./lock.ts";

test("only one command runs at a time, and its lock stays", async (t) => {
  const world = new World(t);
  const other = `.gsam/lock.${process.ppid}`;
  world.write(other, "held");
  await assert.rejects(
    withLock(world.root, async () => assert.fail("it ran")),
    /Another gsam command is running/,
  );
  assert.deepEqual(Object.keys(world.snapshot()), [other]);
});

test("locks left behind by crashes are cleaned up", async (t) => {
  const world = new World(t);
  const { pid } = spawnSync(process.execPath, ["--version"]);
  for (const name of [pid, "", "x"]) world.write(`.gsam/lock.${name}`, "");
  let ran = false;
  await withLock(world.root, async () => {
    ran = true;
    assert.ok(world.has(`.gsam/lock.${process.pid}`));
  });
  assert.ok(ran);
  assert.ok(!world.has(".gsam"));

  // A lock that can't be deleted doesn't turn a finished command into a failed
  // one.
  await withLock(world.root, async () => {
    world.delete(`.gsam/lock.${process.pid}`);
    world.write(`.gsam/lock.${process.pid}/a`, "");
  });
});

test("when commands start together, one of them runs", async (t) => {
  const world = new World(t);
  const script = `
    const { withLock } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "lock.ts")).href)});
    const { mkdirSync, rmdirSync } = await import("node:fs");
    while (Date.now() < Number(process.argv[1]));
    await withLock(".", async () => {
      mkdirSync("busy"); // Fails if another one is running.
      await new Promise((done) => setTimeout(done, 100));
      rmdirSync("busy");
      console.log("ran");
    }).catch((error) => console.log(error.message));
  `;
  for (let round = 0; round < 3; round++) {
    const start = `${Date.now() + 700}`;
    const outputs = await Promise.all(
      Array.from({ length: 4 }, async () => {
        const child = spawn(
          process.execPath,
          ["--input-type=module", "-e", script, start],
          { cwd: world.root },
        );
        let output = "";
        for await (const chunk of child.stdout) output += chunk;
        return output;
      }),
    );
    assert.ok(outputs.includes("ran\n"), outputs.join());
    for (const output of outputs)
      assert.match(output, /^ran\n$|Another gsam command/);
  }
});
