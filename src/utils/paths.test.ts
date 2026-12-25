import assert from "node:assert/strict";
import { test } from "node:test";
import { isSafePath, matchesGlob } from "./paths.ts";

test("globs", () => {
  assert.ok(matchesGlob("cfg/a/b.cfg", "cfg/**"));
  assert.ok(matchesGlob("configs/core.json", "configs/*.json"));
  assert.ok(!matchesGlob("configs/plugins/other.json", "configs/*.json"));
  assert.ok(matchesGlob("a/x.lua", "a/**/x.lua"));
  assert.ok(matchesGlob("[gsam]/a.lua", "[gsam]/*.lua"));
  assert.ok(!matchesGlob("xdll", "?.dll"));
  assert.ok(matchesGlob("cfg/.old/(1) {a}+!é.cfg", "cfg/*/(1) {a}+!é.cfg"));
});

test("unsafe paths", () => {
  for (const path of [
    "",
    "/etc",
    "../a",
    "a/../../b",
    "C:/a",
    "a\\b",
    "a/./b",
    "a//b",
    "a\0b",
  ])
    assert.ok(!isSafePath(path), path);
  assert.ok(isSafePath("cfg/..hidden/a.cfg"));
});
