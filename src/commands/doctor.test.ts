import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { CFG, cs2World, GAMEINFO, PLUGIN, World } from "../testing/world.ts";
import { Cancelled } from "../utils/errors.ts";
import { add } from "./add.ts";
import { doctor } from "./doctor.ts";
import { remove } from "./remove.ts";

const SHARP = "game/csgo/addons/sharp/api.dll";

async function matchWorld(t: TestContext): Promise<World> {
  const world = cs2World(t);
  await world.run(add, "match", "enter");
  return world;
}

test("doctor finds no problems on a healthy server, and fixes gameinfo.gi after a game update", async (t) => {
  const world = await matchWorld(t);
  assert.match(
    await world.run(doctor),
    /^✔ All addon files.*\n✔ All dependencies.*\n✔ .*gameinfo\.gi is right\nNo problems found/,
  );
  assert.deepEqual(world.requests, [], "it used the internet");

  const good = world.snapshot();
  world.write("game/csgo/gameinfo.gi", GAMEINFO);
  const broken = world.snapshot();
  await world.run(doctor, "", "no");
  assert.deepEqual(world.snapshot(), broken);
  assert.match(
    await world.run(doctor, "", "enter"),
    /missing the Metamod line[\s\S]*Fixed/,
  );
  assert.deepEqual(world.snapshot(), good);
});

test("doctor puts back missing files and dependencies, and leaves configs alone", async (t) => {
  const world = await matchWorld(t);
  world.delete(`${PLUGIN}/match.dll`);
  world.delete(`${CFG}/warmup.cfg`);
  world.write(`${CFG}/config.cfg`, "rounds 16");
  assert.match(
    await world.run(doctor, "", "enter"),
    /match is missing 1 file\n/,
  );
  assert.equal(world.read(`${PLUGIN}/match.dll`), "match 1.0");
  assert.ok(!world.has(`${CFG}/warmup.cfg`));
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 16");

  // Without the whole addon, its configs weren't deleted on purpose.
  world.delete(PLUGIN);
  world.delete(CFG);
  await world.run(doctor, "", "enter");
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 24");
  assert.ok(world.has(`${CFG}/warmup.cfg`));

  world.delete(SHARP);
  const output = await world.run(doctor, "", "enter");
  assert.match(output, /✖ sharp is missing 1 file, and match needs it\n/);
  assert.doesNotMatch(output, /All dependencies are installed/);
  assert.ok(world.has(SHARP));

  await world.run(remove, "sharp", "enter");
  assert.match(
    await world.run(doctor, "", "enter"),
    /match needs sharp >=1\.0, which isn't installed[\s\S]*Installed sharp 1\.0/,
  );
  assert.ok(world.has(SHARP));
});

test("doctor fixes the order of ensure lines, and never starts a resource twice", async (t) => {
  const world = new World(t, "fivem");
  world.recipe("shop", "fivem", { dependencies: { lib: "*" } });
  world.recipe("lib", "fivem", { ensure: ["require", "lib"] });
  world.release("shop", "1.0", { "fxmanifest.lua": "" });
  world.release("lib", "1.0", { "fxmanifest.lua": "" });
  await world.run(add, "shop", "enter");
  const good = world.read("server.cfg");
  world.write(
    "server.cfg",
    good.replace("ensure lib\nensure shop", "ensure shop\nensure lib"),
  );
  assert.match(await world.run(doctor, "", "enter"), /wrong order/);
  assert.equal(world.read("server.cfg"), good);

  await world.run(remove, "lib", "enter");
  world.write("resources/[ox]/require/fxmanifest.lua", "by hand");
  const message = /Couldn't install lib: These folders .*\n.*\[ox\]\/require/;
  await world.fails(doctor, "", message, "enter");
});

test("doctor points out addons in gsam.json that aren't installed", async (t) => {
  const source = await matchWorld(t);
  const world = cs2World(t);
  world.write("gsam.json", source.read("gsam.json"));
  const output = await world.run(doctor);
  assert.match(
    output,
    /✖ 3 addons in gsam\.json aren't installed\. Install with: gsam install/,
  );
  assert.doesNotMatch(output, /No problems found/);
});

test("doctor fixes the rest when it can't fix one addon", async (t) => {
  for (const [breakIt, message] of [
    [
      (world: World) => {
        world.delete(PLUGIN);
        world.deleteRelease("match", "1.0");
      },
      /Couldn't repair match: The release of match was deleted/,
    ],
    [
      (world: World) => {
        world.delete(PLUGIN);
        world.write(PLUGIN, "mine");
      },
      /Couldn't repair match: There is a file at .*plugins\/match, where a folder has to go/,
    ],
    [
      async (world: World) => {
        await world.run(remove, "sharp", "enter");
        world.deleteRelease("sharp", "1.0");
      },
      /Couldn't install sharp: The release of sharp was deleted/,
    ],
  ] as const) {
    const world = await matchWorld(t);
    const good = world.read("game/csgo/gameinfo.gi");
    await breakIt(world);
    world.write("game/csgo/gameinfo.gi", GAMEINFO);
    world.delete("game/csgo/addons/metamod");
    const output = await world.run(doctor, "", "enter");
    assert.match(output, message);
    assert.match(output, /✔ Fixed the rest/);
    assert.doesNotMatch(output, /Nothing was changed/);
    assert.equal(world.read("game/csgo/gameinfo.gi"), good);
    assert.ok(world.has("game/csgo/addons/metamod/bin/server.so"));
    await world.fails(doctor, "", message, "enter");
  }
});

test("doctor asks before it changes a version in gsam.json", async (t) => {
  const world = await matchWorld(t);
  const manifest = world.read("gsam.json");
  await world.run(remove, "sharp", "enter");
  world.write("gsam.json", manifest);
  world.release("sharp", "1.5", { "addons/sharp/api.dll": "sharp 1.5" });
  world.write("game/csgo/gameinfo.gi", GAMEINFO);

  const closePrompt = async (question: string) => {
    if (question === "Continue?") throw new Cancelled();
    return true;
  };
  await world.fails(
    (context) => doctor({ ...context, confirm: closePrompt }),
    "",
    /Cancelled/,
  );

  const output = await world.run(doctor, "", "enter", "no");
  assert.match(
    output,
    /! gsam\.json has sharp 1\.0, and this changes it to 1\.5[\s\S]*✔ Fixed the rest/,
  );
  assert.doesNotMatch(output, /Nothing was changed/);
  assert.equal(world.versions().sharp, "1.0");
  await world.run(doctor, "", "enter", "yes");
  assert.equal(world.versions().sharp, "1.5");
});

test("doctor says what it installed when it can't fix the other problems", async (t) => {
  const world = new World(t, "fivem");
  world.recipe("lib", "fivem");
  world.recipe("shop", "fivem", { dependencies: { lib: "*" } });
  world.recipe("map", "fivem");
  for (const id of ["lib", "shop", "map"])
    world.release(id, "1.0", { "main.lua": id });
  for (const id of ["shop", "map"]) await world.run(add, id, "enter");
  await world.run(remove, "lib", "enter");
  world.delete("resources/[gsam]/map");
  world.failing = "Fixing";
  const output = await world.run(doctor, "", "enter");
  assert.match(
    output,
    /✖ Couldn't fix the other problems: [\s\S]*Installed lib 1\.0/,
  );
  assert.doesNotMatch(output, /Everything was undone/);
  assert.ok(world.has("resources/[gsam]/lib/main.lua"));

  world.delete("resources/[gsam]/shop");
  world.deleteRelease("shop", "1.0");
  const both = /Couldn't repair shop: [\s\S]*Couldn't fix the other problems: /;
  await world.fails(doctor, "", both, "enter");
});
