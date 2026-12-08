/**
 * An alert in words: as a mail to one member (`mail`), and as the JSON a
 * webhook is posted (`webhook`), in the shape a Slack incoming webhook
 * takes (`{ text, blocks }`), which any endpoint can read too.
 *
 * Each is a title (`billing is failing: 503 Service Unavailable`), a line
 * of facts (the environment, since when, deliveries affected, failed
 * attempts) and a link to the issue in the dashboard (`View issue`), with
 * no sentence around them. A kind is said in the dashboard's words
 * ("503 Service Unavailable", "Timed out", "Could not connect":
 * `kindWords`, the same table the dashboard writes a status with). A
 * mail's subject adds the environment to the title. Nothing else: never a
 * webhook's body or headers, a destination's address, or a secret, none
 * of which an alert is given.
 *
 * Names are what people typed (an environment's, a destination's, a
 * workspace's): each is put on one line, escaped in HTML, and escaped as
 * Slack's mrkdwn asks (`&`, `<`, `>`), so a name can neither make a link
 * nor mention anyone. A mail's first line names the address it was sent
 * to, with a space on either side, as every mail of ours does.
 *
 * Times are written in UTC, to the minute: an alert is read by people in
 * any zone, and the dashboard says it in the reader's own.
 */
import { DateTime, Match } from "effect";
import type { Alert, AlertIssue } from "./Alert.ts";

/** What HTTP calls a status, for the statuses a destination answers with. */
const reasons: Readonly<Record<number, string>> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  413: "Content Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

/**
 * A kind in words, as the dashboard says it: the status and HTTP's words
 * for it, `Timed out`, or `Could not connect`. A status HTTP gives no
 * words is its number alone.
 */
export const kindWords = (kind: string): string => {
  if (kind === "timeout") return "Timed out";
  if (kind === "unreachable") return "Could not connect";
  const words = reasons[Number(kind)];
  return words === undefined ? kind : `${kind} ${words}`;
};

/** What an alert is told with, besides the alert. */
export interface Context {
  /** The environment's name, as the directory has it. */
  readonly environment: string;
  /** The workspace's name, or `null` where there are no workspaces. */
  readonly workspace: string | null;
  /** The issue's page in the dashboard, or `null` with no dashboard. */
  readonly issueLink: (issueId: string) => string | null;
  /** The environment's alert settings in the dashboard, or `null`. */
  readonly settingsLink: string | null;
}

/** A name someone typed, on one line and trimmed. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

/** `2 deliveries · 3 failed attempts` */
const counts = (issue: AlertIssue) =>
  `${plural(issue.deliveriesAffected, "delivery", "deliveries")} · ${plural(issue.attemptsFailed, "failed attempt", "failed attempts")}`;

/** `2026-12-01 12:00 UTC` */
export const utc = (time: DateTime.Utc): string =>
  `${DateTime.formatIso(time).slice(0, 16).replace("T", " ")} UTC`;

/** What an alert says, before it is put in either form. */
interface Words {
  /** One line: which destination, and what happened to it. */
  readonly title: string;
  /** A mail's subject: the title, with the environment where it lacks it. */
  readonly subject: string;
  /** Facts, one line each: the environment, since when, how many. */
  readonly facts: ReadonlyArray<string>;
  /** Where to look, if the dashboard has an address. */
  readonly link: { readonly label: string; readonly url: string } | null;
}

const words = (alert: Alert, context: Context): Words => {
  const environment = oneLine(context.environment);
  const link = (issueId: string) => {
    const url = context.issueLink(issueId);
    return url === null ? null : { label: "View issue", url };
  };
  return Match.valueTags(alert, {
    Opened: ({ issues }) => {
      const title = `${oneLine(issues[0].destination)} is failing: ${issues.map((issue) => kindWords(issue.kind)).join(" and ")}`;
      const since = (issue: AlertIssue) =>
        `since ${utc(issue.startedAt)} · ${counts(issue)}`;
      return {
        title,
        subject: `${title} (${environment})`,
        facts:
          issues.length === 1
            ? [`${environment} · ${since(issues[0])}`]
            : [
                environment,
                ...issues.map(
                  (issue) => `${kindWords(issue.kind)} · ${since(issue)}`,
                ),
              ],
        link: link(issues[0].issueId),
      };
    },
    Resolved: ({ issue, resolvedAt, byHand }) => {
      const title = `${oneLine(issue.destination)} is resolved: ${kindWords(issue.kind)}`;
      return {
        title,
        subject: `${title} (${environment})`,
        facts: [
          `${environment} · started ${utc(issue.startedAt)} · resolved ${utc(resolvedAt)} ${byHand ? "by hand" : "by a delivery"} · ${counts(issue)}`,
        ],
        link: link(issue.issueId),
      };
    },
    Test: () => {
      const title = `Test alert for ${environment}`;
      return {
        title,
        subject: title,
        facts: [],
        link:
          context.settingsLink === null
            ? null
            : { label: "Alert settings", url: context.settingsLink },
      };
    },
  });
};

/** Text as HTML shows it, with nothing in it read as markup. */
const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

/** Text as Slack's mrkdwn shows it: only these three are its markup. */
const escapeSlack = (text: string): string =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** An alert as a mail to `to`: its subject, plain text and HTML. */
export const mail = (
  alert: Alert,
  context: Context,
  to: string,
): {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
} => {
  const said = words(alert, context);
  const why =
    context.workspace === null
      ? `Sent to ${to} for ${oneLine(context.environment)}.`
      : `Sent to ${to} as a member of ${oneLine(context.workspace)}.`;
  const settings =
    context.settingsLink === null
      ? "Manage alerts in the environment's Settings."
      : `Manage alerts: ${context.settingsLink}`;
  const text = [
    why,
    "",
    said.title,
    ...said.facts,
    ...(said.link === null ? [] : ["", `${said.link.label}: ${said.link.url}`]),
    "",
    settings,
    "",
  ].join("\n");
  const linked = (label: string, url: string) =>
    `<p>${escapeHtml(label)}: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`;
  const html = [
    "<!doctype html>",
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>',
    escapeHtml(said.subject),
    "</title></head>",
    "<body>",
    `<p>${escapeHtml(why)}</p>`,
    `<p><strong>${escapeHtml(said.title)}</strong></p>`,
    ...said.facts.map((line) => `<p>${escapeHtml(line)}</p>`),
    ...(said.link === null ? [] : [linked(said.link.label, said.link.url)]),
    context.settingsLink === null
      ? `<p>${escapeHtml(settings)}</p>`
      : linked("Manage alerts", context.settingsLink),
    "</body>",
    "</html>",
    "",
  ].join("\n");
  return { subject: said.subject, text, html };
};

/** A Slack block, as much of one as an alert uses. */
export type Block =
  | {
      readonly type: "section";
      readonly text: { readonly type: "mrkdwn"; readonly text: string };
    }
  | {
      readonly type: "context";
      readonly elements: ReadonlyArray<{
        readonly type: "mrkdwn";
        readonly text: string;
      }>;
    };

/** What a webhook is posted: Slack's shape, which any endpoint can read. */
export interface WebhookBody {
  /** The whole alert as plain text: Slack's fallback, and a notification's. */
  readonly text: string;
  readonly blocks: ReadonlyArray<Block>;
}

/** An alert as a webhook's JSON body. */
export const webhook = (alert: Alert, context: Context): WebhookBody => {
  const said = words(alert, context);
  const text = [
    said.title,
    ...said.facts,
    ...(said.link === null ? [] : [`${said.link.label}: ${said.link.url}`]),
  ].join("\n");
  const blocks: Array<Block> = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: [
          `*${escapeSlack(said.title)}*`,
          ...said.facts.map(escapeSlack),
        ].join("\n"),
      },
    },
  ];
  if (said.link !== null) {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `<${escapeSlack(said.link.url)}|${escapeSlack(said.link.label)}>`,
        },
      ],
    });
  }
  return { text, blocks };
};
