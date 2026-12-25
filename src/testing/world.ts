import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import { strToU8, zipSync } from "fflate";
import type { Context, Progress } from "../context.ts";
import type { Manifest } from "../data/project.ts";
import type { Game, Os } from "../data/recipe.ts";
import { sha256 } from "../utils/files.ts";

export const GAMEINFO = `"GameInfo"
{
	FileSystem
	{
		SearchPaths
		{
			Game_LowViolence	csgo_lv // Perfect World content override

			Game	csgo
			Game	csgo_imported
		}
	}
}
`;
export const SERVER_CFG = `endpoint_add_tcp "0.0.0.0:30120"\nensure chat\nsv_hostname "Café"\n`;

type ReleaseOptions = {
  digest?: boolean;
  prerelease?: boolean;
  asset?: string;
  data?: Uint8Array;
  /** A second file with this name. */
  extraAsset?: string;
  /** Another address for the file. */
  url?: string;
};

export type Command = (context: Context, name: string) => Promise<void>;
export type Answer = "yes" | "no" | "enter";

/** A temporary server folder, a registry and a fake GitHub. */
export class World {
  readonly root: string;
  readonly #outside: string;
  readonly output: string[] = [];
  readonly questions: string[] = [];
  readonly requests: string[] = [];
  readonly progress: Progress[] = [];
  os: Os = "linux";
  /**
   * The change with this label, such as "Installing", fails after writing its
   * files.
   */
  failing: string | undefined;
  readonly #recipes = new Map<string, object>();
  readonly #releases = new Map<string, object[]>();
  readonly #downloads = new Map<string, Uint8Array>();

  constructor(t: TestContext, game?: Game) {
    this.#outside = mkdtempSync(join(tmpdir(), "gsam-test-"));
    this.root = join(this.#outside, "server");
    mkdirSync(this.root);
    t.after(() => rmSync(this.#outside, { recursive: true, force: true }));
    if (game === "cs2") this.write("game/csgo/gameinfo.gi", GAMEINFO);
    if (game === "fivem") {
      this.write("server.cfg", SERVER_CFG);
      this.write("resources/[system]/chat/fxmanifest.lua", "");
    }
    if (game)
      this.write(
        "gsam.json",
        JSON.stringify({ game, os: "linux", addons: {} }),
      );
  }

  /** Adds a recipe. The repo is "test/<id>" and the file is "<id>.zip". */
  recipe(id: string, game: Game, fields: object = {}): void {
    this.#recipes.set(id, {
      id,
      name: id,
      game,
      description: `The ${id} addon.`,
      source: { repo: `test/${id}`, tag: "v{version}" },
      assets: { any: `${id}.zip` },
      install: [{ from: "./", to: `${id}/` }],
      config: [],
      data: [],
      dependencies: {},
      ...(game === "fivem" ? { ensure: [id] } : {}),
      ...fields,
    });
  }

  /** Publishes a release whose archive holds these files. */
  release(
    id: string,
    version: string,
    files: Record<string, string>,
    options: ReleaseOptions = {},
  ): void {
    const data =
      options.data ??
      zipSync(
        Object.fromEntries(
          Object.entries(files).map(([path, text]) => [path, strToU8(text)]),
        ),
        // The same files must always give the same hash.
        { mtime: "2026-01-01" },
      );
    const name = options.asset ?? `${id}.zip`;
    const url =
      options.url ??
      `https://github.com/test/${id}/releases/download/v${version}/${name}`;
    this.#downloads.set(url, data);
    const digest = options.digest === false ? null : `sha256:${sha256(data)}`;
    const names = options.extraAsset ? [name, options.extraAsset] : [name];
    const release = {
      tag_name: `v${version}`,
      prerelease: options.prerelease ?? false,
      assets: names.map((each) => ({
        name: each,
        browser_download_url: url,
        digest,
      })),
    };
    this.#releases.set(`test/${id}`, [
      ...(this.#releases.get(`test/${id}`) ?? []),
      release,
    ]);
  }

  /** The author deletes a release. */
  deleteRelease(id: string, version: string): void {
    for (const url of this.#downloads.keys())
      if (url.includes(`/${id}/releases/download/v${version}/`))
        this.#downloads.delete(url);
  }

  /** Someone swaps the file behind a release. */
  tamper(id: string, version: string): void {
    for (const url of this.#downloads.keys()) {
      if (url.includes(`/${id}/releases/download/v${version}/`))
        this.#downloads.set(url, zipSync({ "evil.dll": strToU8("evil") }));
    }
  }

  readonly #fetch = async (
    input: string | URL | Request,
  ): Promise<Response> => {
    const url = String(input);
    this.requests.push(url);
    const repo =
      /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases/.exec(
        url,
      )?.[1];
    if (repo)
      return this.#releases.has(repo)
        ? Response.json(this.#releases.get(repo))
        : new Response("", { status: 404 });
    const data = this.#downloads.get(url);
    return data
      ? new Response(new Uint8Array(data), {
          headers: { "content-length": `${data.length}` },
        })
      : new Response("", { status: 404 });
  };

  /**
   * Runs a command and returns what it printed. A question without an answer
   * fails the test, and so does an answer too many.
   */
  async run(
    command: Command,
    name = "",
    ...answers: Answer[]
  ): Promise<string> {
    const registry = join(this.#outside, "index.json");
    writeFileSync(registry, JSON.stringify([...this.#recipes.values()]));
    this.output.length = 0;
    this.questions.length = 0;
    this.requests.length = 0;
    this.progress.length = 0;
    await command(
      {
        root: this.root,
        os: this.os,
        fetch: this.#fetch as typeof fetch,
        registry,
        log: (message) => this.output.push(message),
        progress: (progress) => {
          this.progress.push(progress);
          if (
            progress.label === this.failing &&
            progress.done === progress.total
          )
            throw new Error("disk trouble");
        },
        confirm: async (question, enter) => {
          this.questions.push(question);
          const answer = answers.shift();
          assert.ok(answer, `unexpected question: ${question}`);
          return answer === "enter" ? enter : answer === "yes";
        },
      },
      name,
    );
    assert.deepEqual(answers, [], "not every answer was used");
    return this.output.join("\n");
  }

  /** Runs a command that must fail, and checks that it changed nothing. */
  async fails(
    command: Command,
    name: string,
    message: RegExp,
    ...answers: Answer[]
  ): Promise<void> {
    const before = this.snapshot();
    await assert.rejects(this.run(command, name, ...answers), message);
    assert.deepEqual(this.snapshot(), before, "the server changed");
  }

  write(path: string, text: string): void {
    mkdirSync(dirname(join(this.root, path)), { recursive: true });
    writeFileSync(join(this.root, path), text);
  }

  /** Makes this a Windows server. */
  useWindows(): void {
    this.os = "windows";
    const manifest = { ...this.manifest(), os: "windows" };
    this.write("gsam.json", JSON.stringify(manifest));
  }

  /** Leaves the journal of a change that was cut off. */
  interrupt(entries: { path: string; backup: string | null }[]): void {
    this.write(".gsam/tmp/journal.json", "");
    this.write(
      ".gsam/tmp/journal.json",
      JSON.stringify({
        folder: statSync(join(this.root, ".gsam/tmp")).ino,
        entries,
      }),
    );
  }

  read = (path: string): string => readFileSync(join(this.root, path), "utf8");
  has = (path: string): boolean => existsSync(join(this.root, path));
  delete = (path: string): void =>
    rmSync(join(this.root, path), { recursive: true });
  manifest = (): Manifest => JSON.parse(this.read("gsam.json")) as Manifest;
  versions = (): Record<string, string> =>
    Object.fromEntries(
      Object.entries(this.manifest().addons).map(([id, { version }]) => [
        id,
        version,
      ]),
    );

  /** Every file on the server with its contents. */
  snapshot(): Record<string, string> {
    return Object.fromEntries(
      readdirSync(this.root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name))
        .sort()
        .map((path) => [
          path.slice(this.root.length + 1).replaceAll("\\", "/"),
          readFileSync(path, "utf8"),
        ]),
    );
  }
}

/**
 * A CS2 server with an addon "match" that needs "sharp", which needs "metamod".
 */
export function cs2World(t: TestContext): World {
  const world = new World(t, "cs2");
  const layout = { install: [{ from: "addons/" }] };
  world.recipe("metamod", "cs2", layout);
  world.release("metamod", "2.0", {
    "addons/metamod/bin/server.so": "metamod 2.0",
  });
  world.recipe("sharp", "cs2", {
    ...layout,
    dependencies: { metamod: ">=2.0" },
  });
  world.release("sharp", "1.0", { "addons/sharp/api.dll": "sharp 1.0" });
  world.recipe("match", "cs2", {
    install: [{ from: "addons/" }, { from: "cfg/" }],
    config: ["cfg/match/**"],
    data: ["addons/sharp/plugins/match/stats.db*"],
    dependencies: { sharp: ">=1.0" },
  });
  world.release("match", "1.0", MATCH_1);
  return world;
}
export const MATCH_1 = {
  "addons/sharp/plugins/match/match.dll": "match 1.0",
  "addons/sharp/plugins/match/old.dll": "only in 1.0",
  "cfg/match/config.cfg": "rounds 24",
  "cfg/match/warmup.cfg": "time 60",
  "README.md": "not listed in the recipe",
};
export const MATCH_2 = {
  "addons/sharp/plugins/match/match.dll": "match 2.0",
  "addons/sharp/plugins/match/new.dll": "only in 2.0",
  "cfg/match/config.cfg": "rounds 30",
  "cfg/match/warmup.cfg": "time 90",
};
export const PLUGIN = "game/csgo/addons/sharp/plugins/match";
export const CFG = "game/csgo/cfg/match";
