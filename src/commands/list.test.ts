import assert from "node:assert/strict";
import { test } from "node:test";
import { cs2World, World } from "../testing/world.ts";
import { add } from "./add.ts";
import { list } from "./list.ts";

test("list shows versions and what needs what, without using the internet", async (t) => {
  const world = cs2World(t);
  await world.run(add, "match", "enter");
  const before = world.snapshot();
  const output = await world.run(list);
  assert.equal(
    output,
    [
      "CS2 server, 3 addons\n",
      "  metamod  2.0  needed by sharp",
      "  sharp    1.0  needed by match",
      "  match    1.0",
    ].join("\n"),
  );
  assert.deepEqual(world.requests, []);
  assert.deepEqual(world.snapshot(), before);

  // Another GSAM version can write fields that this one doesn't know.
  const state = JSON.parse(world.read(".gsam/installed.json"));
  state.later = state.addons.match.later = "new";
  state.addons.match.recipe.later = "new";
  world.write(".gsam/installed.json", JSON.stringify(state));
  assert.equal(await world.run(list), output);
  state.format = 2;
  world.write(".gsam/installed.json", JSON.stringify(state));
  await world.fails(list, "", /installed\.json[\s\S]*another version of GSAM/);
});

test("list points out differences from gsam.json", async (t) => {
  const world = cs2World(t);
  await world.run(add, "sharp", "enter");
  const manifest = world.manifest();
  manifest.addons.sharp = {
    ...manifest.addons.sharp!,
    version: "1.1",
    sha256: "a".repeat(64),
  };
  manifest.addons.extra = manifest.addons.metamod!;
  delete manifest.addons.metamod;
  world.write("gsam.json", JSON.stringify(manifest));
  const output = await world.run(list);
  assert.match(output, /metamod +2\.0 +not in gsam\.json/);
  assert.match(output, /sharp +1\.0 +gsam\.json says 1\.1, run: gsam install/);
  assert.match(output, /extra +2\.0 +not installed, run: gsam install/);
});

test("list says so when there are no addons", async (t) => {
  const world = new World(t, "cs2");
  world.write("gsam.json", `\uFEFF${world.read("gsam.json")}`); // Some Windows tools add this mark.
  assert.match(await world.run(list), /No addons are installed yet/);
});
