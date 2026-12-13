/**
 * What a Durablehooks config file is written with.
 *
 * A config states an environment's routing: where webhooks are sent on to
 * (`destinations`), which source goes where (`connections`), and how a
 * source's webhooks are verified (`sources`). A source needs no
 * declaration: it is the first segment of the path a sender posts to, so
 * webhooks posted to `/in/<environment>/stripe` are the source `stripe`.
 * It is under `sources` only to say how it is verified.
 *
 * **Example** (`durablehooks.config.ts`)
 *
 * ```ts
 * import { defineConfig } from "durablehooks/config"
 *
 * export default defineConfig({
 *   sources: {
 *     stripe: { verify: "stripe" },
 *   },
 *   destinations: {
 *     app: { url: "http://localhost:3000/webhooks/stripe", via: "listen" },
 *     audit: { url: "https://audit.example.com/in", timeoutSeconds: 10 },
 *   },
 *   connections: [
 *     { source: "stripe", destination: "app" },
 *     { source: "stripe", destination: "audit" },
 *   ],
 * })
 * ```
 *
 * `dh apply` reads the file, checks it, and makes it the environment's
 * routing. Here `audit` is sent to from Cloudflare, and `app` by the machine
 * running `dh listen`, on that machine, and a webhook from `stripe` is
 * delivered only if it carries Stripe's signature, made with the secret
 * `dh secrets set stripe` was given.
 *
 * What `verify` may say is the registry's (`Presets.Verify`), so every
 * preset's name is offered as it is typed, and a new preset needs no
 * change here.
 */
import type * as Presets from "@durablehooks/signatures/domain/Presets";

/**
 * How a source's webhooks are verified: one of
 *
 * - a preset's name, such as `"stripe"`, `"github"`, `"shopify"`,
 *   `"standard-webhooks"`, `"svix"` or `"gitlab"`;
 * - a preset, with how it is run: `{ as: "stripe", mode: "report" }`, or
 *   `toleranceSeconds` for one that signs a timestamp;
 * - a pattern written out, for a sender no preset names:
 *   `{ as: "hmac", algorithm, encoding, signature, signed, ... }`,
 *   `{ as: "token", header }` or `{ as: "basic" }`.
 *
 * `mode` is `"enforce"` when absent: a webhook that fails is stored, given
 * no delivery, and its sender answered 401. `"report"` records the verdict
 * and delivers it anyway, to turn verification on for a live source
 * without holding anything back.
 */
export type VerifyConfig = (typeof Presets.Verify)["Encoded"];

export interface SourceConfig {
  /**
   * How its webhooks are verified, with the secret set by
   * `dh secrets set <source>`: never in this file. Absent: not verified.
   */
  readonly verify?: VerifyConfig;
}

export interface DestinationConfig {
  /** Subscribe recipient.endpoint to these exact event types. */
  readonly events?: readonly [string, ...string[]];
  /**
   * The http or https URL webhooks are sent to. A delivery that fails is
   * retried for about a day (see `retries`), and each attempt goes to the
   * URL this says
   * when it is sent: correct it and apply, and the deliveries still
   * waiting follow.
   */
  readonly url: string;
  /**
   * How long the destination has to answer a delivery, in whole seconds,
   * from 1 to 30. 30 when absent. An attempt that takes longer is given up
   * and recorded as timed out.
   */
  readonly timeoutSeconds?: number;
  /**
   * How many times a failed delivery is tried again, from 0 to 20. Absent:
   * 9, about a day. Fewer cuts the schedule short; more adds a retry 8
   * hours after the last; 0 never retries. A retry waits longer when the
   * destination's answer asks with `Retry-After`, up to 24 hours. Applied
   * to deliveries still being retried, from their next failed attempt.
   */
  readonly retries?: number;
  /**
   * `"listen"`: whichever machine is running `dh listen` for the
   * environment sends to `url` from where it is, so `url` may be an address
   * on that machine, such as `http://localhost:3000/webhooks`. A webhook
   * that arrives while no machine is listening waits for one, for up to an
   * hour. Such a delivery is attempted once and not retried; `dh
   * deliveries replay` sends it again.
   *
   * Absent: Durablehooks sends to `url` from Cloudflare, so it must be
   * reachable from the internet.
   */
  readonly via?: "listen";
}

export interface ConnectionConfig<Destination extends string> {
  /**
   * Where the webhooks come from: the first segment of the ingest path.
   * Lower-case letters, digits, `-` or `_`.
   */
  readonly source: string;
  /** One of the names under `destinations`. */
  readonly destination: Destination;
}

export interface Config<Destination extends string = string> {
  /**
   * Sources by name, the first segment of the ingest path: lower-case
   * letters, digits, `-` or `_`. Only to say how one is verified: a source
   * needs no entry to be connected, and an entry needs no connection.
   */
  readonly sources?: Readonly<Record<string, SourceConfig>>;
  /** Destinations by name. Lower-case letters, digits, `-` or `_`. */
  readonly destinations: Readonly<Record<Destination, DestinationConfig>>;
  readonly connections: ReadonlyArray<ConnectionConfig<NoInfer<Destination>>>;
}

/**
 * Types a config, so that a connection to a destination that is not defined
 * is an error in the editor, before the file is ever applied.
 */
export const defineConfig = <const Destination extends string>(
  config: Config<Destination>,
): Config<Destination> => config;
