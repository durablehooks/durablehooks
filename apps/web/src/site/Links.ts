/**
 * Every address the site links to, in one place. The pages name a link by
 * its key (`"signUp"`), never by its address, so moving the docs or the
 * sign-up page is a change here alone. They are a Schema because a page
 * takes them as its props.
 *
 * Sign-in and sign-up are the dashboard's, which this origin serves under
 * `/app`. Until there is a docs site, the docs are the repository's README.
 */
import { Schema } from "effect";

/** The public repository, as its git remote names it. */
export const repository = "https://github.com/durablehooks/durablehooks";

export const Links = Schema.Struct({
  home: Schema.String,
  /** The home page's receiving section. */
  receive: Schema.String,
  /** The home page's sending section. */
  send: Schema.String,
  pricing: Schema.String,
  signIn: Schema.String,
  signUp: Schema.String,
  docs: Schema.String,
  github: Schema.String,
  licence: Schema.String,
  /** "Install the CLI". */
  cli: Schema.String,
  /** "See the config": the config file this repository develops against. */
  config: Schema.String,
  /** "API reference". */
  apiReference: Schema.String,
  /** "Read the deploy guide", for self-hosting. */
  deployGuide: Schema.String,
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
  send: "/#send",
  pricing: "/pricing",
  signIn: "/app/sign-in",
  signUp: "/app/sign-up",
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
