import assert from "node:assert/strict";
import { statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";
import { type Header, pack } from "tar-stream";
import { CFG, cs2World, GAMEINFO, PLUGIN, World } from "../testing/world.ts";
import { add } from "./add.ts";
import { doctor } from "./doctor.ts";
import { install } from "./install.ts";
import { remove } from "./remove.ts";

test("add installs an addon and its dependencies once", async (t) => {
  const world = cs2World(t);
  const output = await world.run(add, "match", "enter");
  assert.match(
    output,
    /metamod +2\.0 +\(needed by sharp\)\n +sharp +1\.0 +\(needed by match\)\n +match +1\.0\n/,
  );
  assert.match(output, /Installed 3 addons/);
  assert.equal(world.read(`${PLUGIN}/match.dll`), "match 1.0");
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 24");
  assert.ok(world.has("game/csgo/addons/metamod/bin/server.so"));
  const installed = JSON.parse(world.read(".gsam/installed.json"));
  // Not README.md.
  assert.equal(Object.keys(installed.addons.match.files).length, 4);
  assert.deepEqual(world.versions(), {
    metamod: "2.0",
    sharp: "1.0",
    match: "1.0",
  });
  assert.ok(!world.has(".gsam/tmp"));
  const gameinfo = GAMEINFO.replace(
    "override\n",
    "override\n\t\t\tGame\tcsgo/addons/metamod\n",
  );
  assert.equal(world.read("game/csgo/gameinfo.gi"), gameinfo);

  const before = world.snapshot();
  assert.match(await world.run(add, "metamod"), /already installed/);
  assert.deepEqual(world.snapshot(), before);

  for (const [id, other] of [
    ["chat", "tags"],
    ["tags", "chat"],
  ] as const) {
    world.recipe(id, "cs2", { dependencies: { [other]: "*" } });
    world.release(id, "1.0", { "a.dll": "" });
  }
  await world.run(add, "chat", "enter");
  assert.equal(world.versions().tags, "1.0", "addons that need each other");
});

test("add changes nothing when something goes wrong", async (t) => {
  const world = cs2World(t);
  world.failing = "Installing";
  await world.fails(add, "match", /Everything was undone/, "enter");
  world.failing = undefined;

  const byHand = `${PLUGIN}/match.dll`;
  world.write(byHand, "installed by hand");
  const message =
    /didn't install them:\n {2}game\/csgo\/.*\/match\.dll(?!\n {2}and)/;
  await world.fails(add, "match", message, "enter");
  world.delete(byHand);

  const gameinfo = world.read("game/csgo/gameinfo.gi");
  world.delete("game/csgo/gameinfo.gi");
  await world.fails(add, "match", /gameinfo\.gi is missing/);
  world.write("game/csgo/gameinfo.gi", gameinfo);

  world.tamper("sharp", "1.0");
  await world.fails(add, "match", /sharp isn't the expected one/, "enter");
});

test("add keeps a dependency that fits, and updates one that is too old", async (t) => {
  const world = cs2World(t);
  await world.run(add, "sharp", "enter");
  world.release("sharp", "1.5", { "addons/sharp/api.dll": "sharp 1.5" });
  assert.match(await world.run(add, "match", "enter"), /Installed 1 addon\n/);
  assert.equal(world.versions().sharp, "1.0");

  world.recipe("modern", "cs2", { dependencies: { sharp: ">=1.5" } });
  world.release("modern", "1.0", { "a.dll": "" });
  assert.match(await world.run(add, "modern", "enter"), /sharp +1\.0 → 1\.5/);
  assert.equal(world.read("game/csgo/addons/sharp/api.dll"), "sharp 1.5");
});

test("add picks the newest version that fits every addon, and stops when none does", async (t) => {
  const world = cs2World(t);
  world.release("sharp", "2.0", { "addons/sharp/api.dll": "sharp 2.0" });
  world.recipe("future", "cs2", { dependencies: { sharp: ">=9" } });
  world.release("future", "1.0", { "a.dll": "" });
  const message = /No version of sharp fits: future needs >=9/;
  await world.fails(add, "future", message);

  world.recipe("legacy", "cs2", {
    dependencies: { match: "*", sharp: "<2.0" },
  });
  world.release("legacy", "1.0", { "a.dll": "" });
  assert.match(
    await world.run(add, "legacy", "enter"),
    /sharp 2\.0 is out, but legacy needs <2\.0/,
  );
  assert.equal(world.versions().sharp, "1.0");
});

test("add finishes when a dependency fits again because another addon changes too", async (t) => {
  const world = new World(t, "cs2");
  world.recipe("base", "cs2");
  world.release("base", "1.0", { "a.dll": "" });
  world.recipe("middle", "cs2", { dependencies: { base: "<2" } });
  world.release("middle", "1.0", { "a.dll": "" });
  await world.run(add, "middle", "enter");
  world.write(
    ".gsam/installed.json",
    world
      .read(".gsam/installed.json")
      .replace(
        '"base": {\n      "version": "1.0"',
        '"base": {\n      "version": "2.0"',
      ),
  );
  world.recipe("middle", "cs2");
  world.release("middle", "1.1", { "a.dll": "" });
  world.recipe("top", "cs2", { dependencies: { base: "*", middle: ">=1.1" } });
  world.release("top", "1.0", { "a.dll": "" });
  assert.match(
    await world.run(add, "top", "enter"),
    /middle +1\.0 → 1\.1.*\n +top +1\.0\n/,
  );
});

test("add says when it changes a version in gsam.json", async (t) => {
  const source = cs2World(t);
  await source.run(add, "sharp", "enter");
  const world = cs2World(t);
  world.write("gsam.json", source.read("gsam.json"));
  world.release("sharp", "1.1", { "addons/sharp/api.dll": "sharp 1.1" });
  await world.fails(add, "match", /Cancelled/, "no");
  const output = world.output.join("\n");
  assert.match(
    output,
    /! gsam\.json has sharp 1\.0, and this changes it to 1\.1\. To keep 1\.0, run gsam install first\./,
  );
  assert.doesNotMatch(output, /gsam\.json has metamod/);
});

test("add skips pre-releases unless the recipe allows them, and works out missing hashes", async (t) => {
  const world = new World(t, "cs2");
  for (const id of ["stable", "nightly"]) {
    const prerelease = id === "nightly";
    world.recipe(id, "cs2", {
      source: { repo: `test/${id}`, tag: "v{version}", prerelease },
    });
    world.release(id, "2.0", { "a.dll": "" }, { prerelease: true });
    world.release(id, "1.0", { "a.dll": "" }, { digest: false });
    await world.run(add, id, "enter");
  }
  assert.deepEqual(world.versions(), { stable: "1.0", nightly: "2.0" });
  assert.match(world.manifest().addons.stable!.sha256, /^[0-9a-f]{64}$/);
});

test("add only minds two matching files in the release it picks", async (t) => {
  const world = new World(t, "cs2");
  world.recipe("many", "cs2", { assets: { any: "many*.zip" } });
  world.release("many", "0.1", { "a.dll": "" }, { extraAsset: "many-2.zip" });
  world.release("many", "1.0", { "a.dll": "" });
  await world.run(add, "many", "enter");
  assert.deepEqual(world.versions(), { many: "1.0" });
  await world.run(remove, "many", "enter");
  world.release("many", "2.0", { "a.dll": "" }, { extraAsset: "many-2.zip" });
  await world.fails(add, "many", /matches more than one file in version 2\.0/);
});

test("add keeps configs left over from an earlier install", async (t) => {
  const world = cs2World(t);
  await world.run(add, "match", "enter");
  world.write(`${CFG}/config.cfg`, "rounds 16");
  await world.run(remove, "match", "enter", "enter");
  assert.match(
    await world.run(add, "match", "enter"),
    /You edited game\/csgo\/cfg\/match\/config\.cfg, so GSAM kept yours/,
  );
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 16");
  assert.equal(world.read(`${CFG}/config.cfg.new`), "rounds 24");
  assert.ok(!world.has(`${CFG}/warmup.cfg.new`));
});

test("add stops when two files would get the same path", async (t) => {
  const world = new World(t, "cs2");
  for (const id of ["one", "two"]) {
    world.recipe(id, "cs2", { install: [{ from: "./", to: "shared/" }] });
    world.release(id, "1.0", { "lib.dll": id });
  }
  await world.run(add, "one", "enter");
  const both = /two and one both install game\/csgo\/shared\/lib\.dll/;
  await world.fails(add, "two", both, "enter");

  const windows = new World(t, "cs2");
  windows.useWindows();
  windows.recipe("menu", "cs2");
  windows.release("menu", "1.0", { "Readme.md": "one", "README.md": "two" });
  const letterCase = /menu has two files .* upper and lower case/;
  await windows.fails(add, "menu", letterCase, "enter");
});

async function tar(
  ...entries: [Partial<Header> & { name: string }, string?][]
): Promise<Buffer> {
  const stream = pack();
  for (const [header, text] of entries) stream.entry(header, text ?? "");
  stream.finalize();
  return buffer(stream);
}

/** A .zip file with this text replaced, also inside its files. */
function editZip(files: Record<string, string>, from: string, to: string) {
  const bodies = Object.entries(files).map(([path, text]) => [
    path,
    strToU8(text),
  ]);
  const zip = zipSync(Object.fromEntries(bodies), { level: 0 });
  const text = Buffer.from(zip).toString("latin1").replaceAll(from, to);
  return Buffer.from(text, "latin1");
}

test("add opens this OS's file, however it was made", async (t) => {
  const world = new World(t, "cs2");
  world.recipe("native", "cs2", {
    assets: { linux: "native-*-linux.tar.gz", windows: "native-*-windows.zip" },
  });
  // Has the whole folder itself, folder names without a slash, an empty folder,
  // two parts and padding.
  const all = await tar(
    [{ name: "./", type: "directory" }],
    [{ name: "./sub", type: "directory" }],
    [{ name: "./sub/a.so" }, "a".repeat(2000)],
    [{ name: "./logs", type: "directory" }],
  );
  const data = Buffer.concat([
    gzipSync(all.subarray(0, 700)),
    gzipSync(all.subarray(700)),
    Buffer.alloc(512),
  ]);
  const asset = "native-git1-linux.tar.gz";
  world.release("native", "1.0", {}, { asset, data });
  await world.run(add, "native", "enter");
  assert.equal(world.read("game/csgo/native/sub/a.so").length, 2000);
  await world.run(remove, "native", "enter");
  assert.ok(!world.has("game/csgo/native"), "remove left a folder behind");

  world.recipe("menu", "cs2");
  // How old Windows tools write "ñ".
  const old = editZip({ "espa~ol.lua": "hola" }, "~", "\xa4");
  world.release("menu", "1.0", {}, { data: old });
  await world.run(add, "menu", "enter");
  assert.equal(world.read("game/csgo/menu/español.lua"), "hola");
});

test("add refuses unsafe and damaged archives", async (t) => {
  const evil = "../../../../evil.txt";
  const link = { name: "a.so", type: "symlink", linkname: "a.so.1" } as const;
  const linkInZip = { os: 3, attrs: (0o120777 << 16) >>> 0 };
  for (const [asset, data, message] of [
    ["a.zip", zipSync({ [evil]: strToU8("evil") }), /invalid relative path/],
    [
      "a.tar.gz",
      gzipSync(await tar([{ name: evil }, "evil"])),
      /a contains an unsafe path/,
    ],
    [
      "a.zip",
      zipSync({ "a.so": [strToU8("a.so.1"), linkInZip] }),
      /contains a symlink, which GSAM can't install: a\.so/,
    ],
    [
      "a.tar.gz",
      gzipSync(await tar([link])),
      /contains a symlink, which GSAM can't install: a\.so/,
    ],
    [
      "a.zip",
      editZip({ "a.dll": "good" }, "good", "baad"),
      /Couldn't open a\.zip: a\.dll is damaged/,
    ],
  ] as const) {
    const world = new World(t, "cs2");
    world.recipe("a", "cs2", { assets: { any: asset } });
    world.release("a", "1.0", {}, { asset, data });
    await world.fails(add, "a", message, "enter");
  }
});

test("add keeps the permission to run a program", {
  skip: process.platform === "win32",
}, async (t) => {
  const world = new World(t, "cs2");
  world.recipe("tar", "cs2", { assets: { any: "tar.tar.gz" } });
  const data = gzipSync(
    await tar(
      [{ name: "run", mode: 0o755 }, "program"],
      [{ name: "a.dll", mode: 0o644 }, "a"],
    ),
  );
  world.release("tar", "1.0", {}, { asset: "tar.tar.gz", data });
  world.recipe("zip", "cs2");
  const unix = (mode: number) => ({ os: 3, attrs: (mode << 16) >>> 0 });
  const zip = zipSync({
    run: [strToU8("program"), unix(0o100755)],
    "a.dll": [strToU8("a"), unix(0o100644)],
  });
  world.release("zip", "1.0", {}, { data: zip });
  for (const id of ["tar", "zip"]) {
    await world.run(add, id, "enter");
    const canRun = (name: string) =>
      (statSync(join(world.root, "game/csgo", id, name)).mode & 0o100) !== 0;
    assert.ok(canRun("run"), id);
    assert.ok(!canRun("a.dll"), id);
  }
});

test("add writes ensure lines in dependency order and keeps the rest of server.cfg", async (t) => {
  const world = new World(t, "fivem");
  world.recipe("a_shop", "fivem", {
    dependencies: { z_lib: "*" },
    requires: { server: 6116, onesync: true },
    notes: "Set it up.",
  });
  world.recipe("z_lib", "fivem", { ensure: ["z_require", "z_lib"] });
  world.release("a_shop", "1.0", { "fxmanifest.lua": "" });
  world.release("z_lib", "1.0", { "fxmanifest.lua": "" });
  const before = world.read("server.cfg");
  assert.match(
    await world.run(add, "a_shop", "enter"),
    /a_shop: Needs FXServer build 6116 or newer\. Needs OneSync to be on\. Set it up\./,
  );
  const config = world.read("server.cfg");
  assert.ok(config.startsWith(before));
  assert.match(
    config,
    /ensure z_require\nensure z_lib\nensure a_shop\n# gsam end\n$/,
  );
  assert.ok(world.has("resources/[gsam]/a_shop/fxmanifest.lua"));
});

test("add doesn't start a resource again that a file loaded by server.cfg starts", async (t) => {
  const world = new World(t, "fivem");
  world.write("server.cfg", 'exec missing.cfg\nexec "cfg/more.cfg"\n');
  world.write(
    "cfg/more.cfg",
    `exec server.cfg\nexec resources.cfg\nexec "${join(world.root, "../shared.cfg")}"\n`,
  );
  world.write("resources.cfg", "ensure lib\n");
  world.write("../shared.cfg", "ensure maps\n");
  for (const id of ["lib", "maps", "shop", "store"]) {
    world.recipe(id, "fivem");
    world.release(id, "1.0", { "fxmanifest.lua": "" });
    await world.run(add, id, "enter");
  }
  assert.match(
    world.read("server.cfg"),
    /# gsam start.*\nensure shop\nensure store\n# gsam end\n$/,
  );
});

test("add notices a FiveM resource the admin already has, even behind links", async (t) => {
  for (const [folder, link, target] of [
    ["resources/[ox]/lib"],
    ["elsewhere/lib", "resources/lib", "elsewhere/lib"],
    ["elsewhere/lib", "resources/[mine]", "elsewhere"],
  ] as const) {
    const world = new World(t, "fivem");
    world.recipe("lib", "fivem");
    world.release("lib", "1.0", { "fxmanifest.lua": "" });
    world.write(`${folder}/fxmanifest.lua`, "by hand");
    const inWorld = (path: string) => join(world.root, path);
    if (link) symlinkSync(inWorld(target), inWorld(link), "junction");
    symlinkSync(inWorld("resources"), inWorld("resources/[loop]"), "junction");
    symlinkSync(inWorld("gone"), inWorld("resources/broken"), "junction");
    // Before it asks or downloads anything.
    await assert.rejects(
      world.run(add, "lib"),
      /didn't install them:\n {2}resources\/(\[(ox|mine)\]\/)?lib\n/,
    );
    assert.ok(!world.requests.some((url) => url.includes("/download/")));
  }
});

test("add uses the dependencies that the admin installed, and leaves them alone", async (t) => {
  const world = new World(t, "fivem");
  world.recipe("lib", "fivem", { ensure: ["require", "lib"] });
  world.recipe("db", "fivem");
  for (const id of ["shop", "store", "mall"]) {
    const lib = id === "mall" ? "<2" : ">=1.2";
    world.recipe(id, "fivem", { dependencies: { db: "*", lib } });
    world.release(id, "1.0", { "fxmanifest.lua": "" });
  }
  const lib = "resources/[ox]/lib/fxmanifest.lua";
  world.write("resources/[ox]/db/fxmanifest.lua", "version('2.0')");
  world.write(lib, "fx_version 'cerulean'\nversion '1.3.0'\n");
  const output = await world.run(add, "shop", "enter");
  assert.match(
    output,
    /install:\n {2}shop +1\.0\nAlready on .*\n {2}db +2\.0\n {2}lib +1\.3\.0\n✔ Installed 1 addon\n/,
  );
  assert.deepEqual(world.versions(), { shop: "1.0" });
  assert.match(
    world.read("server.cfg"),
    /# gsam start.*\nensure shop\n# gsam end/,
  );
  assert.match(await world.run(doctor), /All dependencies are installed/);
  world.delete("resources/[gsam]");
  world.delete(".gsam");
  assert.doesNotMatch(await world.run(install, "", "enter"), /needs lib/);

  world.write(lib, "version '1.0'");
  assert.match(
    await world.run(add, "store", "enter"),
    /! store needs lib >=1\.2, but yours is 1\.0/,
  );
  world.write(lib, "");
  assert.match(
    await world.run(add, "mall", "enter"),
    /! mall needs lib <2, and GSAM can't tell which version yours is/,
  );

  const cs2 = cs2World(t);
  cs2.write("game/csgo/addons/metamod/bin/server.so", "by hand");
  // Left over from an earlier install, so it isn't the addon itself.
  cs2.write("game/csgo/addons/sharp/configs/core.json", "{}");
  await cs2.run(add, "match", "enter");
  assert.deepEqual(cs2.versions(), { sharp: "1.0", match: "1.0" });
  assert.match(await cs2.run(doctor), /All dependencies are installed/);
  await cs2.fails(add, "metamod", /didn't install them:\n.*addons\/metamod\n/);
});
