import picomatch from "picomatch";

/**
 * True for a relative path with single forward slashes that cannot leave its
 * root folder.
 */
export function isSafePath(path: string): boolean {
  if (path === "" || path.startsWith("/") || /[\\:\0]|\/\//.test(path))
    return false;

  return !path
    .split("/")
    .some((segment) => segment === ".." || segment === ".");
}

/**
 * Matches a path against a glob. Only "*", "**" and "?" are special, because
 * FiveM has folders such as "[gsam]".
 */
export function matchesGlob(path: string, glob: string): boolean {
  const escaped = glob.replace(/[^\w/*? .-]/gu, "\\$&");
  return picomatch.isMatch(path, escaped, {
    dot: true,
    strictSlashes: true,
    windows: false,
  });
}

export const matchesAny = (path: string, globs: string[]): boolean =>
  globs.some((glob) => matchesGlob(path, glob));
