import { createInterface, type Interface } from "node:readline";
import { setTimeout } from "node:timers/promises";
import type { Progress } from "../context.ts";
import { Cancelled } from "../utils/errors.ts";
import { toPrintable } from "../utils/text.ts";

const WIDTH = 24;
const LABEL = 12;
/**
 * Milliseconds in which the system hands over the keys that were pressed before
 * a question.
 */
const EARLY_KEYS = 50;
const megabytes = (bytes: number): string => (bytes / 1_000_000).toFixed(1);

/**
 * One line with a bar, or only the megabytes so far when the total isn't known.
 */
export function formatProgress({ label, done, total, unit }: Progress): string {
  const start = label.padEnd(LABEL);
  if (total === undefined) return `${start}  ${megabytes(done)} MB`;

  const part = total === 0 ? 1 : Math.min(done / total, 1);
  const filled = Math.floor(part * WIDTH);
  const bar = "█".repeat(filled) + "░".repeat(WIDTH - filled);
  const size =
    unit === "bytes" ? `  ${megabytes(done)} / ${megabytes(total)} MB` : "";

  return `${start}  ${bar}  ${`${Math.floor(part * 100)}%`.padStart(4)}${size}`;
}

type Output = { isTTY?: boolean; write: (text: string) => unknown };
type Input = NodeJS.ReadableStream & { isTTY?: boolean };

/**
 * Prints messages, keeps one progress bar up to date on the last line, and asks
 * questions.
 */
export class Terminal {
  readonly #output: Output;
  readonly #input: Input;
  #label: string | undefined;
  #shown = "";
  #reader: Interface | undefined;
  #answers: AsyncIterator<string> | undefined;
  /** Lines that were typed or piped in, but not used yet. */
  #unread = 0;

  constructor(output: Output, input: Input) {
    this.#output = output;
    this.#input = input;
  }

  log = (message: string): void => {
    this.endLine();
    this.#output.write(`${toPrintable(message)}\n`);
  };

  progress = (progress: Progress): void => {
    const { label } = progress;
    if (this.#label !== label) {
      this.endLine();
      this.#label = label;
      // In a log file or a pipe, a moving bar would only leave a mess.
      if (!this.#output.isTTY) this.#output.write(`${label}...\n`);
    }
    if (!this.#output.isTTY) return;

    const text = formatProgress(progress);
    if (text === this.#shown) return;

    this.#shown = text;
    this.#output.write(`\r${text}\x1b[K`);
  };

  /** Also works with piped answers. */
  confirm = async (question: string, enter: boolean): Promise<boolean> => {
    this.#reader ??= createInterface({ input: this.#input }).on(
      "line",
      () => this.#unread++,
    );
    this.#answers ??= this.#reader[Symbol.asyncIterator]();
    if (this.#input.isTTY) await this.#skipEarlyKeys(this.#answers);

    for (;;) {
      this.#output.write(`${question} ${enter ? "(Y/n)" : "(y/N)"} `);

      const line = await this.#answers.next();
      if (line.done) {
        this.#output.write("\n");
        throw new Cancelled();
      }
      this.#unread--;

      const answer = line.value.trim().toLowerCase();
      if (answer === "") return enter;
      if (answer === "y" || answer === "yes") return true;
      if (answer === "n" || answer === "no") return false;
    }
  };

  /**
   * Enter pressed during a download isn't an answer to the question after it.
   */
  async #skipEarlyKeys(answers: AsyncIterator<string>): Promise<void> {
    await setTimeout(EARLY_KEYS);
    for (; this.#unread > 0; this.#unread--) await answers.next();
  }

  /** Leaves the bar as it is and continues on a new line. */
  endLine(): void {
    if (this.#shown) this.#output.write("\n");

    this.#shown = "";
    this.#label = undefined;
  }

  close(): void {
    this.endLine();
    this.#reader?.close();
  }
}
