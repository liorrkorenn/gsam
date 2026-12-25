import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { test } from "node:test";
import { World } from "../testing/world.ts";
import { leaveRoot } from "./user.ts";

// Real root isn't needed, because this only checks what GSAM asks the system
// for.
test("root becomes the owner of the server folder", {
  skip: process.platform === "win32" || process.getuid?.() === 0,
}, (t) => {
  const { root } = new World(t);
  const system = process as Required<NodeJS.Process>;
  assert.equal(leaveRoot(root), false);
  t.mock.method(system, "getuid", () => 0);
  // The system refuses this, because the test isn't really root.
  assert.throws(
    () => leaveRoot(root),
    /can't switch from root to the owner of this folder/,
  );
  const calls: unknown[] = [];
  for (const name of ["setgroups", "setgid", "setuid"] as const) {
    t.mock.method(system, name, (value: unknown) => calls.push([name, value]));
  }
  assert.equal(leaveRoot("/"), false); // Belongs to root itself.
  assert.deepEqual(calls, []);
  assert.equal(leaveRoot(root), true);
  // The user goes last, because only root may change the groups.
  const { uid, gid } = statSync(root);
  assert.deepEqual(calls, [
    ["setgroups", [gid]],
    ["setgid", gid],
    ["setuid", uid],
  ]);
});
