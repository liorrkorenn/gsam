/**
 * A problem the admin can understand and act on. Shown without a stack trace.
 */
export class GsamError extends Error {
  /** The problem alone, for commands that go on with the rest. */
  readonly reason: string;

  /**
   * `outcome` says what state the server is in, such as "Nothing was changed."
   */
  constructor(reason: string, outcome?: string) {
    super(outcome ? `${reason}\n${outcome}` : reason);
    this.reason = reason;
  }
}

/** GSAM can't install one addon, but others may be fine. */
export class UnavailableError extends GsamError {
  readonly id: string;

  constructor(id: string, reason: string, outcome?: string) {
    super(reason, outcome);
    this.id = id;
  }
}

/** Nothing could be done, for more than one reason. */
export class SeveralProblems extends GsamError {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.problems = problems;
  }
}

/** The admin answered "no", or closed the prompt. */
export class Cancelled extends GsamError {
  constructor() {
    super("Cancelled. Nothing was changed.");
  }
}
