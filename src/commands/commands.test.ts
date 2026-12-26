// What all commands have in common.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Answer,
  type Command,
  cs2World,
  MATCH_2,
  World,
} from "../testing/world.ts";
import { add } from "./add.ts";
import { doctor } from "./doctor.ts";
import { install } from "./install.ts";
import { list } from "./list.ts";
import { remove } from "./remove.ts";
import { rollback } from "./rollback.ts";
import { update } from "./update.ts";

/**
 * Checks that each step goes up from start to finish, and that the steps come
 * in this order.
 */
function checkProgress(world: World, labels: string[]): void {
  const seen = new Set(world.progress.map(({ label }) => label));
  assert.deepEqual([...seen], labels);
  for (const label of labels) {
    const steps = world.progress.filter((progress) => progress.label === label);
    const done = steps.map((step) => step.done);
    const sorted = [...done].sort((a, b) => a - b);
    const totals = new Set(steps.map(({ total }) => total));
    assert.deepEqual(done, sorted, label);
    assert.deepEqual([...totals], [done.at(-1)], `${label} didn't finish`);
  }
}

test("commands change nothing after a no, and show their progress after a yes", async (t) => {
  const world = cs2World(t);
  const check = async (
    command: Command,
    name: string,
    steps: string[],
    ...answers: Answer[]
  ) => {
    await world.fails(command, name, /Cancelled/, "no");
    await world.run(command, name, ...answers);
    checkProgress(world, steps);
  };
  await check(add, "match", ["Downloading", "Installing"], "enter");
  const manifest = world.read("gsam.json");
  world.release("match", "2.0", MATCH_2);
  await check(update, "", ["Downloading", "Updating"], "enter");
  await check(rollback, "", ["Downloading", "Rolling back"], "enter");
  await check(remove, "match", ["Removing"], "enter", "enter");
  world.write("gsam.json", manifest);
  await check(install, "", ["Downloading", "Installing"], "enter");
});

test("commands need gsam init first", async (t) => {
  for (const command of [add, doctor, install, list, remove, rollback, update])
    await new World(t).fails(command, "match", /Run `gsam init` first/);
});

test("commands stop when gsam.json is from a server of another game", async (t) => {
  const world = new World(t, "fivem");
  world.write("gsam.json", cs2World(t).read("gsam.json"));
  for (const command of [add, doctor, install, list, remove, rollback, update])
    await world.fails(
      command,
      "match",
      /is for a CS2 server, but this is a FiveM/,
    );
});

test("commands point out an installed addon whose files are gone, and add offers to fix it", async (t) => {
  const world = cs2World(t);
  await world.run(add, "sharp", "enter");
  world.delete("game/csgo/addons/sharp");
  await world.fails(add, "mach", /no addon named "mach"/);
  for (const [command, name, answers] of [
    [list, "", []],
    [install, "", []],
    [update, "", []],
    [add, "sharp", ["no"]],
  ] as const)
    assert.match(
      await world.run(command, name, ...answers),
      /! sharp is missing 1 file\. Put it back with: gsam doctor(?![\s\S]*sharp 1\.0 is already)/,
    );
  const output = await world.run(add, "match", "enter", "enter", "enter");
  assert.deepEqual(world.questions, [
    "Run gsam doctor now?",
    "Fix it?",
    "Continue?",
  ]);
  assert.match(output, /✔ Fixed\n[\s\S]*✔ Installed 1 addon\n/);
  assert.ok(world.has("game/csgo/addons/sharp/api.dll"));

  world.delete("game/csgo/addons/sharp/api.dll");
  assert.match(
    await world.run(add, "sharp", "enter", "enter"),
    /✔ Fixed\n.*Restart.*$/,
  );
});

test("commands delete an addon's cache when they change its files", async (t) => {
  const world = new World(t, "cs2");
  const note = "game/csgo/x/data.etag";
  world.recipe("x", "cs2");
  world.release("x", "1.0", { "data.json": "1.0" });
  await world.run(add, "x", "enter");
  world.recipe("x", "cs2", { cache: ["x/data.etag"] });
  world.release("x", "2.0", { "data.json": "2.0" });
  for (const [command, name] of [
    [update, ""],
    [rollback, ""],
    [update, ""],
    [doctor, ""],
    [remove, "x"],
  ] as const) {
    world.write(note, "The addon downloaded a newer data.json");
    await world.run(list);
    assert.ok(world.has(note));
    if (command === doctor) world.delete("game/csgo/x/data.json");
    await world.run(command, name, "enter");
    assert.ok(!world.has(note), command.name);
  }
});

test("commands explain names they don't know", async (t) => {
  const world = cs2World(t);
  await world.run(add, "metamod", "enter");
  world.recipe("shop", "cs2", { dependencies: { lib: "*" } });
  world.recipe("mall", "cs2", { dependencies: { shop: "*" } });
  world.recipe("cars", "fivem");
  for (const [command, name, message] of [
    [add, "shop", /: shop needs lib, which isn't in the addon list\.$/],
    [add, "mall", /shop needs lib, which/],
    [add, "mach", /no addon named "mach"\. Did you mean: match\?/],
    [add, "arp", /Did you mean: sharp\?/],
    [add, "cars", /cars is for FiveM, and this is a CS2 server/],
    [remove, "mine", /GSAM didn't install "mine"/],
    [update, "other", /"other" isn't installed/],
    // Every JavaScript object has something with this name.
    [add, "constructor", /no addon named "constructor"/],
    [remove, "constructor", /GSAM didn't install "constructor"/],
    [update, "constructor", /"constructor" isn't installed/],
  ] as const)
    await world.fails(command, name, message);
});
