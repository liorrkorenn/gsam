/**
 * Versions are dotted numbers of any length ("0.9.3", "2.0.0.1494"), optionally
 * with "-suffix".
 */
export const isVersion = (text: string): boolean =>
  /^\d+(\.\d+)*(-[\w.-]+)?$/.test(text);
export const hasSuffix = (version: string): boolean => version.includes("-");

/** Compares text, but numbers in it by their value: "9" comes before "10". */
const { compare } = new Intl.Collator("en", { numeric: true });

/**
 * Negative when a is older than b. "1.0-beta" is older than "1.0", which is the
 * same as "1.0.0".
 */
export function compareVersions(a: string, b: string): number {
  const [numbersA, suffixA] = split(a);
  const [numbersB, suffixB] = split(b);

  return (
    compare(numbersA, numbersB) ||
    Number(!suffixA) - Number(!suffixB) ||
    compare(suffixA, suffixB)
  );
}

/** Splits "1.2.0-beta" into "1.2" and "beta". */
function split(version: string): [numbers: string, suffix: string] {
  const [numbers = "", suffix = ""] = version.split(/-(.*)/);

  return [numbers.replace(/(\.0+)+$/, ""), suffix];
}

const CHECKS: Record<string, (order: number) => boolean> = {
  ">=": (order) => order >= 0,
  "<=": (order) => order <= 0,
  ">": (order) => order > 0,
  "<": (order) => order < 0,
  "=": (order) => order === 0,
};

/**
 * A range is "*", or space-separated conditions that must all hold: ">=1.2 <2".
 */
function conditionsOf(range: string): { operator: string; wanted: string }[] {
  if (range === "*") return [];

  return range.split(" ").map((condition) => {
    const operator = /^[<>]?=?/.exec(condition)![0];

    return {
      operator: operator || "=",
      wanted: condition.slice(operator.length),
    };
  });
}

export const isRange = (text: string): boolean =>
  conditionsOf(text).every(({ wanted }) => isVersion(wanted));

/** True if the version is in the range. */
export const satisfies = (version: string, range: string): boolean =>
  conditionsOf(range).every(({ operator, wanted }) => {
    // "2.0-beta" is older than "2.0", but "<2" is meant to keep it out too.
    const isWholeVersion = operator === "<" && !hasSuffix(wanted);
    const compared = isWholeVersion ? split(version)[0] : version;
    return CHECKS[operator]!(compareVersions(compared, wanted));
  });
