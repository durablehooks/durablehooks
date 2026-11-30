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
 *
 * An environment's milestones name it as the directory has it (its name
 * and its workspace's, or "a member's local environment"), and say how
 * long after it was made they came; an environment the directory does not
 * have (deleted, or a stack with sign-in off) is named by its identifier
 * alone.
 */
import { DateTime } from "effect";
import type { EnvironmentFacts, Facts } from "./Facts.ts";
import type {
  Admission,
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  Notice,
  Sender,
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

/** `1 hour`, `3 hours`. */
const count = (n: number, unit: string): string =>
  `${n} ${unit}${n === 1 ? "" : "s"}`;

/**
 * How long after an environment was made something came, in the largest
 * whole unit that fits: minutes under an hour, hours under two days, days
 * after that. Under a minute (or a clock a little behind) is "within a
 * minute of being made".
 */
export const sinceMade = (
  createdAt: DateTime.Utc,
  at: DateTime.Utc,
): string => {
  const minutes = Math.floor(
    (DateTime.toEpochMillis(at) - DateTime.toEpochMillis(createdAt)) / 60_000,
  );
  if (minutes < 1) {
    return "within a minute of being made";
  }
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const amount =
    hours < 1
      ? count(minutes, "minute")
      : days < 2
        ? count(hours, "hour")
        : count(days, "day");
  return `${amount} after it was made`;
};

/**
 * An environment, as a notice's first line names it: by its name and its
 * workspace's, or by its identifier when the directory does not have it.
 */
const environmentWords = (
  environmentId: string,
  environment: EnvironmentFacts | undefined,
): string => {
  if (environment === undefined) {
    return `environment ${code(environmentId)}`;
  }
  const which = environment.local
    ? "a member's local environment"
    : escape(environment.name);
  return environment.workspaceName === undefined
    ? which
    : `${which} in ${escape(environment.workspaceName)}`;
};

/** The details of a notice about an environment: what to look it up by. */
const environmentDetails = (
  environmentId: string,
  environment: EnvironmentFacts | undefined,
): ReadonlyArray<string> =>
  environment === undefined
    ? [`environment ${code(environmentId)}`]
    : [
        `environment ${code(environmentId)}`,
        `slug ${code(environment.slug)}`,
        `workspace ${code(environment.workspaceId)}`,
      ];

/** A milestone of an environment's: what, which, and how soon. */
const milestone = (
  notice: { readonly environmentId: string; readonly at: DateTime.Utc },
  facts: Facts,
  what: string,
  extra: ReadonlyArray<string>,
  details: ReadonlyArray<string>,
): SlackMessage => {
  const since =
    facts.environment === undefined
      ? []
      : [sinceMade(facts.environment.createdAt, notice.at)];
  return message(
    [
      `${what} ${environmentWords(notice.environmentId, facts.environment)}`,
      ...extra,
      ...since,
    ].join(", "),
    [
      ...environmentDetails(notice.environmentId, facts.environment),
      ...details,
      when(notice.at),
    ],
  );
};

const firstRequest = (notice: FirstRequest, facts: Facts): SlackMessage =>
  milestone(
    notice,
    facts,
    "First webhook into",
    [],
    notice.source === null ? [] : [`source ${code(notice.source)}`],
  );

/** Who sent a delivery, in words. */
export const senderWords: Record<Sender, string> = {
  dispatch: "sent by the dispatcher",
  listen: "sent by a machine running dh listen",
};

const firstDelivery = (notice: FirstDelivery, facts: Facts): SlackMessage =>
  milestone(
    notice,
    facts,
    "First delivery from",
    [senderWords[notice.via]],
    [],
  );

const machineLinked = (notice: MachineLinked, facts: Facts): SlackMessage =>
  milestone(notice, facts, "First machine linked to", [], []);

/** The message a notice is posted as. */
export const messageOf = (notice: Notice, facts: Facts): SlackMessage => {
  switch (notice._tag) {
    case "SignedUp":
      return signedUp(notice);
    case "WorkspaceCreated":
      return workspaceCreated(notice, facts);
    case "FirstRequest":
      return firstRequest(notice, facts);
    case "FirstDelivery":
      return firstDelivery(notice, facts);
    case "MachineLinked":
      return machineLinked(notice, facts);
  }
};
