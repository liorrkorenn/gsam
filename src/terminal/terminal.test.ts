import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { formatProgress, Terminal } from "./terminal.ts";

test("the bar shows percent, and size for downloads", () => {
  const half = "█".repeat(12) + "░".repeat(12);

  assert.equal(
    formatProgress({
      label: "Downloading",
      done: 5e6,
      total: 10e6,
      unit: "bytes",
    }),
    `Downloading   ${half}   50%  5.0 / 10.0 MB`,
  );
  assert.equal(
    formatProgress({ label: "Removing", done: 1, total: 2, unit: "steps" }),
    `Removing      ${half}   50%`,
  );
  assert.match(
    formatProgress({ label: "Removing", done: 0, total: 0, unit: "steps" }),
    /100%$/,
  );
  assert.equal(
    formatProgress({
      label: "Downloading",
      done: 5e6,
      total: undefined,
      unit: "bytes",
    }),
    "Downloading   5.0 MB",
  );
});

function capture(
  isTTY: boolean,
  input = new PassThrough(),
): { terminal: Terminal; written: string[] } {
  const written: string[] = [];
  const output = { isTTY, write: (text: string) => written.push(text) };
  return { written, terminal: new Terminal(output, input) };
}

test("a terminal redraws one line, skips repeats, and ends it before other text", () => {
  const { terminal, written } = capture(true);

  for (const done of [1, 1, 2])
    terminal.progress({ label: "Removing", done, total: 2, unit: "steps" });

  terminal.log("done");
  terminal.endLine();
  assert.equal(written.length, 4);
  assert.ok(written[0]!.startsWith("\rRemoving"));
  assert.deepEqual(written.slice(2), ["\n", "done\n"]);
});

test("a pipe gets one plain line for each step", () => {
  const { terminal, written } = capture(false);

  for (const label of ["Downloading", "Installing"]) {
    for (const done of [1, 2])
      terminal.progress({ label, done, total: 2, unit: "steps" });
  }

  terminal.log("done");
  assert.deepEqual(written, ["Downloading...\n", "Installing...\n", "done\n"]);

  // Hidden control codes are left out.
  terminal.log("a\x1b]0;title\x07b\rc\x9bd\n\té");
  assert.equal(written.at(-1), "a]0;titlebcd\n\té\n");
});

for (const isTTY of [true, false]) {
  const name = isTTY
    ? "keys pressed before a question don't answer it"
    : "piped answers may come before their questions";
  test(name, async (t) => {
    const input = Object.assign(new PassThrough(), { isTTY });
    const { terminal } = capture(isTTY, input);
    t.after(() => terminal.close());

    input.write("y\n");
    const first = terminal.confirm("First?", false);
    await setTimeout(200);
    if (isTTY) input.write("no\n");
    assert.equal(await first, !isTTY);

    input.write("y\ny\n");
    await setTimeout(20);
    const second = terminal.confirm("Second?", false);
    await setTimeout(200);
    input.end();
    if (isTTY) await assert.rejects(second, /Cancelled/);
    else assert.equal(await second, true);
  });
}
