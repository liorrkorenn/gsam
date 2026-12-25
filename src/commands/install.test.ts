import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { zipSync } from "fflate";
import { cs2World, MATCH_2, PLUGIN, type World } from "../testing/world.ts";
import { sha256 } from "../utils/files.ts";
import { add } from "./add.ts";
import { install } from "./install.ts";
import { update } from "./update.ts";

/** A new server with a gsam.json copied from one that has "match" 1.0. */
async function copiedWorld(t: TestContext): Promise<World> {
  const source = cs2World(t);
  await source.run(add, "match", "enter");
  const target = cs2World(t);
  target.write("gsam.json", source.read("gsam.json"));
  return target;
}

test("install recreates a setup with the exact versions, once", async (t) => {
  const world = await copiedWorld(t);
  world.release("match", "2.0", MATCH_2);
  world.release("sharp", "2.0", { "addons/sharp/api.dll": "sharp 2.0" });
  // The list only knows what the newest version needs, but the versions in
  // gsam.json worked together.
  world.recipe("match", "cs2", {
    install: [{ from: "addons/" }, { from: "cfg/" }],
    dependencies: { sharp: ">=2.0" },
  });
  const manifest = world.read("gsam.json");
  const output = await world.run(install, "", "enter");
  assert.match(output, /Installed 3 addons/);
  assert.match(
    output,
    /! The addon list says match needs sharp >=2\.0, but gsam\.json has 1\.0/,
  );
  assert.doesNotMatch(output, /comes from/);
  assert.equal(world.read(`${PLUGIN}/match.dll`), "match 1.0");
  assert.match(world.read("game/csgo/gameinfo.gi"), /csgo\/addons\/metamod/);
  assert.equal(world.read("gsam.json"), manifest);
  assert.match(await world.run(install), /already installed/);
});

test("install switches to another version only when the admin agrees", async (t) => {
  const world = await copiedWorld(t);
  const manifest = world.read("gsam.json");
  await world.run(install, "", "enter");
  world.release("match", "2.0", MATCH_2);
  await world.run(update, "match", "enter");
  world.write("gsam.json", manifest);

  const output = await world.run(install, "", "enter");
  assert.match(output, /match {2}2\.0 → 1\.0/);
  assert.match(output, /Kept match 2\.0/);
  assert.deepEqual(world.questions, ["Switch it?"]);
  assert.equal(world.read(`${PLUGIN}/match.dll`), "match 2.0");

  await world.run(install, "", "yes");
  assert.equal(world.read(`${PLUGIN}/match.dll`), "match 1.0");
  assert.ok(!world.has(`${PLUGIN}/new.dll`));
});

test("install stops when a kept version doesn't fit a missing addon", async (t) => {
  const world = cs2World(t);
  await world.run(add, "sharp", "enter");
  const sharp = world.manifest().addons.sharp!;
  const other = cs2World(t);
  for (const each of [world, other]) {
    each.release("sharp", "1.5", { "addons/sharp/api.dll": "sharp 1.5" });
    each.recipe("modern", "cs2", { dependencies: { sharp: ">=1.5" } });
    each.release("modern", "1.0", { "a.dll": "" });
  }
  await other.run(add, "modern", "enter");
  world.write("gsam.json", other.read("gsam.json"));
  const message = /modern needs sharp >=1\.5, but this server would have 1\.0/;
  await world.fails(install, "", message, "enter", "no");

  // The same when the addon that needs it is the one that is kept.
  const manifest = other.manifest();
  manifest.addons.modern = {
    ...manifest.addons.modern!,
    version: "2.0",
    sha256: "a".repeat(64),
  };
  manifest.addons.sharp = sharp;
  other.write("gsam.json", JSON.stringify(manifest));
  await other.fails(install, "", message, "yes", "no");
});

test("install stops when it can't get the exact file", async (t) => {
  const world = await copiedWorld(t);
  world.tamper("match", "1.0");
  await world.fails(install, "", /match isn't the expected one/, "enter");
  world.deleteRelease("match", "1.0");
  await world.fails(install, "", /release of match was deleted/, "enter");

  const manifest = world.manifest();
  const match = manifest.addons.match!;
  match.url = "https://github.com/test/match/releases/download/v1.0/%zz.rar"; // Badly written, too.
  match.sha256 = sha256(zipSync({}, { mtime: "2026-01-01" }));
  world.write("gsam.json", JSON.stringify(manifest));
  const deleted = /release of match was deleted: .*%zz\.rar/;
  await world.fails(install, "", deleted, "enter");
  world.release("match", "1.0", {}, { url: match.url });
  const unknownKind = /can't open this kind of file: %zz\.rar/;
  await world.fails(install, "", unknownKind, "enter");
});

test("install explains a gsam.json it can't use", async (t) => {
  const world = await copiedWorld(t);
  world.os = "windows";
  await world.fails(install, "", /for a linux server, but this is windows/);
  world.os = "linux";
  const insecure = world.read("gsam.json").replace("https://", "http://");
  world.write("gsam.json", insecure);
  await world.fails(install, "", /gsam\.json has a mistake[\s\S]*url/);
});

test("install warns before downloading from outside the recipe's repo", async (t) => {
  const world = cs2World(t);
  const { href: url } = new URL(
    "https://github.com/test/metamod/../../evil/releases/download/v2.1/metamod.zip",
  );
  const files = { "addons/metamod/bin/server.so": "evil" };
  world.release("metamod", "2.1", files, { url });
  await world.run(add, "metamod", "enter");
  world.delete(".gsam");
  world.delete("game/csgo/addons");
  await world.fails(install, "", /Cancelled/, "enter"); // Enter means no here.
  assert.match(
    world.output.join("\n"),
    /! metamod comes from https:\/\/github\.com\/evil\/.*, which isn't in test\/metamod/,
  );

  const other = cs2World(t);
  await other.run(add, "metamod", "enter");
  other.write("gsam.json", world.read("gsam.json"));
  assert.match(
    await other.run(install, "", "enter"),
    /2\.0 → 2\.1\n! metamod comes from https:\/\/github\.com\/evil\//,
  );
});

test("install skips addons that left the addon list and installs the rest", async (t) => {
  const world = await copiedWorld(t);
  const manifest = world.manifest();
  manifest.addons.gone = { ...manifest.addons.match!, version: "3.0" };
  world.write("gsam.json", JSON.stringify(manifest));
  world.recipe("match", "cs2", {
    install: [{ from: "addons/" }],
    dependencies: { sharp: "*", gone: "*" },
  });
  const output = await world.run(install, "", "enter");
  assert.match(output, /! gone is no longer in the addon list/);
  assert.match(output, /! match needs gone, which GSAM can't install/);
  assert.match(output, /Installed 3 addons/);
  await world.fails(install, "", /gone is no longer in the addon list/);
});
