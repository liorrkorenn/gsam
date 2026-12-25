import assert from "node:assert/strict";
import { test } from "node:test";
import { compareVersions, isRange, satisfies } from "./version.ts";

test("versions are compared by number, not as text", () => {
  const sorted = [
    "0.9",
    "0.10.0-beta.2",
    "0.10.0-beta.10",
    "0.10",
    "1.0.99",
    "1.0.381",
    "2.0.0",
    "2.0.0.1494",
  ];
  assert.deepEqual([...sorted].reverse().sort(compareVersions), sorted);
  assert.equal(compareVersions("1.0", "1.0.0"), 0);
  assert.ok(
    compareVersions("1.9007199254740993", "1.9007199254740992") > 0,
    "very long numbers",
  );
});

test("ranges", () => {
  assert.ok(satisfies("1.0.381", ">=1.0.376"));
  assert.ok(satisfies("2.0.0.1494", ">=2.0.0"));
  assert.ok(!satisfies("2.0", ">=1.2 <2"));
  assert.ok(satisfies("1.9", ">=1.2 <2"));
  assert.ok(!satisfies("2.0-beta", ">=1.2 <2"), "a beta of 2 isn't 1.x");
  assert.ok(satisfies("1.9-beta", "<2") && satisfies("2.0-a", "<2.0-b"));
  assert.ok(satisfies("1.0", "1.0"));
  assert.ok(!satisfies("1.1", "=1.0"));
  assert.ok(satisfies("0.1", "*"));
  assert.ok(satisfies("1.0", "<=1.0") && !satisfies("1.1", "<=1.0"));
  assert.ok(satisfies("1.1", ">1.0") && !satisfies("1.0", ">1.0"));
  for (const range of ["", ">=", ">=banana", "^1.0", ">=1.0  <2"])
    assert.ok(!isRange(range), range);
});
