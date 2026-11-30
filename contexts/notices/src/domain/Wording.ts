/**
 * What each notice says (docs/notices.md, "What each says"): a pure
 * function from a notice, and what the notifier looked up for it, to the
 * Slack message posted.
 *
 * The first line says what happened, in a few words, and is also the
 * message's `text`, which a notification shows. The details (identifiers,
 * when) follow in a context line, for whoever wants to look the thing up
 * in the control plane.
 *
 * Everything a person chose (an email address, a name, a slug) is escaped
 * for Slack before it is put in a message: `&`, `<` and `>` are the three
 * Slack reads as markup, so a name like `<!channel>` cannot mention anyone
 * and none can make a link. A fact that was not looked up is left out,
 * never guessed.
 */
import { DateTime } from "effect";
import type { Facts } from "./Facts.ts";
import type {
  Admission,
  Notice,
  SignedUp,
  WorkspaceCreated,
} from "./Notice.ts";
import { Context, Section, SlackMessage } from "./SlackMessage.ts";

/** Text a person chose, made safe to put in `mrkdwn`. */
export const escape = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A time as a person reads it in the channel: `2026-11-30 12:04 UTC`. */
export const when = (at: DateTime.Utc): string =>
  `${DateTime.formatIso(at).slice(0, 16).replace("T", " ")} UTC`;

/** An identifier, set as code so it can be copied whole. */
const code = (text: string): string => `\`${escape(text)}\``;

/** How an address was let sign up, in words. */
export const admissionWords: Record<Admission, string> = {
  listed: "on the deployment's sign-up list",
  added: "added by an operator",
  operator: "an operator's address",
};

const message = (line: string, details: ReadonlyArray<string>) =>
  new SlackMessage({
    text: line,
    blocks: [
      new Section({ text: line }),
      new Context({ elements: [details.join(" · ")] }),
    ],
  });

const signedUp = (notice: SignedUp): SlackMessage => {
  const name =
    notice.name === null || notice.name.trim() === ""
      ? ""
      : ` (${escape(notice.name.trim())})`;
  const admission =
    notice.admission === null ? "" : `, ${admissionWords[notice.admission]}`;
  return message(`New sign-up: ${escape(notice.email)}${name}${admission}`, [
    `account ${code(notice.userId)}`,
    when(notice.at),
  ]);
};

const workspaceCreated = (
  notice: WorkspaceCreated,
  facts: Facts,
): SlackMessage => {
  const first =
    facts.firstWorkspace === true
      ? ", their first"
      : facts.firstWorkspace === false
        ? ", not their first"
        : "";
  return message(
    `New workspace: ${escape(notice.name)}, made by ${escape(notice.creatorEmail)}${first}`,
    [
      `workspace ${code(notice.workspaceId)}`,
      `slug ${code(notice.slug)}`,
      `by account ${code(notice.creatorId)}`,
      when(notice.at),
    ],
  );
};

/** The message a notice is posted as. */
export const messageOf = (notice: Notice, facts: Facts): SlackMessage => {
  switch (notice._tag) {
    case "SignedUp":
      return signedUp(notice);
    case "WorkspaceCreated":
      return workspaceCreated(notice, facts);
  }
};
