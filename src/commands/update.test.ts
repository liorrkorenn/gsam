import assert from "node:assert/strict";
import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  CFG,
  cs2World,
  MATCH_1,
  MATCH_2,
  PLUGIN,
  World,
} from "../testing/world.ts";
import { add } from "./add.ts";
import { rollback } from "./rollback.ts";
import { update } from "./update.ts";

const GONE = { source: { repo: "gone/gone", tag: "v{version}" } };

async function outdatedWorld(t: TestContext): Promise<World> {
  const world = cs2World(t);
  await world.run(add, "match", "enter");
  world.release("match", "2.0", MATCH_2);
  world.release("sharp", "1.1", { "addons/sharp/api.dll": "sharp 1.1" });
  return world;
}

test("update moves every addon, or only one, to its newest version", async (t) => {
  const world = await outdatedWorld(t);
  assert.match(
    await world.run(update, "", "enter"),
    /sharp +1\.0 → 1\.1\n +match +1\.0 → 2\.0\n/,
  );
  assert.deepEqual(world.versions(), {
    metamod: "2.0",
    sharp: "1.1",
    match: "2.0",
  });
  assert.equal(world.read(`${PLUGIN}/match.dll`), "match 2.0");
  assert.ok(world.has(`${PLUGIN}/new.dll`));
  assert.ok(!world.has(`${PLUGIN}/old.dll`));
  // The configs saved for rollback can hold passwords.
  const { mode } = statSync(join(world.root, ".gsam/previous.json"));
  if (process.platform !== "win32") assert.equal(mode & 0o777, 0o600);

  const before = world.snapshot();
  assert.match(await world.run(update), /Everything is up to date/);
  assert.deepEqual(world.snapshot(), before);

  world.release("match", "3.0", MATCH_2);
  world.release("sharp", "1.2", { "addons/sharp/api.dll": "sharp 1.2" });
  await world.run(update, "match", "enter");
  assert.deepEqual(world.versions(), {
    metamod: "2.0",
    sharp: "1.1",
    match: "3.0",
  });
});

test("update keeps edited configs, replaces the others and never touches data", async (t) => {
  const world = await outdatedWorld(t);
  world.write(`${CFG}/config.cfg`, "rounds 16");
  world.write(`${PLUGIN}/stats.db`, "stats");
  const shipped = MATCH_1["cfg/match/config.cfg"];
  world.release("match", "2.1", {
    ...MATCH_2,
    "cfg/match/config.cfg": shipped,
  });
  assert.doesNotMatch(await world.run(update, "", "enter"), /You edited/);
  assert.ok(!world.has(`${CFG}/config.cfg.new`));
  assert.equal(world.read(`${CFG}/warmup.cfg`), "time 90");

  world.release("match", "3.0", MATCH_2);
  assert.match(
    await world.run(update, "", "enter"),
    /You edited .*config\.cfg, so GSAM kept yours.\n.*config\.cfg\.new/,
  );
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 16");
  assert.equal(world.read(`${CFG}/config.cfg.new`), "rounds 30");
  assert.equal(world.read(`${PLUGIN}/stats.db`), "stats");

  world.release("match", "4.0", {
    "addons/sharp/plugins/match/match.dll": "match 4.0",
    "cfg/match/other.cfg": "",
  });
  await world.run(update, "", "enter");
  assert.equal(world.read(`${CFG}/config.cfg`), "rounds 16");
  assert.ok(!world.has(`${CFG}/warmup.cfg`), "not edited, and not used now");
});

test("update replaces its own .new file, but never one the admin made or changed", async (t) => {
  for (const mode of [0o644, 0o444]) {
    const world = new World(t, "cs2");
    const config = "game/csgo/shop/cfg/a.cfg";
    world.recipe("shop", "cs2", { config: ["shop/cfg/*.cfg"] });
    const release = (version: string) =>
      // Some tools write double slashes.
      world.release("shop", version, { "cfg//a.cfg": version });
    release("1.0");
    await world.run(add, "shop", "enter");
    world.write(config, "mine");
    chmodSync(join(world.root, config), mode);
    for (const version of ["2.0", "3.0"]) {
      release(version);
      await world.run(update, "", "enter");
    }
    assert.equal(world.read(`${config}.new`), "3.0");
    assert.ok(!world.has(`${config}.new2`));

    world.delete(`${config}.new`);
    world.write(`${config}.new`, "my notes");
    release("4.0");
    await world.run(update, "", "enter");
    assert.equal(world.read(`${config}.new`), "my notes");
    assert.equal(world.read(`${config}.new2`), "4.0");
    assert.equal(world.read(config), "mine");
  }
});

test("update leaves configs and data deleted when the admin deleted them", async (t) => {
  const world = new World(t, "cs2");
  world.recipe("shop", "cs2", { config: ["shop/*.cfg"], data: ["shop/*.db"] });
  world.release("shop", "1.0", {
    "shop.dll": "1",
    "a.cfg": "1",
    "sample.db": "1",
  });
  await world.run(add, "shop", "enter");
  world.delete("game/csgo/shop/a.cfg");
  world.delete("game/csgo/shop/sample.db");
  for (const version of ["2.0", "3.0"]) {
    world.release("shop", version, {
      "shop.dll": version,
      "a.cfg": version,
      "sample.db": version,
      [`${version}.cfg`]: "new",
    });
    await world.run(update, "", "enter");
    assert.ok(!world.has("game/csgo/shop/a.cfg"));
    assert.ok(!world.has("game/csgo/shop/sample.db"));
    assert.ok(world.has(`game/csgo/shop/${version}.cfg`));
  }

  // The whole addon is gone, so its configs weren't deleted on purpose.
  world.delete("game/csgo/shop");
  world.release("shop", "4.0", { "shop.dll": "4", "a.cfg": "4" });
  await world.run(update, "", "enter");
  assert.equal(world.read("game/csgo/shop/a.cfg"), "4");
});

test("update protects configs and data that the new recipe no longer lists", async (t) => {
  const world = new World(t, "cs2");
  const shipped = ["cfg/shipped.txt", "db/shipped.txt"];
  const own = [...shipped, "cfg/dropped.txt", "db/dropped.txt"];
  const release = (version: string, names: string[]) => {
    const files = ["a.dll", ...names].map((name) => [name, version]);
    world.release("x", version, Object.fromEntries(files));
  };
  world.recipe("x", "cs2", { config: ["x/cfg/**"], data: ["x/db/**"] });
  release("1.0", own);
  await world.run(add, "x", "enter");
  for (const name of own) world.write(`game/csgo/x/${name}`, "mine");
  world.recipe("x", "cs2");
  for (const version of ["2.0", "3.0"]) {
    release(version, shipped);
    await world.run(update, "", "enter");
    for (const name of own)
      assert.equal(world.read(`game/csgo/x/${name}`), "mine", name);
  }
  assert.equal(world.read("game/csgo/x/a.dll"), "3.0");
});

test("update installs a new dependency only with a new version of the addon", async (t) => {
  const world = cs2World(t);
  await world.run(add, "sharp", "enter");
  world.recipe("menu", "cs2");
  world.release("menu", "3.0", { "menu.dll": "" });
  world.recipe("sharp", "cs2", {
    install: [{ from: "addons/" }],
    dependencies: { metamod: ">=2.0", menu: "*" },
  });
  assert.match(await world.run(update), /Everything is up to date/);

  world.release("sharp", "1.1", { "addons/sharp/api.dll": "sharp 1.1" });
  const manifest = world.manifest();
  manifest.addons.menu = { ...manifest.addons.sharp!, version: "2.0" };
  world.write("gsam.json", JSON.stringify(manifest));
  const output = await world.run(update, "sharp", "enter");
  assert.match(output, /menu +3\.0 \(new\)/);
  assert.match(
    output,
    /! gsam\.json has menu 2\.0, and this changes it to 3\.0/,
  );
  assert.ok(world.has("game/csgo/menu/menu.dll"));
});

test("update uses the newest version that fits and says why", async (t) => {
  const world = await outdatedWorld(t);
  world.recipe("legacy", "cs2", { dependencies: { sharp: "<1.1" } });
  world.release("legacy", "1.0", { "a.dll": "" });
  await world.run(add, "legacy", "enter");
  const message =
    /sharp 1\.1 is out, but legacy needs <1\.1\n✔ sharp is up to date/;
  assert.match(await world.run(update, "sharp"), message);

  // The addon moved to a repo that doesn't have the installed version.
  world.recipe("sharp", "cs2", {
    source: { repo: "test/moved", tag: "v{version}" },
  });
  world.release("moved", "1.1", { "a.dll": "" }, { asset: "sharp.zip" });
  assert.match(await world.run(update, "sharp"), message);
});

test("update lets a file move between addons", async (t) => {
  const files = {
    sharp: { "addons/sharp/api.dll": "sharp" },
    match: MATCH_1,
  };
  for (const [from, to] of [
    ["match", "sharp"],
    ["sharp", "match"],
  ] as const) {
    const world = cs2World(t);
    const [same, changed] = ["addons/sharp/same.dll", "addons/sharp/b.dll"];
    const moving = { [same]: "same", [changed]: "old" };
    world.release(from, "1.1", { ...files[from], ...moving });
    await world.run(add, "match", "enter");
    world.release(from, "3.0", files[from]);
    world.release(to, "3.0", { ...files[to], ...moving, [changed]: "new" });
    await world.run(update, "", "enter");
    assert.equal(world.read(`game/csgo/${same}`), "same");
    assert.equal(world.read(`game/csgo/${changed}`), "new");
  }
});

test("update accepts a file name that only changes case on Windows", async (t) => {
  const world = cs2World(t);
  world.useWindows();
  await world.run(add, "sharp", "enter");
  world.release("sharp", "1.1", { "addons/sharp/API.dll": "sharp 1.1" });
  await world.run(update, "", "enter");
  assert.equal(world.read("game/csgo/addons/sharp/API.dll"), "sharp 1.1");
});

test("update and rollback work when a file becomes a folder", async (t) => {
  const world = new World(t, "cs2");
  world.recipe("x", "cs2");
  world.release("x", "1.0", { "a.dll": "1", part: "a file" });
  await world.run(add, "x", "enter");
  const before = world.snapshot();
  world.release("x", "2.0", { "a.dll": "2", "part/deep/b.dll": "2" });
  await world.run(update, "", "enter");
  assert.equal(world.read("game/csgo/x/part/deep/b.dll"), "2");
  await world.run(rollback, "", "enter");
  assert.deepEqual(world.snapshot(), before);
});

test("update stops when a new version brings a resource the admin already has", async (t) => {
  const world = new World(t, "fivem");
  world.recipe("lib", "fivem");
  world.release("lib", "1.0", { "fxmanifest.lua": "1" });
  await world.run(add, "lib", "enter");
  world.write("resources/[ox]/extra/fxmanifest.lua", "admin");
  world.release("lib", "1.1", { "fxmanifest.lua": "1.1" });
  await world.run(update, "", "enter");
  world.recipe("lib", "fivem", { ensure: ["lib", "extra"] });
  world.release("lib", "2.0", { "fxmanifest.lua": "2" });
  const message = /already there[\s\S]*resources\/\[ox\]\/extra/;
  await world.fails(update, "lib", message);
});

test("update skips an addon it can't look up, and updates the rest", async (t) => {
  for (const [change, reason] of [
    [
      (world: World) => world.recipe("metamod", "cs2", GONE),
      /GitHub has no repo named gone\/gone/,
    ],
    [
      (world: World) => {
        world.recipe("metamod", "cs2", { assets: { any: "metamod*.zip" } });
        const extraAsset = "metamod-2.zip";
        world.release("metamod", "2.1", { "a.dll": "" }, { extraAsset });
      },
      /matches more than one file/,
    ],
    [
      (world: World) => world.recipe("metamod", "cs2", { unknown: true }),
      /metamod needs a newer version of GSAM/,
    ],
    [
      (world: World) => world.recipe("metamod", "fivem"),
      /metamod is no longer in the addon list/,
    ],
  ] as const) {
    const world = await outdatedWorld(t);
    change(world);
    await world.fails(update, "metamod", reason);
    const output = await world.run(update, "", "enter");
    assert.match(output, reason);
    assert.match(output, /! (Skipped )?metamod/);
    assert.deepEqual(world.versions(), {
      metamod: "2.0",
      sharp: "1.1",
      match: "2.0",
    });
    assert.match(await world.run(update), /Everything else is up to date/);
  }
});

/**
 * "a" and "b" need "base", and "free" needs nothing. All but "b" have a new
 * version.
 */
async function tangledWorld(t: TestContext): Promise<World> {
  const world = new World(t, "cs2");
  const needsBase = { dependencies: { base: "*" } };
  for (const [id, fields] of [
    ["base", {}],
    ["a", needsBase],
    ["b", needsBase],
    ["free", {}],
  ] as const) {
    world.recipe(id, "cs2", fields);
    world.release(id, "1.0", { "a.dll": "1" });
  }
  for (const id of ["a", "b", "free"]) await world.run(add, id, "enter");
  for (const id of ["a", "free"]) world.release(id, "2.0", { "a.dll": "2" });
  return world;
}

test("update skips addons that need something GSAM can't install, and updates the rest", async (t) => {
  for (const [change, reason] of [
    [
      (world: World) =>
        world.recipe("a", "cs2", { dependencies: { gone: "*" } }),
      /! Skipped a: a needs gone, which isn't in the addon list/,
    ],
    [
      (world: World) => {
        world.recipe("base", "cs2", GONE);
        world.recipe("a", "cs2", { dependencies: { base: ">=2" } });
      },
      /! Skipped base: GitHub has no repo.*\n! Skipped a: GitHub has no repo/,
    ],
    [
      (world: World) => {
        world.recipe("extra", "cs2", GONE);
        world.recipe("between", "cs2", { dependencies: { extra: "*" } });
        world.release("between", "1.0", { "a.dll": "" });
        world.recipe("a", "cs2", { dependencies: { base: "*", between: "*" } });
      },
      /! Skipped a: GitHub has no repo/,
    ],
    [
      (world: World) => {
        world.release("base", "2.0", { "a.dll": "2" });
        world.recipe("a", "cs2", { dependencies: { base: ">=2" } });
        world.recipe("b", "cs2", { dependencies: { base: "<2" } });
        world.release("b", "1.1", { "a.dll": "1.1" });
      },
      /! Skipped a: No version of base fits: a needs >=2, b needs <2/,
    ],
  ] as const) {
    const world = await tangledWorld(t);
    change(world);
    assert.match(await world.run(update, "", "enter"), reason);
    assert.equal(world.versions().free, "2.0");
    assert.equal(world.versions().a, "1.0");
    await world.fails(update, "a", /./);
  }

  // What the list says "b" needs doesn't matter, because "b" has nothing newer.
  const world = await tangledWorld(t);
  world.recipe("b", "cs2", { dependencies: { gone: "*" } });
  assert.match(await world.run(update, "b"), /b is up to date/);
  world.recipe("a", "cs2", { dependencies: { gone: "*" } });
  const output = await world.run(update, "", "enter");
  assert.match(output, /! Skipped a: a needs gone/);
  assert.doesNotMatch(output, /Skipped b/);
});

test("update skips the addon that asks for too much, not the one it needs", async (t) => {
  const world = await tangledWorld(t);
  world.release("base", "2.0", { "a.dll": "2" });
  world.recipe("b", "cs2", { dependencies: { base: ">=9" } });
  world.release("b", "1.1", { "a.dll": "1.1" });
  const output = await world.run(update, "", "enter");
  assert.match(output, /! Skipped b: No version of base fits: .*b needs >=9/);
  assert.doesNotMatch(output, /Skipped base/);
  assert.deepEqual(world.versions(), {
    a: "2.0",
    b: "1.0",
    base: "2.0",
    free: "2.0",
  });

  // Also when "a" asks for a new version too, or both need something new.
  for (const id of ["base", "extra"]) {
    const both = await tangledWorld(t);
    both.recipe(id, "cs2");
    both.release(id, "2.0", { "a.dll": "2" });
    both.recipe("a", "cs2", { dependencies: { [id]: ">=2" } });
    both.recipe("b", "cs2", { dependencies: { [id]: ">=9" } });
    both.release("b", "1.1", { "a.dll": "1.1" });
    const message = await both.run(update, "", "enter");
    assert.match(message, /! Skipped b: No version of/);
    assert.doesNotMatch(message, /Skipped a/);
    assert.equal(both.versions().a, "2.0", id);
  }
});

test("update and add work around an older problem that they can't solve", async (t) => {
  const moved = { source: { repo: "test/moved", tag: "v{version}" } };
  for (const [fields, reason] of [
    [GONE, /! Skipped base: GitHub has no repo/],
    [moved, /! Skipped base: No version of base fits: .*c needs >=2/],
  ] as const) {
    const world = await tangledWorld(t);
    world.release("base", "2.0", { "a.dll": "2" });
    await world.run(update, "base", "enter");
    world.recipe("c", "cs2", { dependencies: { base: ">=2" } });
    world.release("c", "1.0", { "a.dll": "1" });
    await world.run(add, "c", "enter");
    const message = /c needs base >=2 and may stop working/;
    assert.match(await world.run(rollback, "", "enter"), message);

    world.recipe("base", "cs2", fields);
    world.release("moved", "1.5", { "a.dll": "" }, { asset: "base.zip" });
    world.recipe("d", "cs2", { dependencies: { base: "*" } });
    world.release("d", "1.0", { "a.dll": "1" });
    await world.run(add, "d", "enter");
    assert.match(await world.run(update, "", "enter"), reason);
    assert.deepEqual(world.versions(), {
      a: "2.0",
      b: "1.0",
      base: "1.0",
      c: "1.0",
      d: "1.0",
      free: "2.0",
    });
  }
});

test("update respects a stricter range in the addon list, even when the addon has no new version", async (t) => {
  const world = await tangledWorld(t);
  for (const version of ["1.9", "2.0"])
    world.release("base", version, { "a.dll": version });
  world.recipe("b", "cs2", { dependencies: { base: "<2" } });
  assert.match(
    await world.run(update, "", "enter"),
    /! base 2\.0 is out, but b needs <2/,
  );
  assert.deepEqual(world.versions(), {
    a: "2.0",
    b: "1.0",
    base: "1.9",
    free: "2.0",
  });
  assert.match(await world.run(update, "base"), /base is up to date/);
});

test("update skips an addon whose new version can't be installed, and updates the rest", async (t) => {
  /** Installs a file of "a" in the folder of another addon. */
  const installInto = (world: World, folder: string, file: string) => {
    world.recipe("a", "cs2", {
      install: [{ from: "./", to: folder }],
      dependencies: { base: "*" },
    });
    world.release("a", "3.0", { [file]: "3" });
  };
  for (const [breakIt, reason] of [
    [
      (world: World) => world.deleteRelease("a", "2.1"),
      /The release of a was deleted/,
    ],
    [
      (world: World) => world.tamper("a", "2.1"),
      /The file for a isn't the expected one/,
    ],
    [
      (world: World) =>
        world.release("a", "3.0", {}, { data: new Uint8Array([1]) }),
      /Couldn't open a\.zip/,
    ],
    [
      (world: World) => world.release("a", "3.0", {}),
      /This a release has no files/,
    ],
    [
      (world: World) => {
        world.useWindows();
        world.release("a", "3.0", { "a.dll": "3", "what?.txt": "3" });
      },
      /a has a file that Windows can't create: what\?\.txt/,
    ],
    [
      (world: World) => world.write("game/csgo/a/new/x.dll", "mine"),
      /These files are already there.*\n +game\/csgo\/a\/new\/x\.dll/,
    ],
    [
      (world: World) => world.write("game/csgo/a/new/x.dll/mine.txt", "mine"),
      /There is a folder at game\/csgo\/a\/new\/x\.dll, where a file has to go/,
    ],
    [
      (world: World) => world.write("game/csgo/a/new", "mine"),
      /There is a file at game\/csgo\/a\/new, where a folder has to go/,
    ],
    [
      (world: World) => installInto(world, "free/", "a.dll"),
      /both install game\/csgo\/free\/a\.dll/,
    ],
    [
      (world: World) => installInto(world, "base/", "a.dll/x.dll"),
      /There is a file at game\/csgo\/base\/a\.dll, where a folder has to go/,
    ],
  ] as const) {
    const world = await tangledWorld(t);
    world.release("a", "2.1", { "a.dll": "2", "new/x.dll": "2" });
    breakIt(world);
    await world.fails(update, "a", reason, "enter");
    const before = world.snapshot();
    const output = await world.run(update, "", "enter");
    assert.match(output, reason);
    assert.match(output, /! Skipped a: [\s\S]*✔ Updated 1 addon/);
    assert.doesNotMatch(output, /Nothing was changed/);
    assert.deepEqual(world.versions(), {
      a: "1.0",
      b: "1.0",
      base: "1.0",
      free: "2.0",
    });
    const after = world.snapshot();
    assert.equal(after["game/csgo/free/a.dll"], "2");
    for (const path of Object.keys(before))
      if (/^game\/csgo\/[^f]/.test(path))
        assert.equal(after[path], before[path], path);
    assert.match(
      await world.run(update, "", "enter"),
      /Everything else is up to date/,
    );
  }
});

test("update skips an addon when a config that stays is in the way, and updates the rest", async (t) => {
  const file = /There is a file at .*conf, where a folder has to go/;
  const folder = /There is a folder at .*conf, where a file has to go/;
  for (const [config, before, after, message] of [
    ["c/conf", "conf", "conf/x.cfg", file],
    ["c/conf/**", "conf/x.cfg", "conf", folder],
  ] as const) {
    const world = await tangledWorld(t);
    world.recipe("c", "cs2", { config: [config] });
    world.release("c", "1.0", { [before]: "1" });
    await world.run(add, "c", "enter");
    world.write(`game/csgo/c/${before}`, "mine");
    world.release("c", "2.0", { [after]: "2" });
    const output = await world.run(update, "", "enter");
    assert.match(output, message);
    assert.match(output, /! Skipped c: [\s\S]*✔ Updated 2 addons/);
    const downloads = world.requests.filter((url) => url.endsWith(".zip"));
    assert.equal(new Set(downloads).size, downloads.length, "downloaded twice");
    assert.equal(world.read(`game/csgo/c/${before}`), "mine");
    assert.equal(world.versions().free, "2.0");
  }
});

test("update asks again when skipping an addon changes the plan", async (t) => {
  const world = await tangledWorld(t);
  world.recipe("a", "cs2", { dependencies: { base: "<2" } });
  world.release("a", "1.5", { "a.dll": "1.5" });
  await world.run(update, "a", "enter");
  world.recipe("a", "cs2", { dependencies: { base: "*" } });
  world.release("base", "1.9", { "a.dll": "1.9" });
  world.release("base", "2.0", { "a.dll": "2" });
  world.release("a", "3.0", { "a.dll": "3" });
  world.deleteRelease("a", "3.0");
  assert.match(
    await world.run(update, "", "enter", "enter"),
    /base +1\.0 → 2\.0[\s\S]*Skipped a[\s\S]*base +1\.0 → 1\.9/,
  );
  assert.equal(world.versions().base, "1.9");

  // Without "b", there is no reason anymore to skip "a".
  const other = await tangledWorld(t);
  other.recipe("extra", "cs2");
  for (const version of ["1.0", "2.0"])
    other.release("extra", version, { "a.dll": version });
  other.recipe("a", "cs2", { dependencies: { extra: ">=2" } });
  other.recipe("b", "cs2", { dependencies: { extra: "<2" } });
  other.release("b", "1.1", { "a.dll": "1.1" });
  other.deleteRelease("b", "1.1");
  assert.match(
    await other.run(update, "", "enter", "enter"),
    /Skipped a: [\s\S]*Skipped b: [\s\S]*a +1\.0 → 2\.0/,
  );
  assert.equal(other.versions().a, "2.0");
});
