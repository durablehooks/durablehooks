/**
 * Whether the dashboard sends product analytics and its errors to PostHog,
 * where, and what it leaves out.
 *
 * It is off unless `DURABLEHOOKS_POSTHOG_KEY` names a project. With no key
 * the dashboard's script carries nothing of PostHog, the web Worker passes
 * nothing on, and nothing is sent anywhere: so `bun run dev`, every test
 * and every end-to-end stack, none of which sets it.
 *
 * The key is read in two places, as the devtools' switch is
 * (`DevTools.ts`): `alchemy.run.ts`, which builds the dashboard's script
 * with it written in as a constant, and the web Worker, which passes what
 * the script sends under `path` on to PostHog's ingest host. The browser
 * never talks to PostHog itself: the dashboard's content security policy
 * lets it reach its own origin only, and the Worker strips the session
 * cookie and every other header PostHog has no use for on the way.
 *
 * The key is a project's public token (`phc_...`): it is in every page
 * that sends to the project, and lets nobody read anything. It is still
 * never written in the source.
 *
 * Plain data: the Worker and the stack import this module too, and must
 * not bundle the SDK to read a setting.
 */
import { Config, Option } from "effect";

/**
 * The project's token, or none. Unset and empty are both none: GitHub
 * passes an unset repository variable as empty.
 */
export const key = Config.String("DURABLEHOOKS_POSTHOG_KEY").pipe(
  Config.option,
  Config.map(Option.filter((value) => value.trim() !== "")),
);

/** PostHog's EU ingest host, where the Durablehooks project is. */
export const defaultHost = "https://eu.i.posthog.com";

/**
 * PostHog's ingest host for the project's region: the EU's, where the
 * project the Durablehooks organisation was given is, unless
 * `DURABLEHOOKS_POSTHOG_HOST` names another (`https://us.i.posthog.com`).
 * Empty is unset, as for the key.
 */
export const host = Config.String("DURABLEHOOKS_POSTHOG_HOST").pipe(
  Config.option,
  Config.map((value) =>
    Option.getOrElse(
      Option.filter(value, (each) => each.trim() !== ""),
      () => defaultHost,
    ),
  ),
);

/**
 * Where the dashboard sends on its own origin, and the web Worker passes
 * on. A short word of no meaning, so that a list of trackers to block does
 * not name it, and none of the API's paths (`/v1`, `/api/auth`).
 */
export const path = "/ember";

/**
 * The paths under `path` the SDK sends events to, as PostHog's ingest
 * host names them. Nothing else is passed on: with flags and remote
 * configuration off the SDK asks for nothing else, and the proxy is no
 * way into the rest of PostHog's API.
 */
export const ingestPaths = ["/e/", "/i/v0/e/"];

/**
 * The Commands not recorded as product events. Effect UI's own (the
 * router's) are page views already, and analytics' own (`analytics/`,
 * in `app/App.ts`) are what tells it of them. The environment's `ReadAgain` runs at
 * each change pushed to the page, and the copy button's reset follows
 * every copy: both would be most of what is sent and say nothing of what
 * a person did.
 */
export const ignoredCommands = [
  "environment/ReadAgain",
  "clipboard/WaitBeforeReset",
];

/** Whether a Command's runs are left out (see `ignoredCommands`). */
export const isIgnoredCommand = (name: string): boolean =>
  name.startsWith("@effect/") ||
  name.startsWith("analytics/") ||
  ignoredCommands.includes(name);
