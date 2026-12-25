import { z } from "zod";
import type { Context } from "../context.ts";
import type { Recipe } from "../data/recipe.ts";
import type { Candidate, Lookup } from "../resolve/resolver.ts";
import { GsamError, UnavailableError } from "../utils/errors.ts";
import { matchesGlob } from "../utils/paths.ts";
import { parseJson } from "../utils/text.ts";
import { compareVersions, hasSuffix, isVersion } from "../utils/version.ts";
import { API_TIMEOUT, readText, request } from "./download.ts";

/**
 * Lists each addon's releases only once, because GitHub limits how often it
 * answers.
 */
export function createLookup(context: Context): Lookup {
  const cache = new Map<string, Promise<Candidate[]>>();
  return (recipe) => {
    const found = cache.get(recipe.id) ?? listCandidates(context, recipe);
    cache.set(recipe.id, found);
    return found;
  };
}

/** All releases that have a file for this OS, newest first. */
async function listCandidates(
  context: Context,
  recipe: Recipe,
): Promise<Candidate[]> {
  const { id, source, assets } = recipe;
  const pattern = "any" in assets ? assets.any : assets[context.os];
  if (!pattern)
    throw new UnavailableError(id, `${id} doesn't support ${context.os}.`);
  const releases = await listReleases(context, recipe);
  const candidates = releases.flatMap(
    (release) => toCandidate(release, source, pattern) ?? [],
  );
  if (candidates.length === 0)
    throw new UnavailableError(
      id,
      `${id} has no release GSAM can use on ${context.os}.`,
    );
  return candidates.sort((a, b) => compareVersions(b.version, a.version));
}

/** Undefined if GSAM can't use this release. */
function toCandidate(
  release: Release,
  { tag, prerelease }: Recipe["source"],
  pattern: string,
): Candidate | undefined {
  const version = findVersion(release.tag_name, tag);
  if (!version) return undefined;
  if (!prerelease && (release.prerelease || hasSuffix(version)))
    return undefined;
  const assets = release.assets.filter(({ name }) =>
    matchesGlob(name, pattern.replaceAll("{version}", version)),
  );
  const [asset] = assets;
  if (!asset) return undefined;
  return {
    version,
    url: asset.browser_download_url,
    sha256: /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1],
    ambiguous: assets.length > 1,
  };
}

/**
 * The version in the tag "v1.2", when the recipe says that tags look like
 * "v{version}".
 */
function findVersion(name: string, tag: string): string | undefined {
  const [prefix = "", suffix = ""] = tag.split("{version}");
  if (!name.startsWith(prefix) || !name.endsWith(suffix)) return undefined;
  const version = name.slice(prefix.length, name.length - suffix.length);
  return isVersion(version) ? version : undefined;
}

const Releases = z.array(
  z.object({
    tag_name: z.string(),
    draft: z.boolean().default(false),
    prerelease: z.boolean(),
    assets: z.array(
      z.object({
        name: z.string(),
        browser_download_url: z.string(),
        digest: z.string().nullish(),
      }),
    ),
  }),
);
type Release = z.infer<typeof Releases>[number];

/** The 100 most recent releases of the addon's repo. */
async function listReleases(
  context: Context,
  recipe: Recipe,
): Promise<Release[]> {
  const { repo } = recipe.source;
  const response = await request(
    context,
    `https://api.github.com/repos/${repo}/releases?per_page=100`,
    API_TIMEOUT,
    createHeaders(context.githubToken),
  );
  const json = parseJson(await readText(`the releases of ${repo}`, response));
  if (!response.ok) throw explainRefusal(recipe, response, json);
  const releases = Releases.safeParse(json);
  if (!releases.success)
    throw new GsamError(
      `GitHub sent an answer GSAM doesn't understand for ${repo}.`,
    );
  return releases.data.filter((release) => !release.draft);
}

function createHeaders(token: string | undefined): Record<string, string> {
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": "gsam",
  };
  if (!token) return headers;
  // Without this check, the error would show the token.
  if (!/^[!-~]+$/.test(token.trim()))
    throw new GsamError(
      "GITHUB_TOKEN isn't a valid token. Check that you copied all of it.",
    );
  return { ...headers, authorization: `Bearer ${token.trim()}` };
}

/**
 * An UnavailableError is about this repo only, so the other addons can go on.
 */
function explainRefusal(
  { id, source: { repo } }: Recipe,
  { status, headers }: Response,
  answer: unknown,
): GsamError {
  const isLimit =
    headers.get("x-ratelimit-remaining") === "0" || headers.has("retry-after");
  if (status === 429 || (status === 403 && isLimit))
    return new GsamError(
      "GitHub's hourly limit was reached. Try again later, or set GITHUB_TOKEN to raise it.",
    );
  if (status === 401)
    return new GsamError(
      "GitHub didn't accept your GITHUB_TOKEN. It may have expired.",
    );
  if (status === 404)
    return new UnavailableError(
      id,
      `GitHub has no repo named ${repo}. The recipe may need an update.`,
    );
  // GitHub blocked the repo, or the token isn't allowed to read it.
  if (status === 403 || status === 451) {
    const { message } = (answer ?? {}) as { message?: unknown };
    return new UnavailableError(
      id,
      `GitHub refused to list the releases of ${repo}: ${message ?? "it gave no reason."}`,
    );
  }
  return new GsamError(
    `GitHub couldn't list the releases of ${repo} (HTTP ${status}).`,
  );
}
