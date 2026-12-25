import assert from "node:assert/strict";
import { chmodSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { CFG, cs2World, MATCH_2, PLUGIN, World } from "../testing/world.ts";
import { add } from "./add.ts";
import { remove } from "./remove.ts";
import { rollback } from "./rollback.ts";
import { update } from "./update.ts";

async function updatedWorld(
  t: TestContext,
  beforeUpdate?: (world: World) => void,
): Promise<World> {
  const world = cs2World(t);
  await world.run(add, "match", "enter");
  world.release("match", "2.0", MATCH_2);
  beforeUpdate?.(world);
  await world.run(update, "", "enter");
  return world;
}

test("rollback puts everything back as it was before the last update", async (t) => {
  let before = {};
  const world = await updatedWorld(t, (each) => (before = each.snapshot()));
  world.write(`${PLUGIN}/stats.db`, "stats");
  const output = await world.run(rollback, "", "enter");
  assert.match(output, /match {2}2\.0 → 1\.0/);
  assert.doesNotMatch(output, /removed/);
  assert.deepEqual(world.snapshot(), {
    ...before,
    [`${PLUGIN}/stats.db`]: "stats",
  });
  assert.match(await world.run(rollback), /no update to undo/);
});

test("rollback restores the configs from before the update, and no others", async (t) => {
  const onlyLinux = process.platform !== "win32";
  // One looks like a copy that GSAM made. The other two are private, and have a
  // name GSAM can't save.
  const [json, old, secret, odd] = [
    `${CFG}/made-by-addon.json`,
    `${CFG}/maps.old`,
    `${CFG}/database.json`,
    `${CFG}/a:b.json`,
  ];
  const world = await updatedWorld(t, (each) => {
    for (const path of [json, old, secret]) each.write(path, "original");
    chmodSync(join(each.root, secret), 0o600);
    if (onlyLinux) each.write(odd, "original");
    each.delete(`${CFG}/warmup.cfg`);
  });
  assert.ok(!world.has(`${CFG}/warmup.cfg`));
  for (const path of [json, old, secret]) world.delete(path);
  await world.run(rollback, "", "enter");
  for (const path of [json, old, secret])
    assert.equal(world.read(path), "original", path);
  assert.ok(!world.has(`${CFG}/warmup.cfg`));
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 24");
  assert.equal(world.versions().match, "1.0");
  if (onlyLinux) {
    assert.equal(statSync(join(world.root, secret)).mode & 0o777, 0o600);
    assert.ok(world.has(odd));
  }
});

test("rollback keeps configs edited after the update, and never overwrites an .old file", async (t) => {
  const world = await updatedWorld(t);
  world.write(`${CFG}/config.cfg`, "rounds 5");
  world.write(`${CFG}/config.cfg.old`, "my backup");
  world.write(`${CFG}/warmup.cfg`, "time 5");
  const output = await world.run(rollback, "", "enter");
  assert.match(output, /old version is saved as config\.cfg\.old2/);
  assert.match(output, /old version is saved as warmup\.cfg\.old\W/);
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 5");
  assert.equal(world.read(`${CFG}/config.cfg.old`), "my backup");
  assert.equal(world.read(`${CFG}/config.cfg.old2`), "rounds 24");
  assert.equal(world.read(`${CFG}/warmup.cfg`), "time 5");
  assert.equal(world.read(`${CFG}/warmup.cfg.old`), "time 60");
});

test("rollback ignores the .new files of earlier updates", async (t) => {
  const world = await updatedWorld(t, (each) =>
    each.write(`${CFG}/config.cfg`, "mine"),
  );
  const config = { "cfg/match/config.cfg": "rounds 99" };
  world.release("match", "3.0", { ...MATCH_2, ...config });
  await world.run(update, "", "enter");
  assert.doesNotMatch(await world.run(rollback, "", "enter"), /You edited/);
  assert.ok(!world.has(`${CFG}/config.cfg.new.old`));
});

test("rollback restores a config that is a link", async (t) => {
  let canLink = true;
  const world = await updatedWorld(t, (each) => {
    const inWorld = (path: string) => join(each.root, path);
    each.write("shared.cfg", "my settings");
    each.delete(`${CFG}/config.cfg`);
    try {
      symlinkSync(inWorld("shared.cfg"), inWorld(`${CFG}/config.cfg`));
    } catch {
      canLink = false;
    }
  });
  if (!canLink) return t.skip("this user can't create links on Windows");
  world.write(`${CFG}/config.cfg`, "changed by 2.0");
  await world.run(rollback, "", "enter");
  assert.equal(world.read(`${CFG}/config.cfg.old`), "my settings");
});

test("rollback stops when the old release was deleted, and skips an addon that was removed", async (t) => {
  const world = await updatedWorld(t);
  world.deleteRelease("match", "1.0");
  await world.fails(rollback, "", /release of match was deleted/, "enter");
  await world.run(remove, "match", "enter", "enter");
  assert.match(
    await world.run(rollback),
    /Skipping match, because it was removed[\s\S]*nothing left to undo/,
  );
});

test("rollback removes a dependency that the update added, but not one that is still needed", async (t) => {
  for (const needed of [false, true]) {
    const world = new World(t, "cs2");
    const shared = {
      install: [{ from: "./", to: "shared/" }],
      config: ["shared/*.cfg"],
    };
    world.recipe("a", "cs2", shared);
    world.release("a", "1.0", {
      "a.dll": "1",
      ...(needed ? {} : { "lib.dll": "same" }),
    });
    await world.run(add, "a", "enter");
    const before = world.snapshot();
    // Going back to "a" 1.0 breaks this, but that doesn't matter when "lib"
    // goes away too.
    const needsNew = needed ? {} : { dependencies: { a: ">=2" } };
    world.recipe("lib", "cs2", { ...shared, ...needsNew });
    world.release("lib", "1.0", { "lib.dll": "same", "lib.cfg": "config" });
    world.recipe("a", "cs2", { ...shared, dependencies: { lib: "*" } });
    world.release("a", "2.0", { "a.dll": "2" });
    await world.run(update, "", "enter");
    if (needed) {
      world.recipe("c", "cs2", { dependencies: { lib: "*" } });
      world.release("c", "1.0", { "c.dll": "1" });
      await world.run(add, "c", "enter");
    }
    const output = await world.run(rollback, "", "enter");
    if (needed) {
      assert.deepEqual(world.versions(), { a: "1.0", lib: "1.0", c: "1.0" });
      assert.doesNotMatch(output, /lib/);
    } else {
      assert.match(output, /a {4}2\.0 → 1\.0\n {2}lib {2}1\.0 → removed/);
      assert.doesNotMatch(output, /may stop working/);
      assert.deepEqual(world.snapshot(), {
        ...before,
        "game/csgo/shared/lib.cfg": "config",
      });
    }
  }
});
