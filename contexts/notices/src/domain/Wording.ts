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
 *
 * What an operator did starts with how it ended ("Operator action
 * failed: ..."), then names the action as the control plane's Log does,
 * as something to do ("Suspend an environment"), never as done: a failed
 * or interrupted action must not read as one that happened. The reason
 * the operator typed for the log follows, quoted and cut short, and a
 * link to the thing's history in the Log where the notifier knows where
 * the control plane is.
 */
import { DateTime } from "effect";
import type { EnvironmentFacts, Facts } from "./Facts.ts";
import type {
  ActionOutcome,
  ActionTarget,
  Admission,
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  Notice,
  OperatorActed,
  OperatorSignedIn,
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

/**
 * Every action the operator log records, in the words the control plane's
 * Log shows it with (`apps/web/src/admin/domain/Actions.ts`, which this
 * context cannot import: change one, change the other). An action not
 * here, from a server newer than this table, is shown by its dotted name.
 */
export const actionWords: Readonly<Record<string, string>> = {
  "operator.sign-in": "Sign in",
  "sign-up.allow": "Allow an address to sign up",
  "sign-up.disallow": "Stop an address signing up",
  "person.end-sessions": "End a person's sessions",
  "person.disable": "Disable an account",
  "person.enable": "Enable an account",
  "api-key.revoke": "Revoke an API key",
  "environment.suspend": "Suspend an environment",
  "environment.resume": "Resume an environment",
  "environment.delete": "Delete an environment",
};

/** An action, in words, or its dotted name as code when it is not known. */
const actionText = (action: string): string =>
  actionWords[action] ?? code(action);

/**
 * How an operator's action ended, as the first line opens. A failure is
 * said to be one, and an interruption that whether it took effect is not
 * known: neither reads as done.
 */
export const outcomeWords: Record<ActionOutcome, string> = {
  succeeded: "Operator action succeeded",
  failed: "Operator action failed",
  interrupted:
    "Operator action interrupted (it may or may not have taken effect)",
};

/** The longest reason quoted: the log keeps up to 500 characters. */
export const reasonLength = 300;

/**
 * The operator's reason, as a Slack quote: cut to `reasonLength` (with an
 * ellipsis), escaped, its blank lines dropped, each line quoted.
 */
export const quoteReason = (reason: string): string => {
  const trimmed = reason.trim();
  const cut =
    trimmed.length > reasonLength
      ? `${trimmed.slice(0, reasonLength - 1).trimEnd()}…`
      : trimmed;
  return escape(cut)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => `>${line}`)
    .join("\n");
};

/** A link in `mrkdwn`: the address escaped, as Slack reads it back. */
const link = (url: string, text: string): string =>
  `<${escape(url)}|${escape(text)}>`;

/**
 * What an operator's action was done to, in a few words: the thing as the
 * directory has it, where the notifier found it, or else what the log
 * named it by (its label, or its identifier).
 */
const targetWords = (target: ActionTarget, facts: Facts): string => {
  const named = target.label ?? target.id;
  switch (target.kind) {
    case "environment":
      return facts.environment === undefined
        ? `environment ${code(named)}`
        : environmentWords(target.id, facts.environment);
    case "api-key":
      return facts.environment === undefined
        ? `API key ${code(target.id)}`
        : `an API key of ${environmentWords(target.id, facts.environment)}`;
    case "user":
      return facts.personEmail === undefined
        ? `account ${code(target.id)}`
        : escape(facts.personEmail);
    case "workspace":
      return facts.workspaceName === undefined
        ? `workspace ${code(named)}`
        : escape(facts.workspaceName);
    case "sign-up-address":
      return escape(target.id);
    default:
      return `${escape(target.kind)} ${code(named)}`;
  }
};

/** What to look an operator's target up by, in the details line. */
const targetDetails = (
  target: ActionTarget,
  facts: Facts,
): ReadonlyArray<string> => {
  switch (target.kind) {
    case "environment":
      return facts.environment === undefined
        ? [
            `environment ${code(target.id)}`,
            ...(target.label === undefined
              ? []
              : [`slug ${code(target.label)}`]),
          ]
        : environmentDetails(target.id, facts.environment);
    case "api-key":
      return [
        `API key ${code(target.id)}`,
        ...(facts.environment === undefined
          ? []
          : [
              `slug ${code(facts.environment.slug)}`,
              `workspace ${code(facts.environment.workspaceId)}`,
            ]),
      ];
    case "user":
      return [`account ${code(target.id)}`];
    case "sign-up-address":
      return [];
    default:
      return [`${escape(target.kind)} ${code(target.id)}`];
  }
};

/** The quieter lines every operator notice ends with. */
const operatorDetails = (
  notice: { readonly entryId: string; readonly recorded: boolean },
  details: ReadonlyArray<string>,
  at: DateTime.Utc,
  facts: Facts,
  linkText: string,
): ReadonlyArray<string> => [
  ...details,
  `log entry ${code(notice.entryId)}`,
  ...(notice.recorded
    ? []
    : ["its end could not be written to the Log, which still says it started"]),
  when(at),
  ...(facts.logUrl === undefined ? [] : [link(facts.logUrl, linkText)]),
];

const operatorActed = (notice: OperatorActed, facts: Facts): SlackMessage => {
  const on =
    notice.target === null ? "" : ` (${targetWords(notice.target, facts)})`;
  const line = `${outcomeWords[notice.outcome]}: ${actionText(notice.action)}${on}, by ${escape(notice.operatorEmail)}`;
  const reason =
    notice.reason === null || notice.reason.trim() === ""
      ? []
      : [new Section({ text: quoteReason(notice.reason) })];
  return new SlackMessage({
    text: line,
    blocks: [
      new Section({ text: line }),
      ...reason,
      new Context({
        elements: [
          operatorDetails(
            notice,
            notice.target === null ? [] : targetDetails(notice.target, facts),
            notice.at,
            facts,
            "Its history in the control plane",
          ).join(" · "),
        ],
      }),
    ],
  });
};

/** How a sign-in to the control plane ended, as its line opens. */
export const signInWords: Record<ActionOutcome, string> = {
  succeeded: "Operator signed in to the control plane",
  failed: "Failed sign-in to the control plane",
  interrupted:
    "Sign-in to the control plane interrupted (it may or may not have signed in)",
};

const operatorSignedIn = (
  notice: OperatorSignedIn,
  facts: Facts,
): SlackMessage =>
  message(
    `${signInWords[notice.outcome]}: ${escape(notice.email)}`,
    operatorDetails(
      notice,
      notice.operatorId === null ? [] : [`account ${code(notice.operatorId)}`],
      notice.at,
      facts,
      "Their sign-ins in the control plane",
    ),
  );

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
    case "OperatorActed":
      return operatorActed(notice, facts);
    case "OperatorSignedIn":
      return operatorSignedIn(notice, facts);
  }
};
