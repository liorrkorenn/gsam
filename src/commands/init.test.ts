import assert from "node:assert/strict";
import { test } from "node:test";
import { GAMEINFO, World } from "../testing/world.ts";
import { init } from "./init.ts";

test("init creates only gsam.json, and only once", async (t) => {
  const world = new World(t);
  world.write("server.cfg", ""); // FiveM also has a resources folder.
  await world.fails(init, "", /no CS2 or FiveM server here/);
  world.write("game/csgo/gameinfo.gi", GAMEINFO);
  assert.match(await world.run(init), /Found a CS2 server/);
  assert.deepEqual(world.manifest(), { game: "cs2", os: "linux", addons: {} });
  const { "gsam.json": _, ...others } = world.snapshot();
  assert.deepEqual(others, {
    "game/csgo/gameinfo.gi": GAMEINFO,
    "server.cfg": "",
  });
  await world.fails(init, "", /already set up/);
});

test("init lists addons that are already there", async (t) => {
  const fivem = new World(t);
  fivem.write("server.cfg", "");
  fivem.write("resources/[system]/chat/fxmanifest.lua", "");
  assert.match(
    await fivem.run(init),
    /Found a FiveM server[\s\S]*Found 1 addon GSAM didn't install: chat\n/,
  );
  assert.equal(fivem.manifest().game, "fivem");

  const cs2 = new World(t);
  cs2.write("game/csgo/gameinfo.gi", GAMEINFO);
  const addons = "game/csgo/addons";
  cs2.write(`${addons}/metamod/bin/server.so`, "");
  cs2.write(`${addons}/counterstrikesharp/bin/api.so`, "");
  cs2.write(`${addons}/counterstrikesharp/plugins/MyPlugin/MyPlugin.dll`, "");
  cs2.write(`${addons}/counterstrikesharp/plugins/Removed/data.db`, "");
  assert.match(
    await cs2.run(init),
    /Found 3 addons .*: counterstrikesharp, metamod, MyPlugin\n/,
  );
});
