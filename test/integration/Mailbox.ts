/**
 * The mail a stack with mail on has sent, as the local `send_email`
 * simulator stored it: the plain text of each message in a file of its own
 * under `.alchemy/local/email/text/` (`StageFiles.mailFolder`), written
 * before the send that wrote it returns. A file does not say who it was
 * sent to, but every account mail names its address in its first line
 * (`RenderedMail`), so the mail to an address is the files that name it.
 * A code is a line of six digits; an invitation's link a line of its own.
 *
 * Files are ordered by when they were written, newest last. A test gives
 * each account an address no earlier run used, so mail left from another
 * run, or another file, is never taken for its own. What a run writes here
 * is removed when it ends (`preload.ts`).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as StageFiles from "../support/StageFiles.ts";

/** One message as the simulator stored its text. */
export interface Mail {
  readonly text: string;
  /** The six digits on a line of their own, in a mail with a code. */
  readonly code: string;
  /** The link on a line of its own, in a mail with one. */
  readonly link: string;
  /** What the mail is for, by its own words. */
  readonly kind: "verification" | "reset" | "invitation" | "sign-up";
}

/** What a mail is for, by its own words. */
const kindOf = (text: string): Mail["kind"] =>
  text.includes("set a new password")
    ? "reset"
    : text.includes("to join the workspace")
      ? "invitation"
      : text.includes("may now create an account")
        ? "sign-up"
        : "verification";

const textFolder = () => join(StageFiles.mailFolder(), "text");

const files = (): ReadonlyArray<string> => {
  try {
    return readdirSync(textFolder()).map((name) => join(textFolder(), name));
  } catch {
    return [];
  }
};

/**
 * A listed file's text and when it was written: none if it was removed
 * after it was listed (another run's `preload.ts` removes what that run
 * wrote). Any other failure to read it is the test's failure.
 */
const read = (
  path: string,
): ReadonlyArray<{ path: string; at: number; text: string }> => {
  try {
    return [
      { path, at: statSync(path).mtimeMs, text: readFileSync(path, "utf8") },
    ];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw error;
  }
};

/** Every mail sent to `address`, oldest first. */
export const to = (address: string): ReadonlyArray<Mail> =>
  files()
    .flatMap(read)
    .filter(({ text }) => text.split("\n")[0]?.includes(` ${address} `))
    .sort((a, b) => a.at - b.at || a.path.localeCompare(b.path))
    .map(({ text }) => ({
      text,
      code: /^(\d{6})$/m.exec(text)?.[1] ?? "",
      link: /^(https?:\/\/\S+)$/m.exec(text)?.[1] ?? "",
      kind: kindOf(text),
    }));

/**
 * The newest mail to `address`, of `kind` if given; a test that finds none
 * fails here.
 */
export const newest = (address: string, kind?: Mail["kind"]): Mail => {
  const all = to(address).filter(
    (mail) => kind === undefined || mail.kind === kind,
  );
  const last = all[all.length - 1];
  if (last === undefined) {
    throw new Error(`No mail was sent to ${address}.`);
  }
  return last;
};
