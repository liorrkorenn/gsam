import assert from "node:assert/strict";
import { test } from "node:test";
import { cs2World, World } from "../testing/world.ts";
import { add } from "./add.ts";
import { search } from "./search.ts";

test("search matches IDs, names and descriptions in any case", async (t) => {
  const world = cs2World(t);
  world.recipe("cards", "cs2", {
    name: "Player Cards",
    description: "Shows a MATCH summary.",
  });
  assert.match(
    await world.run(search, "Match"),
    /^ {2}cards .*\n {2}match .*\n\nInstall/,
  );
  assert.match(await world.run(search, "player c"), /^ {2}cards /);
  assert.match(await world.run(search, "zzz"), /No addons match "zzz"/);
});

test("search shows this game's addons that this GSAM can install, and marks installed ones", async (t) => {
  const world = cs2World(t);
  world.recipe("inventory", "fivem");
  world.recipe("futuristic", "cs2", { unknownField: true });
  await world.run(add, "metamod", "enter");
  const output = await world.run(search);
  assert.match(output, /metamod +installed +The metamod addon/);
  assert.equal(output.match(/installed/g)?.length, 1);
  assert.doesNotMatch(output, /inventory|futuristic/);
  await world.fails(add, "futuristic", /needs a newer version of GSAM/);
  world.recipe("fan", "cs2", { dependencies: { futuristic: "*" } });
  const why =
    /: fan needs futuristic, and futuristic needs a newer version of GSAM/;
  await world.fails(add, "fan", why);
});

test("search without a gsam.json shows both games", async (t) => {
  const world = new World(t);
  world.recipe("match", "cs2");
  world.recipe("inventory", "fivem");
  const output = await world.run(search);
  assert.match(output, /match +CS2/);
  assert.match(output, /inventory +FiveM/);
});
