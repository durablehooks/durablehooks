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
 *
 * A finding of the scheduled checks (alerts) says what was found and where
 * in its first line, with the numbers that made it one, and, when it is
 * said again after its cool-down, since when it has been true. One that is
 * over says so, and for how long it was not. The daily digest (growth)
 * gives each figure against the day before, as the control plane's
 * Overview does: never a percentage of nothing, and the share that failed
 * only of deliveries that settled. A day with nothing in it says "no
 * activity" rather than a list of zeros.
 *
 * An error (alerts) names its Worker, its kind and its message, already
 * cleaned of anything a tenant's (`ErrorTrace.ts`) and set as code, and
 * how many times it happened: "New error in api: HTTP 503, `...` (3
 * times)". Many new at once are one message listing the most frequent,
 * and what kept happening is one message an hour, most first; in the
 * error's own thread, only how many more times.
 *
 * A deploy (growth) says which commit, its message's first line, who
 * pushed it and a link to the run: "Deploying prod: `abc1234` Fix the
 * pager, pushed by ada"; its end says how it ended in the same words, and
 * when Cloudflare refused part of it, that CI's token may lack a
 * permission.
 *
 * A notice that replies in a thread may add a line to the thread's first
 * message (`noteOf`), which is then edited to show them (`withNotes`), so
 * the channel shows how far a customer got, or that a finding is over,
 * without opening the thread.
 */
import { DateTime } from "effect";
import type { ErrorGroup } from "./ErrorGroups.ts";
import type { EnvironmentFacts, Facts } from "./Facts.ts";
import type { CanaryDown, Check, Found } from "./Found.ts";
import type {
  ActionOutcome,
  ActionTarget,
  Admission,
  DeployEnded,
  DeployOutcome,
  DeployStarted,
  Digest,
  ErrorsRolledUp,
  ErrorsSeen,
  Figure,
  Finding,
  FirstDelivery,
  FirstRequest,
  MachineLinked,
  NewErrors,
  Notice,
  OperatorActed,
  OperatorSignedIn,
  Recovered,
  Sender,
  SignedUp,
  WorkspaceCreated,
} from "./Notice.ts";
import { chooseAction } from "./SlackChannels.ts";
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
  invited: "invited to a workspace",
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
  "operator.passkey-sign-in": "Sign in with a passkey",
  "sign-up.allow": "Allow an address to sign up",
  "sign-up.disallow": "Stop an address signing up",
  "sign-up.invite": "Mail an address that it may sign up",
  "sign-up.invite-again": "Mail an address again that it may sign up",
  "person.end-sessions": "End a person's sessions",
  "person.disable": "Disable an account",
  "person.enable": "Enable an account",
  "api-key.revoke": "Revoke an API key",
  "environment.suspend": "Suspend an environment",
  "environment.resume": "Resume an environment",
  "environment.delete": "Delete an environment",
  "secrets-key.reseal": "Re-encrypt secrets under the sealing key",
  "canary.run": "Run the canary",
  "slack.channels": "Choose the Slack channels",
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
    case "canary":
      // A run's target is the scenarios asked for by name, `*` for all.
      return target.id === "*"
        ? "every scenario"
        : `scenarios ${code(target.id)}`;
    case "slack":
      return "Slack's channels";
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
    case "canary":
    case "slack":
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
  // Messages queued by an older admin may still contain private names.
  const choosing = notice.action === chooseAction;
  const target = choosing ? null : notice.target;
  const on = target === null ? "" : ` (${targetWords(target, facts)})`;
  const line = `${outcomeWords[notice.outcome]}: ${actionText(notice.action)}${on}, by ${escape(notice.operatorEmail)}`;
  const reason =
    choosing || notice.reason === null || notice.reason.trim() === ""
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
            target === null ? [] : targetDetails(target, facts),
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
    `${signInWords[notice.outcome]}${notice.way === "passkey" ? " with a passkey" : ""}: ${escape(notice.email)}`,
    operatorDetails(
      notice,
      notice.operatorId === null ? [] : [`account ${code(notice.operatorId)}`],
      notice.at,
      facts,
      "Their sign-ins in the control plane",
    ),
  );

/** A count as a person reads it: `1,204`. */
const grouped = new Intl.NumberFormat("en-US");
export const number = (value: number): string => grouped.format(value);

/** `1 sign-up`, `3 sign-ups`, with the count grouped. */
const counted = (n: number, unit: string, units = `${unit}s`): string =>
  `${number(n)} ${n === 1 ? unit : units}`;

/**
 * A share as a percentage, `2.4%`, as the control plane writes one: never
 * rounded up to 100, so a failure always shows.
 */
export const percent = (part: number, whole: number): string => {
  if (whole === 0) return "0%";
  if (part === whole) return "100%";
  return `${Math.min(99.9, (part / whole) * 100).toFixed(1)}%`;
};

/**
 * A size in bytes, in the largest unit of 1000 that fits, as the control
 * plane writes one: `8.4 GB`.
 */
export const storage = (value: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"] as const;
  let scaled = value;
  let unit = 0;
  while (scaled >= 1000 && unit < units.length - 1) {
    scaled /= 1000;
    unit += 1;
  }
  const shown =
    unit === 0 || scaled >= 100 || Number.isInteger(Number(scaled.toFixed(1)))
      ? String(Math.round(scaled))
      : scaled.toFixed(1);
  return `${shown} ${units[unit]}`;
};

/**
 * How a count moved against the one before it, in words, as the control
 * plane's Overview says it: `+8.1% on the day before`, `none the day
 * before`, never a percentage of nothing.
 */
export const comparedWith = (figure: Figure, before: string): string => {
  if (figure.now === figure.before) {
    return figure.now === 0 ? `none ${before} either` : `the same as ${before}`;
  }
  if (figure.before === 0) {
    return `none ${before}`;
  }
  const delta = ((figure.now - figure.before) / figure.before) * 100;
  return `${delta >= 0 ? "+" : "-"}${Math.abs(delta).toFixed(1)}% on ${before}`;
};

/** How long from one moment to another, in the largest whole unit: `40 minutes`. */
export const between = (from: DateTime.Utc, to: DateTime.Utc): string => {
  const minutes = Math.max(
    0,
    Math.floor(
      (DateTime.toEpochMillis(to) - DateTime.toEpochMillis(from)) / 60_000,
    ),
  );
  if (minutes < 1) return "under a minute";
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  return hours < 1
    ? count(minutes, "minute")
    : days < 2
      ? count(hours, "hour")
      : count(days, "day");
};

/** The text of a reason someone else wrote, cut short and escaped. */
const cut = (text: string, length: number): string => {
  const trimmed = text.trim().replaceAll(/\s+/g, " ");
  return escape(
    trimmed.length > length
      ? `${trimmed.slice(0, length - 1).trimEnd()}…`
      : trimmed,
  );
};

/** A workspace a finding names: its name, or what the ledger knows it by. */
const workspaceWords = (found: {
  readonly workspaceId: string | null;
  readonly workspaceName: string | null;
}): string =>
  found.workspaceName !== null
    ? escape(found.workspaceName)
    : found.workspaceId === null
      ? "the environments with no workspace"
      : `workspace ${code(found.workspaceId)}`;

const workspaceDetail = (workspaceId: string | null): ReadonlyArray<string> =>
  workspaceId === null ? [] : [`workspace ${code(workspaceId)}`];

/** "the hour to 2026-12-01 10:00 UTC". */
const hourTo = (until: DateTime.Utc): string => `the hour to ${when(until)}`;

/**
 * When the canary last checked what it sent, as a clause. Not when it last
 * sent: it sends only when someone runs it, so that says nothing of
 * whether it is running.
 */
const canaryQuiet = (found: CanaryDown, at: DateTime.Utc): string =>
  found.lastCheckedAt === null
    ? "it has never checked what it sent"
    : `it last checked what it sent ${between(found.lastCheckedAt, at)} ago`;

/** How a canary that could not be read failed, in a few words. */
export const canaryStateWords: Record<CanaryDown["state"], string> = {
  silent: "may have stopped",
  unreachable: "cannot be reached",
  refused: "refuses this deployment's token",
  unreadable: "answers in a way this deployment cannot read",
  unsupported: "is older than this deployment",
};

/** What a finding says: its first line, more lines, and the details. */
interface Said {
  readonly line: string;
  readonly more: ReadonlyArray<string>;
  readonly details: ReadonlyArray<string>;
}

/** The longest reason a dead letter is quoted with. */
export const letterReasonLength = 200;

const foundWords = (found: Found, at: DateTime.Utc, facts: Facts): Said => {
  switch (found._tag) {
    case "SignUpBurst":
      return {
        line: `Sign-up burst: ${counted(found.count, "sign-up")} from ${escape(found.domain)} in ${hourTo(found.until)}`,
        more: [],
        details: [`from ${when(found.from)}`],
      };
    case "VolumeSpike": {
      const against =
        found.previousRequests === 0
          ? "up from none the hour before"
          : `${(found.requests / found.previousRequests).toFixed(1)}× the hour before (${number(found.previousRequests)})`;
      return {
        line: `Volume spike: ${workspaceWords(found)} received ${counted(found.requests, "webhook")} in ${hourTo(found.until)}, ${against}`,
        more: [],
        details: workspaceDetail(found.workspaceId),
      };
    }
    case "FailureSpike":
      return {
        line: `Failing deliveries in ${workspaceWords(found)}: ${number(found.failedAttempts)} of ${counted(found.attempts, "attempt")} failed (${percent(found.failedAttempts, found.attempts)}) in ${hourTo(found.until)}`,
        more: [],
        details: workspaceDetail(found.workspaceId),
      };
    case "StorageNearLimit": {
      const which = found.local
        ? "a member's local environment"
        : found.name === null
          ? `environment ${code(found.environmentId)}`
          : escape(found.name);
      const where =
        found.workspaceName === null && found.workspaceId === null
          ? ""
          : ` in ${workspaceWords(found)}`;
      return {
        line: `Storage near the limit: ${which}${where} holds ${storage(found.bytes)}, ${percent(found.bytes, found.limitBytes)} of the ${storage(found.limitBytes)} an environment may hold`,
        more: [],
        details: [
          `environment ${code(found.environmentId)}`,
          ...(found.slug === null ? [] : [`slug ${code(found.slug)}`]),
          ...workspaceDetail(found.workspaceId),
          `size read ${when(found.readAt)}`,
        ],
      };
    }
    case "ReportsNotRecorded":
      return {
        line: `Usage reports not recorded: ${found.more ? "at least " : ""}${number(found.count)} in ${hourTo(found.until)}, from ${counted(found.environments, "environment")}`,
        more: [
          found.reasons
            .map(
              (each) =>
                `• ${cut(each.reason, letterReasonLength)}: ${number(each.count)}`,
            )
            .join("\n"),
        ],
        details: [
          "the ledger, and the control plane's usage, fall behind until they are; the environments send them again",
        ],
      };
    case "OperatorActionStuck":
      return {
        line: `Operator action left unfinished: ${actionText(found.action)}, by ${escape(found.operatorEmail)}, began ${when(found.startedAt)} and the Log still says it started; whether it took effect is not known`,
        more: [],
        details: [
          `log entry ${code(found.entryId)}`,
          ...(facts.logUrl === undefined
            ? []
            : [link(facts.logUrl, "Their actions in the control plane")]),
        ],
      };
    case "OperatorListUnreadable":
      return {
        line: "The operators' list cannot be read: nobody can use the control plane until it can",
        more: [],
        details: [
          "it is the DURABLEHOOKS_OPERATORS secret, in the account's Secrets Store",
        ],
      };
    case "CanaryDown":
      return found.state === "silent"
        ? {
            line: `The canary may have stopped: ${canaryQuiet(found, at)}`,
            more: [],
            details: [
              "until it checks again, it says nothing about the service",
            ],
          }
        : {
            line: `The canary ${canaryStateWords[found.state]}`,
            more:
              found.message === null ? [] : [cut(found.message, reasonLength)],
            details: [
              "until it can be read, it says nothing about the service",
            ],
          };
  }
};

const finding = (notice: Finding, facts: Facts): SlackMessage => {
  const said = foundWords(notice.found, notice.at, facts);
  const still =
    notice.since === null ? [] : [`still so, first said ${when(notice.since)}`];
  return new SlackMessage({
    text: said.line,
    blocks: [
      new Section({ text: said.line }),
      ...said.more
        .filter((text) => text !== "")
        .map((text) => new Section({ text })),
      new Context({
        elements: [
          [...still, ...said.details, `checked ${when(notice.at)}`].join(" · "),
        ],
      }),
    ],
  });
};

/** What is over, when a check's state clears. */
export const recoveredWords: Record<Check, string> = {
  operators: "The operators' list can be read again",
  canary: "The canary is reporting again",
  "sign-up-burst": "Over: the sign-up burst",
  "volume-spike": "Over: the volume spike",
  "failure-spike": "Over: the failing deliveries",
  storage: "Over: the storage near the limit",
  "reports-not-recorded": "Over: the usage reports not recorded",
  "stuck-action": "Over: the operator action left unfinished",
};

const recovered = (notice: Recovered): SlackMessage =>
  message(
    `${recoveredWords[notice.check]} (it was first said ${between(notice.since, notice.at)} before)`,
    [`first said ${when(notice.since)}`, `checked ${when(notice.at)}`],
  );

/** Whether nothing at all happened in a digest's day. */
export const noActivity = (digest: Digest): boolean =>
  [
    digest.signUps,
    digest.workspacesCreated,
    digest.activeWorkspaces,
    digest.requests,
    digest.delivered,
    digest.failed,
    digest.attempts,
  ].every((figure) => figure.now === 0);

/** The day before, as each figure is compared with it. */
const dayBefore = "the day before";

/** A line of the digest: what, how many, and against the day before. */
const figureLine = (label: string, figure: Figure): string =>
  `• ${label}: ${number(figure.now)} (${comparedWith(figure, dayBefore)})`;

/** The share of settled deliveries that failed, or nothing when none settled. */
const failedShare = (digest: Digest): string => {
  const settled = digest.delivered.now + digest.failed.now;
  return settled === 0
    ? ""
    : `, ${percent(digest.failed.now, settled)} of those settled failed`;
};

const digest = (notice: Digest): SlackMessage => {
  const day = `the 24 hours to ${when(notice.until)}`;
  const inAll = `In all: ${counted(notice.people, "person", "people")}, ${counted(notice.workspaces, "workspace")}, ${counted(notice.environments, "environment")}`;
  const details = [
    inAll,
    "usage from the ledger, a few minutes behind the environments",
  ];
  if (noActivity(notice)) {
    const line = `Daily digest: no activity in ${day}`;
    return message(line, details);
  }
  // The message's text, which a screen reader reads in place of the
  // blocks, and the notification shows: the headline and the key figures.
  const line = `Daily digest for ${day}: ${counted(notice.signUps.now, "sign-up")}, ${counted(notice.workspacesCreated.now, "new workspace")}, ${counted(notice.requests.now, "webhook")} received; ${number(notice.delivered.now)} delivered, ${number(notice.failed.now)} failed`;
  const figures = [
    figureLine("Sign-ups", notice.signUps),
    figureLine("New workspaces", notice.workspacesCreated),
    figureLine("Active workspaces", notice.activeWorkspaces),
    figureLine("Webhooks received", notice.requests),
    `${figureLine("Delivered", notice.delivered)}`,
    `${figureLine("Failed", notice.failed)}${failedShare(notice)}`,
    figureLine("Attempts", notice.attempts),
  ].join("\n");
  const busiest =
    notice.busiest.length === 0
      ? []
      : [
          new Section({
            text: [
              "*Busiest workspaces*",
              ...notice.busiest.map(
                (each, index) =>
                  `${index + 1}. ${workspaceWords({ workspaceId: each.workspaceId, workspaceName: each.name })}: ${counted(each.requests, "webhook")}`,
              ),
            ].join("\n"),
          }),
        ];
  return new SlackMessage({
    text: line,
    blocks: [
      new Section({ text: `*Daily digest* for ${day}` }),
      new Section({ text: figures }),
      ...busiest,
      new Context({ elements: [details.join(" · ")] }),
    ],
  });
};

/** An error's message, or its place when it has none, set as code. */
const errorWhat = (group: ErrorGroup): string => {
  const { message, where } = group.sample;
  const quoted = (text: string) => code(text.replaceAll("`", "'"));
  return message !== null
    ? ` ${quoted(message)}`
    : where !== null
      ? ` on ${quoted(where)}`
      : "";
};

/** One error, on a line of a list: `api: HTTP 503 `...`, 3 times`. */
const errorLine = (group: ErrorGroup): string =>
  `• ${escape(group.sample.worker)}: ${escape(group.sample.kind)}${errorWhat(group)}, ${counted(group.count, "time")}`;

/** The Workers some errors were in, each once, in the order given. */
const workersOf = (groups: ReadonlyArray<ErrorGroup>): string =>
  [...new Set(groups.map((group) => group.sample.worker))]
    .map(escape)
    .join(", ");

/** `and 4 more`, as a list ends when it was cut short. */
const moreLine = (more: number): ReadonlyArray<string> =>
  more === 0 ? [] : [`…and ${counted(more, "more", "more")}`];

/** How many errors a message's text names in brief; its list has the rest. */
const inBrief = 3;

/**
 * The errors in a few words each, for a message's `text`, which a screen
 * reader reads in place of the blocks: each one's Worker, kind and
 * message (or where, without one) and how often, `api HTTP 503 `a store
 * was unavailable` (40 times); and 9 more`, so two of one kind in one
 * Worker are told apart.
 */
const errorsInBrief = (
  groups: ReadonlyArray<ErrorGroup>,
  more: number,
): string => {
  const named = groups
    .slice(0, inBrief)
    .map(
      (group) =>
        `${escape(group.sample.worker)} ${escape(group.sample.kind)}${errorWhat(group)} (${counted(group.count, "time")})`,
    );
  const rest = groups.length - named.length + more;
  return `${named.join("; ")}${rest === 0 ? "" : `; and ${counted(rest, "more", "more")}`}`;
};

/**
 * A list of errors, as a message lists them, under `line`. Its `text` is
 * `text`: the line, and what a screen reader needs of the list.
 */
const errorList = (
  line: string,
  text: string,
  groups: ReadonlyArray<ErrorGroup>,
  more: number,
  details: ReadonlyArray<string>,
): SlackMessage =>
  new SlackMessage({
    text,
    blocks: [
      new Section({ text: line }),
      new Section({
        text: [...groups.map(errorLine), ...moreLine(more)].join("\n"),
      }),
      new Context({ elements: [details.join(" · ")] }),
    ],
  });

const newErrors = (notice: NewErrors): SlackMessage => {
  const [only] = notice.groups;
  if (only !== undefined && notice.groups.length === 1 && notice.more === 0) {
    const { sample } = only;
    const line = `New error in ${escape(sample.worker)}: ${escape(sample.kind)}${errorWhat(only)} (${counted(only.count, "time")})`;
    return message(line, [
      ...(sample.where === null || sample.message === null
        ? []
        : [`on ${code(sample.where)}`]),
      `signature ${code(only.signature)}`,
      "said again in the hourly roll-up while it keeps happening",
      when(notice.at),
    ]);
  }
  const all = notice.groups.length + notice.more;
  const line = `${counted(all, "new error")} at once, in ${workersOf(notice.groups)}; the most frequent:`;
  return errorList(
    line,
    `${line} ${errorsInBrief(notice.groups, notice.more)}`,
    notice.groups,
    notice.more,
    [
      "each is said again in the hourly roll-up while it keeps happening",
      when(notice.at),
    ],
  );
};

/** How many errors the roll-up's first line names; the list has the rest. */
export const rolledUpInLine = 3;

const errorsRolledUp = (notice: ErrorsRolledUp): SlackMessage => {
  const [only] = notice.groups;
  if (
    notice.thread !== undefined &&
    only !== undefined &&
    notice.groups.length === 1 &&
    notice.more === 0
  ) {
    // A reply under the error's own first message, which says what it is.
    return message(
      `Still happening: ${counted(only.count, "more time")} in the last hour`,
      [
        "counted since it was last said",
        "if it stops for six hours it is forgotten, and is new the next time",
        when(notice.at),
      ],
    );
  }
  const named = notice.groups
    .slice(0, rolledUpInLine)
    .map(
      (group) =>
        `${escape(group.sample.worker)} ${escape(group.sample.kind)}${errorWhat(group)} ${counted(group.count, "time")}`,
    );
  const rest = notice.groups.length - named.length + notice.more;
  const line = `Still happening in the last hour: ${named.join("; ")}${rest === 0 ? "" : `; and ${counted(rest, "more", "more")}`}`;
  // The line names the busiest already, each with its message.
  return errorList(line, line, notice.groups, notice.more, [
    "counted since each was last said",
    "one that stops for six hours is forgotten, and is new the next time",
    when(notice.at),
  ]);
};

const errorsSeen = (notice: ErrorsSeen): SlackMessage => {
  const line = `Errors seen in ${workersOf(notice.groups)}`;
  return errorList(
    line,
    `${line}: ${errorsInBrief(notice.groups, 0)}`,
    notice.groups,
    0,
    [when(notice.at)],
  );
};

/** How a deploy ended, as its line opens. */
export const deployWords: Record<DeployOutcome, string> = {
  succeeded: "deployed",
  failed: "failed to deploy",
  skipped: "was not deployed: an earlier step failed or the run was cancelled",
};

/** What a failed deploy's hint says. */
const cloudflareRefused =
  "Cloudflare refused part of it: CI's token may lack a permission the stack now needs. Add it in bootstrap/src/CiDeployToken.ts and run the bootstrap (CONTRIBUTING.md).";

/** A deploy's commit and who pushed it, as its line ends. */
const deployCommit = (notice: DeployStarted | DeployEnded): string =>
  `${code(notice.commit)} ${escape(notice.subject)}, pushed by ${escape(notice.actor)}`;

const deployStarted = (notice: DeployStarted): SlackMessage =>
  message(`Deploying ${escape(notice.stage)}: ${deployCommit(notice)}`, [
    link(notice.runUrl, "The run"),
    when(notice.at),
  ]);

/** Keep only the original run link and time when the audience changed. */
export const deployTrackingEnded = (start: SlackMessage): SlackMessage => {
  const text = "Tracking ended in this channel. See the run for the result.";
  return new SlackMessage({
    text,
    blocks: [
      new Section({ text }),
      ...start.blocks.filter((block) => block._tag === "Context"),
    ],
  });
};

const deployEnded = (notice: DeployEnded): SlackMessage => {
  const line = `${escape(notice.stage)} ${deployWords[notice.outcome]}: ${deployCommit(notice)}`;
  const hint =
    notice.hint === "cloudflare-refused"
      ? [new Section({ text: cloudflareRefused })]
      : [];
  return new SlackMessage({
    text: line,
    blocks: [
      new Section({ text: line }),
      ...hint,
      new Context({
        elements: [
          [link(notice.runUrl, "The run"), when(notice.at)].join(" · "),
        ],
      }),
    ],
  });
};

/** What a deploy's end adds to its first message. */
export const deployNotes: Record<DeployOutcome, string> = {
  succeeded: "Deployed",
  failed: "Failed to deploy",
  skipped: "Not deployed",
};

/**
 * The line a notice adds to the first message of the thread it replies
 * in (`Threading.ts`), or null when it adds none: a person's thread lists
 * the workspaces they made and how far each got, and a finding's says
 * when it was over. Short, since the reply under it says the rest.
 */
export const noteOf = (notice: Notice, facts: Facts): string | null => {
  switch (notice._tag) {
    case "WorkspaceCreated":
      return `Made workspace ${escape(notice.name)}`;
    case "FirstRequest":
      return `First webhook into ${environmentWords(notice.environmentId, facts.environment)}`;
    case "FirstDelivery":
      return `First delivery from ${environmentWords(notice.environmentId, facts.environment)}`;
    case "MachineLinked":
      return `First machine linked to ${environmentWords(notice.environmentId, facts.environment)}`;
    case "Recovered":
      return `Over at ${when(notice.at)}, after ${between(notice.since, notice.at)}`;
    case "DeployEnded":
      return `${deployNotes[notice.outcome]} at ${when(notice.at)}`;
    case "SignedUp":
    case "OperatorActed":
    case "OperatorSignedIn":
    case "Finding":
    case "Digest":
    case "ErrorsSeen":
    case "NewErrors":
    case "ErrorsRolledUp":
    case "DeployStarted":
      return null;
  }
};

/** How many notes a thread's first message shows; earlier ones are counted. */
export const notesShown = 5;

/**
 * A thread's first message as it was posted, with the notes its replies
 * added, each a quiet line of its own under it: the last `notesShown`,
 * after a line counting any before them. Its `text` stays as it was: an
 * edit notifies nobody, and the notification already went.
 */
export const withNotes = (
  first: SlackMessage,
  notes: ReadonlyArray<string>,
): SlackMessage => {
  if (notes.length === 0) {
    return first;
  }
  const shown = notes.slice(-notesShown);
  const earlier = notes.length - shown.length;
  const lines = [
    ...(earlier === 0 ? [] : [`${counted(earlier, "earlier note")}…`]),
    ...shown,
  ];
  return new SlackMessage({
    text: first.text,
    blocks: [
      ...first.blocks,
      ...lines.map((line) => new Context({ elements: [line] })),
    ],
  });
};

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
    case "Finding":
      return finding(notice, facts);
    case "Recovered":
      return recovered(notice);
    case "Digest":
      return digest(notice);
    case "ErrorsSeen":
      return errorsSeen(notice);
    case "NewErrors":
      return newErrors(notice);
    case "ErrorsRolledUp":
      return errorsRolledUp(notice);
    case "DeployStarted":
      return deployStarted(notice);
    case "DeployEnded":
      return deployEnded(notice);
  }
};
