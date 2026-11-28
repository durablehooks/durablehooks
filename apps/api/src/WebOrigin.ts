/**
 * Where the web Worker is served: the origin people open the dashboard on.
 * The API needs to know it for two things. Sign-in accepts a request only
 * from an origin it trusts, and the dashboard signs people in from that
 * one. And `dh login` sends a person to the API's `/device`, which sends
 * them on to the dashboard's page for approving a code.
 *
 * In order: `DURABLEHOOKS_WEB_URL` when it is set, the stack's own domain
 * when it has one, and otherwise the local web port. A deploy to
 * `workers.dev` addresses has no domain, so it must set
 * `DURABLEHOOKS_WEB_URL` to the web Worker's address, or `dh login` sends
 * people to this machine.
 */
import * as DeviceAuthorization from "@durablehooks/api/DeviceAuthorization";
import { Config, Option } from "effect";

export const webOrigin = Config.all({
  stated: Config.String("DURABLEHOOKS_WEB_URL").pipe(Config.option),
  apex: Config.String("DURABLEHOOKS_DOMAIN").pipe(Config.option),
  devWebPort: Config.Number("DURABLEHOOKS_DEV_WEB_PORT").pipe(
    Config.withDefault(4402),
  ),
}).pipe(
  Config.map(({ stated, apex, devWebPort }) =>
    stated.pipe(
      Option.orElse(() => Option.map(apex, (name) => `https://${name}`)),
      Option.getOrElse(() => `http://localhost:${devWebPort}`),
      // An origin has no path: a trailing slash would make it match nothing.
      (origin) => origin.replace(/\/+$/, ""),
    ),
  ),
);

/**
 * Where a request for the API's `/device` is sent: the dashboard's page for
 * approving a code, with the code the request carried.
 */
export const devicePage = (origin: string, search: string): string =>
  `${origin}${DeviceAuthorization.dashboardPath}${search}`;
