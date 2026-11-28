/**
 * What a Durablehooks config file is written with.
 *
 * A config states an environment's routing: where webhooks are sent on to
 * (`destinations`) and which source goes where (`connections`). A source
 * needs no declaration: it is the first segment of the path a sender posts
 * to, so webhooks posted to `/in/<environment>/stripe` are the source
 * `stripe`.
 *
 * **Example** (`durablehooks.config.ts`)
 *
 * ```ts
 * import { defineConfig } from "durablehooks/config"
 *
 * export default defineConfig({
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
 * running `dh listen`, on that machine.
 */

export interface DestinationConfig {
  /**
   * The http or https URL webhooks are sent to. A delivery that fails is
   * retried for about a day, and each attempt goes to the URL this says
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
