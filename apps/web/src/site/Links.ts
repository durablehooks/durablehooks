/**
 * Every address the site links to, in one place. The pages name a link by
 * its key (`"signUp"`), never by its address, so moving the docs or the
 * sign-up page is a change here alone. They are a Schema because a page
 * takes them as its props.
 *
 * Sign-in and sign-up are the dashboard's, which this origin serves under
 * `/app`. The docs are this origin's too, under `/docs` (`Docs.ts`).
 */
import { Schema } from "effect";

/** The public repository, as its git remote names it. */
export const repository = "https://github.com/durablehooks/durablehooks";

export const Links = Schema.Struct({
  home: Schema.String,
  /** The home page's receiving section. */
  receive: Schema.String,
  /** The home page's delivering section. */
  deliver: Schema.String,
  pricing: Schema.String,
  plansAndUsage: Schema.String,
  dashboard: Schema.String,
  signIn: Schema.String,
  signUp: Schema.String,
  docs: Schema.String,
  github: Schema.String,
  licence: Schema.String,
  /** "Install the CLI". */
  cli: Schema.String,
  /** "See the config": the config file this repository develops against. */
  config: Schema.String,
  /** The API card's link: the docs page on API keys, how the API is called. */
  apiKeys: Schema.String,
});

export type Links = typeof Links.Type;

export type LinkName = keyof Links;

/** The links for a repository at `repo`, with every other default. */
export const make = (
  repo: string = repository,
  overrides: Partial<Links> = {},
): Links => ({
  home: "/",
  receive: "/#receive",
  deliver: "/#deliver",
  pricing: "/pricing",
  plansAndUsage: "/docs/plans-and-usage",
  dashboard: "/app",
  signIn: "/app/sign-in",
  signUp: "/app/sign-up",
  docs: "/docs",
  github: repo,
  licence: `${repo}/blob/main/LICENSING.md`,
  cli: "/docs/cli",
  config: `${repo}/blob/main/durablehooks.config.ts`,
  apiKeys: "/docs/api-keys",
  ...overrides,
});

export const defaults: Links = make();
