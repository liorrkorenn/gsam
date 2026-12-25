import assert from "node:assert/strict";
import { test } from "node:test";
import type { Context } from "../context.ts";
import type { Recipe } from "../data/recipe.ts";
import { GsamError, UnavailableError } from "../utils/errors.ts";
import { createLookup } from "./github.ts";
import { loadRegistry } from "./registry.ts";

const context = (
  registry: string,
  respond: () => Response = () => new Response("[]"),
): Context => ({
  root: ".",
  os: "linux",
  registry,
  fetch: async () => respond(),
  log() {},
  progress() {},
  confirm: async () => false,
});
const recipe = {
  id: "a",
  source: { repo: "a/b", tag: "{version}" },
  assets: { any: "a.zip" },
} as Recipe;
const cutOff = () =>
  new Response(
    new ReadableStream({
      pull: (stream) => stream.error(new TypeError("terminated")),
    }),
  );

test("problems with the addon list are explained, not reported as bugs", async () => {
  const address = "https://example.com/index.json";
  for (const [each, message] of [
    [
      context("no/such/index.json"),
      /Couldn't read the addon list at no\/such\/index\.json/,
    ],
    [context(address, cutOff), /download of .* was cut off/],
    [context(address, () => new Response("", { status: 500 })), /HTTP 500/],
    [context(address, () => new Response("<html>")), /is damaged/],
    [{ ...context("http://"), fetch }, /Couldn't reach http:\/\//],
    [{ ...context("http://127.0.0.1:9"), fetch }, /127\.0\.0\.1:9.*bad port/],
  ] as const) {
    await assert.rejects(
      loadRegistry(each),
      (error) => error instanceof GsamError && message.test(error.message),
    );
  }

  // GSAM can't exit while it still waits for the rest of an answer.
  let waiting = true;
  const endless = new ReadableStream({
    cancel() {
      waiting = false;
    },
  });
  const refuse = () => new Response(endless, { status: 500 });
  await assert.rejects(loadRegistry(context(address, refuse)), /HTTP 500/);
  assert.equal(waiting, false);
});

test("problems with GitHub's answer are explained", async () => {
  for (const [respond, message] of [
    [() => new Response("<html>"), /doesn't understand/],
    [cutOff, /download of the releases of a\/b was cut off/],
    [
      () =>
        new Response("", {
          status: 403,
          headers: { "x-ratelimit-remaining": "0" },
        }),
      /hourly limit/,
    ],
    [
      () => new Response("", { status: 403, headers: { "retry-after": "60" } }),
      /hourly limit/,
    ],
    [() => new Response("", { status: 429 }), /hourly limit/],
    [
      () => Response.json({ message: "No classic tokens." }, { status: 403 }),
      /refused .* a\/b: No classic tokens\./,
    ],
    [() => new Response("", { status: 403 }), /refused .* a\/b/],
    [
      () => new Response("", { status: 401 }),
      /didn't accept your GITHUB_TOKEN/,
    ],
    [() => new Response("", { status: 500 }), /HTTP 500/],
  ] as const) {
    await assert.rejects(
      createLookup(context("", respond))(recipe),
      (error) => error instanceof GsamError && message.test(error.message),
    );
  }

  // The message must not show the token.
  const badToken = { ...context(""), fetch, githubToken: "secret\nx" };
  await assert.rejects(
    createLookup(badToken)(recipe),
    /: GITHUB_TOKEN isn't a valid token\. Check that you copied all of it\.$/,
  );
});

test("only releases that fit the recipe and this system count", async () => {
  const source = { ...recipe.source, tag: "r{version}" };
  const tagged = { ...recipe, source };
  const release = (tag_name: string, name = "a.zip") => ({
    tag_name,
    prerelease: false,
    assets: [{ name, browser_download_url: "https://example.com/a.zip" }],
  });
  const others = [
    release("v4.0"),
    release("rolling"),
    release("r3.0", "source.zip"),
    { ...release("r3.0"), prerelease: true },
  ];
  const sent: unknown[] = [];
  const github = (releases: object[]): Context => ({
    ...context(""),
    githubToken: "token",
    fetch: async (_url, options) => {
      sent.push(options?.headers);
      return Response.json(releases);
    },
  });
  const lookup = createLookup(github([...others, release("r1.0")]));
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      (await lookup(tagged)).map(({ version }) => version),
      ["1.0"],
    );
  assert.equal(sent.length, 1, "asked GitHub twice");
  assert.match(JSON.stringify(sent), /"authorization":"Bearer token"/);

  const none = createLookup(github(others))(tagged);
  await assert.rejects(none, /a has no release GSAM can use on linux/);
  const assets = { windows: "a.zip" };
  const windows = createLookup(github(others))({ ...recipe, assets });
  await assert.rejects(windows, /a doesn't support linux/);
});

test("a repo that GitHub blocked or deleted doesn't stop the other addons", async () => {
  const blocked = { message: "Repository access blocked" };
  for (const status of [403, 404, 451]) {
    const github = context("", () => Response.json(blocked, { status }));
    await assert.rejects(
      createLookup(github)(recipe),
      (error) => error instanceof UnavailableError && error.id === "a",
      `HTTP ${status}`,
    );
  }
});
