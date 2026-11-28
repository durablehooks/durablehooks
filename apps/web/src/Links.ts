/**
 * Every address the site links to, in one place. The pages name a link by
 * its key (`"signUp"`), never by its address, so moving the docs or the
 * sign-up page is a change here alone.
 *
 * Sign-in and sign-up are this origin's own `/sign-in` and `/sign-up`,
 * which the dashboard will serve. Until there is a docs site, the docs are
 * the repository's README.
 */

/** The public repository, as its git remote names it. */
export const repository = "https://github.com/durablehooks/durablehooks";

export interface Links {
  readonly home: string;
  /** The home page's receiving section. */
  readonly receive: string;
  /** The home page's sending section. */
  readonly send: string;
  readonly pricing: string;
  readonly signIn: string;
  readonly signUp: string;
  readonly docs: string;
  readonly github: string;
  readonly licence: string;
  /** "Install the CLI". */
  readonly cli: string;
  /** "See the config": the config file this repository develops against. */
  readonly config: string;
  /** "API reference". */
  readonly apiReference: string;
  /** "Read the deploy guide", for self-hosting. */
  readonly deployGuide: string;
}

export type LinkName = keyof Links;

/** The links for a repository at `repo`, with every other default. */
export const make = (
  repo: string = repository,
  overrides: Partial<Links> = {},
): Links => ({
  home: "/",
  receive: "/#receive",
  send: "/#send",
  pricing: "/pricing",
  signIn: "/sign-in",
  signUp: "/sign-up",
  docs: `${repo}#readme`,
  github: repo,
  licence: `${repo}/blob/main/LICENSE`,
  cli: `${repo}#readme`,
  config: `${repo}/blob/main/durablehooks.config.ts`,
  apiReference: `${repo}#readme`,
  deployGuide: `${repo}#readme`,
  ...overrides,
});

export const defaults: Links = make();
