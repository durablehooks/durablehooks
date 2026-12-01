/**
 * What Acme is told: which service and environment it is a customer of,
 * its credentials, the retry schedule it holds the service to, and how
 * much it sends and spends. The Worker reads them once, where it is built
 * (`AcmeWorker.ts`), and gives them to the use cases as this service.
 */
import { Context, type Redacted } from "effect";

export interface SettingsShape {
  /** The service's API, as an origin: `https://api.example.com`. */
  readonly apiUrl: string;
  /** The environment Acme sends to, by identifier. */
  readonly environmentId: string;
  /** An API key of that environment; none for a local stack with sign-in off. */
  readonly apiKey: Redacted.Redacted<string> | null;
  /** The token the report is read with. */
  readonly reportToken: Redacted.Redacted<string>;
  /** The secret Acme signs its webhooks with, as a provider would. */
  readonly signingSecret: Redacted.Redacted<string>;
  /** The service's retry waits, in seconds. */
  readonly retryWaits: ReadonlyArray<number>;
  /** How many times the scenarios' rates Acme sends. */
  readonly volume: number;
  /** One `steady` event in this many is read back from the API. */
  readonly steadySample: number;
  /** The most fetches to the service one tick makes. */
  readonly fetchBudget: number;
  /** Acme's own origin, where its receivers are. */
  readonly origin: string;
}

export class Settings extends Context.Service<Settings, SettingsShape>()(
  "acme/application/Settings",
) {}

/** Hosts a key may be sent to over plain `http`: a stack on this machine. */
const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Why Acme must not start with this API and key, or `null` if it may. A
 * key goes in every request's `Authorization` header, so it is sent only
 * over `https`, or to a local stack (one with sign-in on is run with a key
 * over `http://localhost`). With no key, any address will do.
 */
export const refusal = (apiUrl: string, hasKey: boolean): string | null => {
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    return `ACME_API_URL is not an address: ${apiUrl}`;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return `ACME_API_URL must be http or https: ${apiUrl}`;
  }
  if (hasKey && url.protocol === "http:" && !loopback.has(url.hostname)) {
    return `ACME_API_URL must be https when ACME_API_KEY is set, or the key would cross the network in the clear (plain http is allowed only to localhost): ${apiUrl}`;
  }
  return null;
};

/** Slack's host for incoming webhooks. */
export const slackHost = "hooks.slack.com";

/**
 * Why Acme must not post to this Slack webhook, or `null` if it may. It
 * must be Slack's own, over `https`, so a mistyped value cannot send what
 * Acme says anywhere else; plain `http` only to this machine, where a test
 * or a local run stands in for Slack. The reason never repeats the
 * address: it is the channel's credential.
 */
export const slackRefusal = (webhook: string): string | null => {
  let url: URL;
  try {
    url = new URL(webhook);
  } catch {
    return `ACME_SLACK_WEBHOOK_URL is not an address. Give the channel's incoming webhook, which starts https://${slackHost}/services/.`;
  }
  if (url.username !== "" || url.password !== "") {
    return "ACME_SLACK_WEBHOOK_URL must not carry a user name or password.";
  }
  if (
    (url.protocol === "http:" || url.protocol === "https:") &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  ) {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== slackHost) {
    return `ACME_SLACK_WEBHOOK_URL must be a Slack incoming webhook, https://${slackHost}/services/... (plain http is allowed only to localhost).`;
  }
  return null;
};
