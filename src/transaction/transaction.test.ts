import assert from "node:assert/strict";
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { World } from "../testing/world.ts";
import { GsamError } from "../utils/errors.ts";
import { recover } from "./journal.ts";
import { Transaction } from "./transaction.ts";

/**
 * A transaction that overwrites, creates and deletes files, and then can't
 * write its last one.
 */
function failingChange(t: TestContext): { world: World; change: Transaction } {
  const world = new World(t);
  world.write("changed.dll", "old");
  world.write("deleted/only.dll", "old");
  world.write("blocker", "a file, not a folder");
  const change = new Transaction(world.root);
  change.write("changed.dll", "new");
  change.write("created/deep/file.dll", "new");
  change.remove("deleted/only.dll");
  change.write("blocker/file.dll", "new");
  return { world, change };
}

test("a failed change puts everything back", (t) => {
  const { world, change } = failingChange(t);
  if (process.platform !== "win32") {
    for (const name of ["a:b.cfg", "a\\b.cfg"]) {
      world.write(name, "config");
      change.remove(name);
    }
  }
  // The change never reaches this one, so it has to stay alone: the server may
  // have it locked.
  world.write("later.dll", "old");
  change.write("later.dll", "new");
  const { ino } = statSync(join(world.root, "later.dll"));
  const before = world.snapshot();
  assert.throws(() => change.commit(), /Everything was undone/);
  assert.deepEqual(world.snapshot(), before);
  assert.equal(statSync(join(world.root, "later.dll")).ino, ino);
  assert.ok(!world.has("created"));
  assert.ok(!world.has(".gsam"));
});

test("a change that was cut off is undone on the next run", (t) => {
  const world = new World(t);
  world.write("changed.dll", "new");
  world.write("created.dll", "new");
  world.write("next.dll.gsam-partial", "ne");
  world.write(".gsam/tmp/0", "old");
  world.interrupt([
    { path: "changed.dll", backup: ".gsam/tmp/0" },
    { path: "created.dll", backup: null },
    { path: "next.dll", backup: null },
  ]);
  world.delete("changed.dll");
  world.write("changed.dll/in-the-way", "");
  assert.throws(
    () => recover(world.root),
    (error) =>
      error instanceof GsamError && /isn't undone yet/.test(error.message),
  );
  world.delete("changed.dll");
  assert.equal(recover(world.root), true, "it can be tried again");
  assert.deepEqual(world.snapshot(), { "changed.dll": "old" });
  assert.equal(recover(world.root), false);

  world.write(".gsam/tmp/0", "from a change that never started");
  assert.equal(recover(world.root), false);
  assert.deepEqual(world.snapshot(), { "changed.dll": "old" });
});

test("writing a file wins over removing it in the same change", (t) => {
  const world = new World(t);
  const change = new Transaction(world.root);
  change.remove("a");
  change.write("a", "kept");
  change.remove("a");
  change.commit();
  assert.equal(world.read("a"), "kept");
});

test("links stay links, also after undoing", (t) => {
  const { world, change: failing } = failingChange(t);
  const inWorld = (path: string) => join(world.root, path);
  world.write("shared.cfg", "old");
  try {
    symlinkSync(inWorld("shared.cfg"), inWorld("changed.cfg"));
    symlinkSync("shared.cfg", inWorld("deleted.cfg"));
  } catch {
    t.skip("this user can't create links on Windows");
    return;
  }
  const change = new Transaction(world.root);
  change.write("changed.cfg", "new");
  change.commit();
  assert.ok(lstatSync(inWorld("changed.cfg")).isSymbolicLink());
  assert.equal(world.read("shared.cfg"), "new");

  failing.remove("deleted.cfg");
  assert.throws(() => failing.commit(), /Everything was undone/);
  assert.equal(readlinkSync(inWorld("deleted.cfg")), "shared.cfg");
  assert.equal(world.read("deleted.cfg"), "new");
});

test("a changed file keeps its exact permissions", (t) => {
  const umask = process.umask(0o022);
  t.after(() => process.umask(umask));
  for (const mode of [0o664, 0o444]) {
    const world = new World(t);
    const file = join(world.root, "server.cfg");
    world.write("server.cfg", "old");
    chmodSync(file, mode);
    const before = statSync(file).mode; // Windows only knows read-only or not.
    const change = new Transaction(world.root);
    change.write("server.cfg", "new");
    change.commit();
    assert.equal(world.read("server.cfg"), "new");
    assert.equal(statSync(file).mode, before);
  }
});

/** A change where a file becomes a folder and a folder becomes a file. */
function swap(world: World): Transaction {
  world.write("a", "file");
  world.write("b/deep/file", "in a folder");
  const change = new Transaction(world.root);
  change.write("a/deep/file", "in a folder");
  change.remove("a");
  change.write("b", "file");
  change.remove("b/deep/file");
  return change;
}

test("a file can become a folder, and a folder a file, also when undone", (t) => {
  const world = new World(t);
  swap(world).commit();
  assert.deepEqual(world.snapshot(), {
    "a/deep/file": "in a folder",
    b: "file",
  });

  const other = new World(t);
  const change = swap(other);
  other.write("blocker", "a file, not a folder");
  change.write("blocker/file", "new");
  const before = other.snapshot();
  assert.throws(() => change.commit(), /Everything was undone/);
  assert.deepEqual(other.snapshot(), before);
});

test("a file that was just becoming a folder is put back", (t) => {
  for (const cutOff of ["a/deep/file.gsam-partial", "a/deep/file"]) {
    const world = new World(t);
    world.write(cutOff, "ne");
    world.write(".gsam/tmp/1", "file");
    const journal = [
      { path: "a/deep/file", backup: null },
      { path: "a", backup: ".gsam/tmp/1" },
    ];
    for (const entries of [journal, journal.toReversed()]) {
      world.write(".gsam/tmp/1", "file");
      world.interrupt(entries);
      assert.equal(recover(world.root), true);
      assert.deepEqual(world.snapshot(), { a: "file" });
      world.delete("a");
      world.write(cutOff, "ne");
    }
  }
});

test("folders keep their permissions when all their files are replaced", {
  skip: process.platform === "win32",
}, (t) => {
  for (const fail of [false, true]) {
    const world = new World(t);
    world.write("bin/a-1.dll", "1");
    world.write("blocker", "a file, not a folder");
    chmodSync(join(world.root, "bin"), 0o770);
    const change = new Transaction(world.root);
    change.remove("bin/a-1.dll");
    change.write("bin/a-2.dll", "2");
    if (fail) change.write("blocker/file", "new");
    if (fail) assert.throws(() => change.commit(), /Everything was undone/);
    else change.commit();
    assert.equal(statSync(join(world.root, "bin")).mode & 0o777, 0o770);
  }
});

test("a linked folder stays, even when its last file from GSAM is deleted", (t) => {
  const world = new World(t);
  world.write("shared/addon/a.dll", "a");
  world.write("shared/other.dll", "of another server");
  mkdirSync(join(world.root, "game"));
  symlinkSync(
    join(world.root, "shared"),
    join(world.root, "game/addons"),
    "junction",
  ); // Every Windows user may create these.
  const change = new Transaction(world.root);
  change.remove("game/addons/addon/a.dll");
  change.commit();
  assert.ok(!world.has("shared/addon"));
  assert.equal(world.read("game/addons/other.dll"), "of another server");
});

test("a finished change counts, even when its backups can't be deleted yet", (t) => {
  const world = new World(t);
  world.write("a.dll", "old");
  const change = new Transaction(world.root);
  change.write("a.dll", "new");
  const folder = process.cwd();
  t.after(() => process.chdir(folder));
  // Windows can't delete the folder a program runs in.
  change.commit(() => process.chdir(join(world.root, ".gsam/tmp")));
  process.chdir(folder);
  if (process.platform === "win32")
    assert.ok(existsSync(join(world.root, ".gsam/tmp")));
  assert.equal(recover(world.root), false);
  assert.equal(world.read("a.dll"), "new");
  assert.ok(!world.has(".gsam/tmp"));
});

test("root gives new files and folders to the owner of the server", {
  skip: process.getuid?.() !== 0,
}, (t) => {
  const world = new World(t);
  chownSync(world.root, 1234, 1234);
  const change = new Transaction(world.root);
  change.write("cfg/addon/x.cfg", "new");
  change.commit();
  for (const path of ["cfg", "cfg/addon", "cfg/addon/x.cfg"])
    assert.equal(statSync(join(world.root, path)).uid, 1234, path);
});

test("an undo journal can't change anything outside this folder", (t) => {
  const { ino } = statSync(new World(t).root);
  for (const entry of [
    { path: "../outside.txt", backup: ".gsam/tmp/0" },
    { path: "inside.txt", backup: "../secret.txt" },
    { path: "link/outside.txt", backup: ".gsam/tmp/0" },
  ]) {
    for (const journal of [[entry], { folder: ino, entries: [entry] }]) {
      const world = new World(t);
      world.write("../secret.txt", "secret");
      symlinkSync(join(world.root, ".."), join(world.root, "link"), "junction");
      world.write(".gsam/tmp/0", "planted");
      world.write(".gsam/tmp/journal.json", JSON.stringify(journal));
      assert.throws(
        () => recover(world.root),
        /copied from another folder[\s\S]*delete the \.gsam\/tmp folder/,
      );
      assert.ok(!world.has("../outside.txt") && !world.has("inside.txt"));
    }
  }
  const own = new World(t);
  own.write(".gsam/tmp/0", "old");
  own.interrupt([{ path: "../outside.txt", backup: ".gsam/tmp/0" }]);
  assert.throws(() => recover(own.root), /can't undo/);
  assert.ok(!own.has("../outside.txt"));
});
