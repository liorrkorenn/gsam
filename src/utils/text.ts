import leven from "leven";

export const plural = (count: number, noun: string): string =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Indented lines for a message, with at most `limit` paths. */
export const listPaths = (paths: string[], limit: number): string[] => [
  ...paths.slice(0, limit).map((path) => `  ${path}`),
  ...(paths.length > limit ? [`  and ${paths.length - limit} more`] : []),
];

/**
 * Without control codes, which could change the terminal. They can be in the
 * names of an addon's files.
 */
export const toPrintable = (text: string): string =>
  text.replace(/[^\P{Cc}\n\t]/gu, "");

/** True if `a` is probably a typo of `b`, or a part of it. */
export function isSimilar(a: string, b: string): boolean {
  if (a.length >= 3 && (a.includes(b) || b.includes(a))) return true;
  return leven(a, b) <= Math.min(2, Math.floor(b.length / 3));
}

/** Undefined if the text isn't JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
