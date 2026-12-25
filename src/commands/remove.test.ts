import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  CFG,
  cs2World,
  GAMEINFO,
  PLUGIN,
  SERVER_CFG,
  World,
} from "../testing/world.ts";
import { add } from "./add.ts";
import { remove } from "./remove.ts";
import { rollback } from "./rollback.ts";
import { update } from "./update.ts";

const MINE = "game/csgo/addons/sharp/plugins/mine/mine.dll";

async function matchWorld(t: TestContext): Promise<World> {
  const world = cs2World(t);
  await world.run(add, "match", "enter");
  world.write(`${PLUGIN}/stats.db`, "stats");
  world.write(`${CFG}/made-by-addon.json`, "{}");
  world.write(MINE, "mine");
  return world;
}

test("remove deletes only GSAM's files and keeps configs and data", async (t) => {
  const world = await matchWorld(t);
  const output = await world.run(remove, "match", "enter", "enter");
  assert.match(output, /Kept its configs and data/);
  assert.match(output, /No longer needed by other addons: sharp, metamod/);
  assert.ok(!world.has(`${PLUGIN}/match.dll`));
  assert.equal(world.read(`${PLUGIN}/stats.db`), "stats");
  assert.ok(world.has(`${CFG}/config.cfg`));
  assert.ok(world.has(MINE));
  assert.deepEqual(Object.keys(world.versions()), ["metamod", "sharp"]);
});

test("remove deletes configs, data and empty folders when asked, after its last question", async (t) => {
  const world = await matchWorld(t);
  // The second question gets no answer, like Ctrl+C.
  const unanswered = /unexpected question: Keep them/;
  await world.fails(remove, "match", unanswered, "enter");
  await world.run(remove, "match", "enter", "no");
  assert.ok(!world.has(PLUGIN));
  assert.ok(!world.has("game/csgo/cfg"));
  assert.ok(world.has(MINE));
});

test("remove warns when another addon needs it, but still can", async (t) => {
  const world = await matchWorld(t);
  assert.match(
    await world.run(remove, "sharp", "yes"),
    /! match needs this and will stop working without it/,
  );
  // It has no configs or data to ask about.
  assert.deepEqual(world.questions, ["Continue?"]);
  assert.ok(!world.has("game/csgo/addons/sharp/api.dll"));
  assert.ok(world.has(`${PLUGIN}/match.dll`));
  await world.run(remove, "metamod", "yes");
  assert.equal(world.read("game/csgo/gameinfo.gi"), GAMEINFO);
});

test("remove takes ensure lines out of server.cfg", async (t) => {
  const world = new World(t, "fivem");
  for (const id of ["one", "two"]) {
    world.recipe(id, "fivem");
    world.release(id, "1.0", { "fxmanifest.lua": "" });
    await world.run(add, id, "enter");
  }
  await world.run(remove, "one", "enter");
  assert.match(world.read("server.cfg"), /\nensure two\n# gsam end/);
  assert.doesNotMatch(world.read("server.cfg"), /ensure one/);
  await world.run(remove, "two", "enter");
  assert.equal(world.read("server.cfg").trimEnd(), SERVER_CFG.trimEnd());
});

test("remove deletes an addon's own data, not that of an addon in the same folder", async (t) => {
  const own = "game/csgo/addons/sharp/own/sharp.db";
  for (const [id, data] of [
    ["sharp", "addons/sharp/plugins/**"],
    ["sharp", "addons/sharp/plugins/match/stats.db*"],
    ["match", "addons/sharp/plugins/**"],
  ] as const) {
    const world = cs2World(t);
    world.recipe("sharp", "cs2", {
      install: [{ from: "addons/" }],
      data: [data, "addons/sharp/own/**"],
      dependencies: { metamod: ">=2.0" },
    });
    await world.run(add, "match", "enter");
    world.write(`${PLUGIN}/stats.db`, "stats");
    world.write(own, "sharp");
    const output = await world.run(remove, id, "enter", "no");
    assert.equal(output.includes("stats.db"), id === "match");
    assert.equal(world.has(`${PLUGIN}/stats.db`), id === "sharp");
    assert.equal(world.has(own), id === "match");
  }
});

test("remove also deletes the configs saved for rollback, and keeps those of other addons", async (t) => {
  const world = new World(t, "cs2");
  for (const id of ["a", "b"]) {
    world.recipe(id, "cs2", { config: [`${id}/*.cfg`] });
    world.release(id, "1.0", { "x.cfg": `secret of ${id}` });
    await world.run(add, id, "enter");
    world.release(id, "2.0", { "x.cfg": "2" });
  }
  await world.run(update, "", "enter");
  const saved = (id: string) =>
    world
      .read(".gsam/previous.json")
      .includes(Buffer.from(`secret of ${id}`).toString("base64"));
  assert.ok(saved("a") && saved("b"));
  await world.run(remove, "a", "enter", "no");
  assert.ok(!saved("a") && saved("b"));
  await world.run(rollback, "", "enter");
  assert.equal(world.read("game/csgo/b/x.cfg"), "secret of b");

  await world.run(update, "", "enter");
  world.delete("game/csgo/b/x.cfg"); // Now there is nothing to ask about.
  await world.run(remove, "b", "enter");
  assert.ok(!world.has(".gsam/previous.json"));
});

test("remove ignores letter case when it looks for files of other addons", {
  skip: process.platform !== "win32",
}, async (t) => {
  const world = new World(t, "cs2");
  world.useWindows();
  world.recipe("a", "cs2", {
    install: [{ from: "./", to: "Shared/" }],
    data: ["Shared/**"],
  });
  world.recipe("b", "cs2", { install: [{ from: "./", to: "shared/" }] });
  for (const id of ["a", "b"]) {
    world.release(id, "1.0", { [`${id}.dll`]: id });
    await world.run(add, id, "enter");
  }
  await world.run(remove, "a", "enter", "no");
  assert.ok(!world.has("game/csgo/shared/a.dll"));
  assert.equal(world.read("game/csgo/shared/b.dll"), "b");
});

test("remove works when a file has the name of the addon's config folder", async (t) => {
  const world = new World(t, "cs2");
  world.recipe("one", "cs2", { config: ["cfg/one/**"] });
  world.release("one", "1.0", { "one.dll": "one" });
  world.write("game/csgo/cfg/one", "not a folder");
  await world.run(add, "one", "yes");
  await world.run(remove, "one", "yes");
  assert.ok(!world.has("game/csgo/one/one.dll"));
  assert.equal(world.read("game/csgo/cfg/one"), "not a folder");
});
