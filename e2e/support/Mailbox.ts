/**
 * The mail a hosted stack sent, read as a person reads their inbox: the
 * newest message to an address, the six-digit code in it, or the link in
 * an invitation.
 *
 * A stack started with a sender (`DURABLEHOOKS_MAIL_FROM`) sends account
 * mail through the local `send_email` simulator, which writes each message
 * to `.alchemy/local/email/`: its plain text in a file of its own under
 * `text/`, its HTML under `html/`, each with a random name, before the
 * request that sent it is answered. Nothing in a file names the stage that
 * wrote it, or even who it went to, except the words of the mail: every
 * account mail names its address in its first line ("Your code to confirm
 * <address> for Durablehooks is:"), and its code is a line of six digits on
 * its own; a mail with a link (an invitation to a workspace, or to sign up)
 * has it on a line of its own too. That is all this reads, as the
 * documentation describes a mail; it imports nothing of Durablehooks.
 *
 * Every address a hosted stage lets sign up carries the stage's name
 * (`LocalStack.addressFor`), so the mail to it is the stage's alone: a
 * journey never takes another stage's code for its own, and the stage's
 * mail is found and removed with it (`removeFor`), by the harness and by
 * the reaper alike.
 */
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { eventually, holds } from "./Eventually.ts";
import * as Repository from "./Repository.ts";

/** Where the local simulator writes every mail, for every stage. */
export const folder = join(Repository.alchemy, "local", "email");

/** One mail, as its plain text. */
export interface Mail {
  readonly path: string;
  readonly text: string;
  /** When it was written, in milliseconds. */
  readonly at: number;
  /** The six digits on a line of their own, or the empty string. */
  readonly code: string;
  /** The link on a line of its own, or the empty string. */
  readonly link: string;
  /**
   * What the mail is for, by its own words: a code that confirms an
   * address or resets a password, an invitation to join a workspace, or
   * word that the address may now sign up.
   */
  readonly kind: "confirm" | "reset" | "invitation" | "sign-up";
}

/** What a mail is for, by its own words. */
const kindOf = (text: string): Mail["kind"] =>
  text.includes("set a new password")
    ? "reset"
    : text.includes("to join the workspace")
      ? "invitation"
      : text.includes("may now create an account")
        ? "sign-up"
        : "confirm";

const files = (kind: "text" | "html"): ReadonlyArray<string> => {
  const directory = join(folder, kind);
  try {
    return readdirSync(directory).map((name) => join(directory, name));
  } catch {
    return [];
  }
};

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    // Removed while it was listed.
    return "";
  }
};

/** Every mail to `address`, oldest first. */
export const to = (address: string): ReadonlyArray<Mail> =>
  files("text")
    .map((path) => ({ path, text: read(path) }))
    .filter(({ text }) =>
      (text.split("\n")[0] ?? "").includes(` ${address.toLowerCase()} `),
    )
    .map(({ path, text }) => ({
      path,
      text,
      at: existsSync(path) ? statSync(path).mtimeMs : 0,
      code: /^(\d{6})$/m.exec(text)?.[1] ?? "",
      link: /^(https?:\/\/\S+)$/m.exec(text)?.[1] ?? "",
      kind: kindOf(text),
    }))
    .sort((a, b) => a.at - b.at || a.path.localeCompare(b.path));

/**
 * The code in the newest mail of `kind` to `address`, waiting a little for
 * it: the stack writes a mail before it answers, so it is there by the
 * time a journey asks, but a page in Chrome may still be on its way.
 * `after` leaves out mail written before it, in milliseconds.
 */
export const code = (
  address: string,
  kind: "confirm" | "reset",
  options: { readonly after?: number } = {},
) =>
  eventually(
    Effect.suspend(() => {
      const mails = to(address).filter(
        (mail) =>
          mail.kind === kind &&
          mail.code !== "" &&
          mail.at >= (options.after ?? 0),
      );
      return Effect.map(
        holds(`a ${kind} mail to ${address}`, mails, (all) => all.length > 0),
        (all) => all[all.length - 1]?.code ?? "",
      );
    }),
    { what: `a ${kind} code mailed to ${address}`, within: "10 seconds" },
  );

/**
 * The link in the newest mail of `kind` to `address` (an invitation, or
 * word that it may sign up), waiting a little for it as `code` does.
 * `after` leaves out mail written before it, in milliseconds.
 */
export const link = (
  address: string,
  kind: "invitation" | "sign-up",
  options: { readonly after?: number } = {},
) =>
  eventually(
    Effect.suspend(() => {
      const mails = to(address).filter(
        (mail) =>
          mail.kind === kind &&
          mail.link !== "" &&
          mail.at >= (options.after ?? 0),
      );
      return Effect.map(
        holds(`a ${kind} mail to ${address}`, mails, (all) => all.length > 0),
        (all) => all[all.length - 1]?.link ?? "",
      );
    }),
    { what: `a ${kind} link mailed to ${address}`, within: "10 seconds" },
  );

/**
 * Every file of a mail that names `fragment`, text and HTML: the mail to
 * a stage's addresses, by the part of them that names the stage.
 */
export const filesFor = (fragment: string): ReadonlyArray<string> =>
  [...files("text"), ...files("html")].filter((path) =>
    read(path).includes(fragment),
  );

/** Removes the mail that names `fragment`, and returns what it removed. */
export const removeFor = (fragment: string) =>
  Effect.sync(() => {
    const found = filesFor(fragment);
    for (const path of found) {
      rmSync(path, { force: true });
    }
    return found;
  });
