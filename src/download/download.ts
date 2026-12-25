import type { Context } from "../context.ts";
import { GsamError, UnavailableError } from "../utils/errors.ts";
import { sha256 } from "../utils/files.ts";

/** For short answers. */
export const API_TIMEOUT = 30_000;
const DOWNLOAD_TIMEOUT = 15 * 60_000;

/**
 * Like `fetch`, but a failed connection becomes an error the admin can
 * understand.
 */
export async function request(
  context: Context,
  url: string,
  timeout: number,
  headers: HeadersInit = {},
  stop?: AbortSignal,
): Promise<Response> {
  const signals = [AbortSignal.timeout(timeout), ...(stop ? [stop] : [])];
  try {
    return await context.fetch(url, {
      headers,
      signal: AbortSignal.any(signals),
    });
  } catch (error) {
    const site = URL.canParse(url) ? new URL(url).host : url;
    throw new GsamError(
      `Couldn't reach ${site}. Check the internet connection. (${reasonOf(error)})`,
    );
  }
}

/**
 * fetch itself only says "fetch failed". The real reason is in `cause`, which
 * may have only a code.
 */
function reasonOf(error: unknown): string {
  const { message, cause } = error as Error;
  if (!(cause instanceof Error)) return message;
  return cause.message || (cause as NodeJS.ErrnoException).code || message;
}

export async function fetchText(
  context: Context,
  url: string,
): Promise<string> {
  const response = await request(context, url, API_TIMEOUT);
  if (!response.ok) {
    // GSAM can't exit while it still waits for the rest of the answer.
    await response.body?.cancel();
    throw new GsamError(`Couldn't download ${url} (HTTP ${response.status}).`);
  }
  return readText(url, response);
}

/** `name` says what is being downloaded. */
export const readText = async (
  name: string,
  response: Response,
): Promise<string> => new TextDecoder().decode(await readBody(name, response));

async function readBody(
  name: string,
  response: Response,
  report: (bytes: number) => void = () => {},
): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  try {
    for await (const chunk of response.body ?? []) {
      chunks.push(chunk);
      report(chunk.length);
    }
  } catch (error) {
    throw new GsamError(
      `The download of ${name} was cut off. Try again. (${reasonOf(error)})`,
    );
  }
  return Buffer.concat(chunks);
}

type DownloadRequest = { id: string; url: string; sha256: string | undefined };
type Download = { data: Buffer; sha256: string };
/** Finished downloads by address. */
export type Downloads = Map<string, Download>;

/**
 * Downloads addon files at the same time, and returns them in the same order.
 * Adds them to `finished`, and skips the ones that are in there already. A file
 * with an expected hash must match it.
 */
export async function downloadAll(
  context: Context,
  requests: DownloadRequest[],
  finished: Downloads,
): Promise<Download[]> {
  const left = requests.filter(({ url }) => !finished.has(url));
  if (left.length > 0) await downloadMissing(context, left, finished);
  return requests.map(({ url }) => finished.get(url)!);
}

/** If one download fails, the others stop. */
async function downloadMissing(
  context: Context,
  requests: DownloadRequest[],
  finished: Downloads,
): Promise<void> {
  const stop = new AbortController();
  try {
    // Wait for every size first, so the progress never jumps backwards.
    const responses = await Promise.all(
      requests.map(({ id, url }) => open(context, id, url, stop.signal)),
    );
    const sizes = responses.map((response) =>
      Number(response.headers.get("content-length")),
    );
    const total = sizes.every((size) => size > 0)
      ? sizes.reduce((sum, size) => sum + size, 0)
      : undefined;
    let done = 0;
    const report = (bytes: number) => {
      done += bytes;
      context.progress({ label: "Downloading", done, total, unit: "bytes" });
    };
    report(0);
    await Promise.all(
      requests.map(async (request, i) => {
        const download = await readChecked(request, responses[i]!, report);
        finished.set(request.url, download);
      }),
    );
  } catch (error) {
    stop.abort();
    throw error;
  }
}

async function open(
  context: Context,
  id: string,
  url: string,
  signal: AbortSignal,
): Promise<Response> {
  const response = await request(context, url, DOWNLOAD_TIMEOUT, {}, signal);
  if (response.status === 404)
    throw new UnavailableError(id, `The release of ${id} was deleted: ${url}`);
  if (!response.ok)
    throw new GsamError(`Couldn't download ${id} (HTTP ${response.status}).`);
  return response;
}

async function readChecked(
  { id, url, sha256: expected }: DownloadRequest,
  response: Response,
  report: (bytes: number) => void,
): Promise<Download> {
  const data = await readBody(id, response, report);
  const actual = sha256(data);
  if (expected && actual !== expected) {
    throw new UnavailableError(
      id,
      `The file for ${id} isn't the expected one, so it may have been tampered with: ${url}`,
    );
  }
  return { data, sha256: actual };
}
