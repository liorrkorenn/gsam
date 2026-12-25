import assert from "node:assert/strict";
import { test } from "node:test";
import type { InstalledRecipe } from "../data/recipe.ts";
import { GAMEINFO } from "../testing/world.ts";
import { cs2 } from "./cs2.ts";
import { fivem } from "./fivem.ts";
import type { GameModule } from "./index.ts";

const metamod = { id: "metamod", game: "cs2" } as InstalledRecipe;
const resource = (...ensure: string[]) =>
  ({ id: ensure[0], game: "fivem", ensure }) as InstalledRecipe;
const update = (
  game: GameModule,
  text: string,
  addons: InstalledRecipe[] = [],
  removed: string[] = [],
) => game.updateConfig({ root: ".", text, addons, removed });

test("gameinfo.gi gets the Metamod line in the right place, and only once", () => {
  const good = GAMEINFO.replace(
    "override\n",
    "override\n\t\t\tGame\tcsgo/addons/metamod\n",
  );
  const wrong = GAMEINFO.replace(
    "csgo_imported\n",
    "csgo_imported\n\t\t\tGame\tcsgo/addons/metamod\n",
  );
  const windows = (text: string) => text.replaceAll("\n", "\r\n");
  const line = "\tGame\tcsgo/addons/metamod\n";
  const below = "\tGame\tcsgo\n\tGame_LowViolence\tcsgo_lv\n";
  for (const [name, text, expected] of [
    ["Windows line endings", windows(GAMEINFO), windows(good)],
    ["the line in the wrong place", wrong, good],
    [
      "no low violence line",
      "{\n\tGame\tcsgo\n}\n",
      `{\n${line}\tGame\tcsgo\n}\n`,
    ],
    ["low violence below Game csgo", below, line + below],
    ["low violence below, wrong place", below + line, line + below],
  ] as const) {
    assert.equal(update(cs2, text, [metamod]), expected, name);
    assert.equal(update(cs2, expected, [metamod]), expected, name);
  }
  const twice = good.replace("csgo_imported\n", `csgo_imported\n${line}`);
  assert.equal(update(cs2, twice, [], ["metamod"]), GAMEINFO);
  // Without Metamod from GSAM, the line is the admin's own.
  for (const text of [`${line}\tGame\tcsgo\n`, wrong])
    assert.equal(update(cs2, text, []), text);
  assert.throws(
    () => update(cs2, "something else\n", [metamod]),
    /doesn't recognize/,
  );
});

test("server.cfg leaves out resources the admin starts elsewhere", () => {
  const text = update(fivem, "ensure ox_lib\n# ensure shop\n", [
    resource("ox_lib"),
    resource("shop"),
  ]);
  assert.match(text, /# gsam start.*\nensure shop\n# gsam end\n$/);
  for (const started of [
    "ensure [gsam]\n", // Starts everything GSAM installs.
    "Ensure a\n",
    'set x "1; 2"; START "a" // note\n',
  ])
    assert.equal(update(fivem, started, [resource("a")]), started);
  for (const other of [
    'set motd "x; ensure a"\n',
    "# off; ensure a\n",
    "set x 1 // ; ensure a\n",
  ])
    assert.match(
      update(fivem, other, [resource("a")]),
      /\nensure a\n# gsam end/,
    );
});

test("server.cfg keeps the block where the admin moved it, and doesn't grow", () => {
  const block = update(fivem, "", [resource("a")]);
  const moved = `before 1\n${block}after 1\n`;
  const updated = update(fivem, moved, [resource("a"), resource("b")]);
  assert.match(
    updated,
    /^before 1\n# gsam start.*\nensure a\nensure b\n# gsam end\nafter 1\n$/,
  );
  assert.equal(update(fivem, updated, []), "before 1\nafter 1\n");

  for (const newline of ["\n", "\r\n"]) {
    let text = `ensure chat${newline}`;
    for (let i = 0; i < 3; i++) {
      text = update(fivem, text, [resource("a")]);
      text = update(fivem, text, []);
    }
    assert.equal(text, `ensure chat${newline}${newline}`);
  }
});

test("server.cfg is never changed when GSAM can't tell which lines are its own", () => {
  const block = update(fivem, "", [resource("a")]);
  const noEnd = `${block.replace("# gsam end\n", "")}sv_licenseKey mykey\n`;
  for (const text of [block + block, noEnd, noEnd + block])
    assert.throws(
      () => update(fivem, text, [resource("a"), resource("b")]),
      /one GSAM block.*delete the extra/,
    );
});
