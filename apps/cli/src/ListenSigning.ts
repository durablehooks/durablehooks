/**
 * What `dh listen` says of signatures (docs/signatures.md, "Developing
 * against it locally"): once it is listening, for each destination it sends
 * to, the signing secret the app checks ours with, as `stripe listen`
 * prints its own, and what a delivery from each source that verifies
 * carries; and on each delivery's line, whether its webhook was verified.
 *
 * - The secret is hidden unless asked for with `--show-secrets`, so it
 *   is not in output that is shared, recorded or shown on a call, and a
 *   destination's address is printed without its user, password, query or
 *   fragment (`ShownUrl.ts`) even then: the line says the command that
 *   reads the secret, for the same environment and API, as it does when the
 *   reveal was refused or failed. Asked for, it is printed whole,
 *   on stderr, as `stripe listen` prints its own. Never under `--json`,
 *   which prints the outcomes and nothing else of the environment, and
 *   refuses `--show-secrets`. Listening never waits on it. dh 0.0.5 and
 *   earlier printed the secret by default.
 * - A source is described from routing, read with the registry as the
 *   service reads it, so a custom HMAC names its header as a preset does.
 *   Its secret's state, from the sources' overview, adds a warning when it
 *   has none: then every webhook from it fails.
 * - Whether a delivery's webhook was verified is the job's own
 *   `x-durablehooks-verified`, so it costs no call.
 *
 * Pure, so every line is tested without a socket.
 */
import type { SourcesOverview } from "@durablehooks/api/Sources";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import type { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { Scheme } from "@durablehooks/signatures/domain/Scheme";
import { Option, Schema } from "effect";
import { printable } from "./Printable.ts";
import * as ShownUrl from "./ShownUrl.ts";

const decodeVerify = Schema.decodeUnknownOption(Presets.Verify);
const isSourceName = Schema.is(SourceName);
const isDestinationName = Schema.is(DestinationName);

/** The header a delivery says its webhook's verdict in. */
export const verifiedHeader = "x-durablehooks-verified";

/** A job's verdict: verified, failed under `report`, or not checked. */
export type Verified = "verified" | "failed" | "unchecked";

export const verifiedOf = (
  headers: Readonly<Record<string, string>>,
): Verified => {
  const said = headers[verifiedHeader];
  return said === "true"
    ? "verified"
    : said === "false"
      ? "failed"
      : "unchecked";
};

/**
 * What `dh listen` says on stderr when no destination in routing goes
 * `via: "listen"`: nothing will be sent here, and how to change that.
 */
export const noListenedDestination =
  'Warning: no destination has via: "listen"; nothing will be sent here. Add it to one in durablehooks.config.ts, then dh apply';

/** What a delivery's line says of it, or nothing when it was not checked. */
export const verifiedWords = (verified: Verified): string | undefined =>
  verified === "verified"
    ? "verified"
    : verified === "failed"
      ? "failed verification"
      : undefined;

/** How a destination's secret is to be shown. */
export type ShownSecret =
  /** Asked for with `--show-secrets`. */
  | { readonly _tag: "Shown"; readonly secret: string }
  /** Not printed, as by default, and always under `--json`. */
  | { readonly _tag: "Hidden" }
  /** Asked for, but the reveal was refused or failed. */
  | { readonly _tag: "Unread" };

/** A destination this machine sends to, with its secret as it is shown. */
export interface Sent {
  readonly name: DestinationName;
  readonly url: string;
  readonly secret: ShownSecret;
}

/** The destinations routing sends via `dh listen`, by name. */
export const listenedDestinations = (
  definition: RoutingDefinition,
): ReadonlyArray<{ readonly name: DestinationName; readonly url: string }> =>
  Object.entries(definition.destinations)
    .flatMap(([name, destination]) =>
      destination.via === "listen" && isDestinationName(name)
        ? [{ name, url: destination.url }]
        : [],
    )
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

/** `stripe-signature` as a person writes it: `Stripe-Signature`. */
const headerWords = (header: string): string =>
  header
    .split("-")
    .map((part) =>
      part === "" ? part : part[0]?.toUpperCase() + part.slice(1),
    )
    .join("-");

/** The header a scheme signs in, if it has one. */
const signatureHeaderOf = (scheme: Scheme): string | undefined => {
  const settings: unknown = scheme.settings;
  if (
    typeof settings === "object" &&
    settings !== null &&
    "signature" in settings
  ) {
    const signature: unknown = settings.signature;
    if (
      typeof signature === "object" &&
      signature !== null &&
      "header" in signature &&
      typeof signature.header === "string"
    ) {
      return signature.header;
    }
  }
  if (
    typeof settings === "object" &&
    settings !== null &&
    "header" in settings &&
    typeof settings.header === "string"
  ) {
    return settings.header;
  }
  return undefined;
};

/** The scheme routing says a source verifies with, if it says one this build reads. */
const schemeIn = (
  definition: RoutingDefinition,
  source: string,
): Scheme | undefined => {
  const verify = isSourceName(source) ? definition.verifyOf(source) : undefined;
  if (verify === undefined) {
    return undefined;
  }
  return Option.getOrUndefined(
    Option.map(decodeVerify(verify), (decoded) => Presets.resolve(decoded)),
  );
};

/** What a delivery from a source that verifies carries, in one line. */
export const sourceLine = (
  source: string,
  scheme: Scheme,
  hasSecret: boolean | undefined,
): string => {
  const title = Option.match(scheme.preset, {
    onNone: () => "its",
    onSome: (preset) => `your ${preset.title}`,
  });
  const header = signatureHeaderOf(scheme);
  const named = header === undefined ? "signature" : headerWords(header);
  const carries = scheme.goesStale
    ? `a fresh ${named} for ${title} secret`
    : `its ${named} as sent`;
  const name = printable(source);
  const said =
    scheme.mode === "report"
      ? `${name}: verified ones carry ${carries}; failed ones go as sent (report mode)`
      : `${name}: deliveries carry ${carries}`;
  return hasSecret === false
    ? `${said}. No secret, so its webhooks fail: dh secrets set ${name}`
    : said;
};

/**
 * The command that prints a destination's secret, for the environment and
 * API listened to: `target` is `NextCommand`'s, which never carries a
 * credential, and is absent when the API cannot be named safely.
 */
const revealCommand = (destination: DestinationName, target: Target): string =>
  target.flags === undefined
    ? `dh secrets reveal --destination ${destination}, on the same API in environment ${target.environment}`
    : `dh secrets reveal --destination ${destination} ${target.flags}`;

/** Where `dh listen` listens, as a command names it. */
export interface Target {
  readonly environment: string;
  /** `-e <id>` and `--local` or `--api-url`, as `NextCommand.target`. */
  readonly flags: string | undefined;
}

/** The signing secret's line, after the destination's. */
export const secretLine = (sent: Sent, target: Target): string => {
  const about = "(webhook-signature, Standard Webhooks)";
  switch (sent.secret._tag) {
    case "Shown":
      return `Signing secret: ${sent.secret.secret}   ${about}`;
    case "Hidden":
      return `Signing secret: hidden. Reveal: ${revealCommand(sent.name, target)}   ${about}`;
    case "Unread":
      return `Signing secret: unavailable. Try: ${revealCommand(sent.name, target)}   ${about}`;
  }
};

/**
 * Every line `dh listen` prints of its destinations once it is listening:
 * each destination and its URL, its signing secret or how to read it, and
 * a line per source routing connects to it that verifies. `overview` says
 * which of those have a secret, when it could be read.
 */
export const lines = (input: {
  readonly definition: RoutingDefinition;
  readonly sent: ReadonlyArray<Sent>;
  readonly overview: SourcesOverview | undefined;
  readonly target: Target;
}): ReadonlyArray<string> => {
  if (input.sent.length === 0) {
    return [];
  }
  const width = Math.max(
    ...input.sent.map((sent) => printable(sent.name).length),
  );
  const indent = " ".repeat(2 + width + 2);
  const hasSecret = (source: string): boolean | undefined => {
    const found = input.overview?.sources.find((each) => each.name === source);
    return found === undefined ? undefined : found.secret !== null;
  };
  return input.sent.flatMap((sent) => {
    const sources = [
      ...new Set(
        input.definition.connections
          .filter((connection) => connection.destination === sent.name)
          .map((connection) => connection.source),
      ),
    ].sort();
    const verifying = sources.flatMap((source) => {
      const scheme = schemeIn(input.definition, source);
      return scheme === undefined
        ? []
        : [`${indent}${sourceLine(source, scheme, hasSecret(source))}`];
    });
    return [
      `  ${printable(sent.name).padEnd(width)}  ${ShownUrl.shown(sent.url)}`,
      `${indent}${secretLine(sent, input.target)}`,
      ...verifying,
    ];
  });
};
