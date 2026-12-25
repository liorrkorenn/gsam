import { buffer } from "node:stream/consumers";
import { crc32, gunzipSync } from "node:zlib";
import { extract } from "tar-stream";
import { fromBufferPromise } from "yauzl";
import { UnavailableError } from "../utils/errors.ts";

/**
 * `mode` is only set for programs, because the rest gets the server's usual
 * permissions.
 */
export type PackageFile = { body: Uint8Array; mode: number | undefined };
/** Files by path. Folder paths end with "/" and have empty contents. */
export type PackageFiles = Map<string, PackageFile>;

/** Opens the archive of addon `id`. Its paths can still be unsafe. */
export async function readArchive(
  id: string,
  fileName: string,
  data: Buffer,
): Promise<PackageFiles> {
  try {
    return cleanPaths(await readByKind(id, fileName, data));
  } catch (error) {
    if (error instanceof UnavailableError) throw error;
    throw new UnavailableError(
      id,
      `Couldn't open ${fileName}: ${(error as Error).message}`,
    );
  }
}

async function readByKind(
  id: string,
  fileName: string,
  data: Buffer,
): Promise<PackageFiles> {
  if (/\.(tar\.gz|tgz)$/i.test(fileName)) return readTar(id, gunzipSync(data));
  if (/\.zip$/i.test(fileName)) return readZip(id, data);
  throw new UnavailableError(
    id,
    `GSAM can't open this kind of file: ${fileName}`,
  );
}

async function readTar(id: string, data: Uint8Array): Promise<PackageFiles> {
  const files: PackageFiles = new Map();
  const tar = extract();
  tar.end(data);
  for await (const entry of tar) {
    const { name, type, mode } = entry.header;
    if (type !== "file" && type !== "directory")
      throw refuse(id, `${type}`, name);
    // Not every tool ends folder names with "/".
    const isFolder = type === "directory" && !name.endsWith("/");
    files.set(isFolder ? `${name}/` : name, {
      body: await buffer(entry),
      mode: programMode(mode),
    });
  }
  return files;
}

async function readZip(id: string, data: Buffer): Promise<PackageFiles> {
  const files: PackageFiles = new Map();
  const zip = await fromBufferPromise(data);
  for await (const entry of zip.eachEntry()) {
    const { fileName: name, externalFileAttributes } = entry;
    // Zero in archives made on Windows.
    const mode = externalFileAttributes >>> 16;
    if ((mode & 0o170000) === 0o120000) throw refuse(id, "symlink", name);
    const body = await buffer(await zip.openReadStreamPromise(entry));
    if (crc32(body) !== entry.crc32) throw new Error(`${name} is damaged`);
    files.set(name, { body, mode: programMode(mode) });
  }
  return files;
}

const programMode = (mode = 0): number | undefined =>
  mode & 0o100 ? 0o755 : undefined;

const refuse = (id: string, type: string, name: string): UnavailableError =>
  new UnavailableError(
    id,
    `The archive contains a ${type}, which GSAM can't install: ${name}`,
  );

/**
 * Some tools write backslashes or double slashes, and some tar files start
 * every path with "./", even that of the whole folder.
 */
function cleanPaths(files: PackageFiles): PackageFiles {
  const cleaned = [...files].map(
    ([path, file]) =>
      [
        path
          .replaceAll("\\", "/")
          .replace(/\/{2,}/g, "/")
          .replace(/^\.\//, ""),
        file,
      ] as const,
  );
  return new Map(cleaned.filter(([path]) => path !== ""));
}
