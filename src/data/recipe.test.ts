import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { parseRecipe } from "./recipe.ts";

const root = join(import.meta.dirname, "..", "..", "recipes");
const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
  (f) => f.endsWith(".json"),
);

test("every recipe is valid, matches its path, and has its dependencies", () => {
  assert.ok(files.length > 0);
  for (const file of files) {
    const recipe = parseRecipe(readFileSync(join(root, file), "utf8"));
    assert.equal(recipe.id, basename(file, ".json"));
    assert.equal(recipe.game, dirname(file));
    for (const id of Object.keys(recipe.dependencies)) {
      const needed = join(recipe.game, `${id}.json`);
      assert.ok(files.includes(needed), `${recipe.id} needs ${id}`);
    }
  }
});

const valid = {
  id: "demo",
  name: "Demo",
  game: "cs2",
  description: "Demo addon.",
  source: { repo: "owner/demo", tag: "v{version}" },
  assets: { any: "demo.zip" },
  install: [{ from: "addons/", to: "addons/" }],
  config: [],
  data: [],
  dependencies: {},
};

const parse = (change: object) =>
  parseRecipe(JSON.stringify({ ...valid, ...change }));

test("install steps go to the same folder by default", () => {
  const whole = { from: "./", to: "addons/demo/" };
  const { install } = parse({ install: [{ from: "cfg/" }, whole] });
  assert.deepEqual(install, [{ from: "cfg/", to: "cfg/" }, whole]);
});

const broken: [string, object, RegExp][] = [
  [
    "path escaping the server folder",
    { install: [{ from: "a/", to: "../../etc/" }] },
    /install\[0\]\.to/,
  ],
  ["./ without to", { install: [{ from: "./" }] }, /install\[0\]\.to/],
  [
    "from escaping the archive",
    { install: [{ from: "../a/" }] },
    /install\[0\]\.from/,
  ],
  [
    "absolute path",
    { install: [{ from: "a/", to: "/etc/" }] },
    /install\[0\]\.to/,
  ],
  ["Windows drive path", { config: ["C:/Windows/**"] }, /config\[0\]/],
  ["backslash path", { data: ["..\\secret"] }, /data\[0\]/],
  ["path with a double slash", { config: ["cfg//demo/**"] }, /config\[0\]/],
  ["config that names a folder", { config: ["cfg/demo/"] }, /config\[0\]/],
  ["data that names a folder", { data: ["data/demo/"] }, /data\[0\]/],
  ["cache with a wildcard", { cache: ["addons/**"] }, /cache\[0\]/],
  ["ID that means something in JavaScript", { id: "constructor" }, /id/],
  [
    "tag without {version}",
    { source: { ...valid.source, tag: "latest" } },
    /source\.tag/,
  ],
  ["no assets", { assets: {} }, /assets/],
  ["asset in a folder", { assets: { any: "a/b.zip" } }, /assets/],
  [
    "mixing any with an OS",
    { assets: { any: "a.zip", linux: "b.zip" } },
    /assets/,
  ],
  ["misspelled field", { dependancies: {} }, /dependancies/],
  ["FiveM field on a CS2 recipe", { ensure: ["demo"] }, /ensure/],
  ["FiveM recipe without ensure", { game: "fivem" }, /ensure/],
  ["unknown game", { game: "tetris" }, /game/],
  [
    "invalid version range",
    { dependencies: { other: ">=banana" } },
    /dependencies\.other/,
  ],
  ["self dependency", { dependencies: { demo: "*" } }, /depend on itself/],
];

test("mistakes in a recipe are refused", () => {
  assert.doesNotThrow(() => parse({}));
  assert.doesNotThrow(() => parse({ assets: { linux: "demo.zip" } }));
  for (const [name, change, error] of broken)
    assert.throws(() => parse(change), error, name);
});
