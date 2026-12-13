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
  guides: Schema.String,
  compare: Schema.String,
  blog: Schema.String,
  tools: Schema.String,
  tester: Schema.String,
  generator: Schema.String,
  verifier: Schema.String,
  home: Schema.String,
  product: Schema.String,
  start: Schema.String,
  inbox: Schema.String,
  localHandler: Schema.String,
  sendAgent: Schema.String,
  publishCli: Schema.String,
  publishApi: Schema.String,
  subscriber: Schema.String,
  quickstart: Schema.String,
  inspect: Schema.String,
  localDocs: Schema.String,
  agent: Schema.String,
  verification: Schema.String,
  retries: Schema.String,
  replay: Schema.String,
  receiving: Schema.String,
  sending: Schema.String,
  status: Schema.String,
  security: Schema.String,
  reliability: Schema.String,
  support: Schema.String,
  changelog: Schema.String,
  privacy: Schema.String,
  terms: Schema.String,
  pricing: Schema.String,
  plansAndUsage: Schema.String,
  dashboard: Schema.String,
  signIn: Schema.String,
  signUp: Schema.String,
  docs: Schema.String,
  github: Schema.String,
  licence: Schema.String,
  cli: Schema.String,
  /** The config file this repository develops against. */
  config: Schema.String,
  apiKeys: Schema.String,
});

export type Links = typeof Links.Type;

export type LinkName = keyof Links;

/** The links for a repository at `repo`, with every other default. */
export const make = (
  repo: string = repository,
  overrides: Partial<Links> = {},
): Links => ({
  guides: "/docs/guides",
  compare: "/compare",
  blog: "/blog",
  tools: "/tools",
  tester: "/tools/webhook-tester",
  generator: "/tools/webhook-payload-generator",
  verifier: "/tools/webhook-signature-verifier",
  home: "/",
  product: "/#product",
  start: "/start",
  inbox: "/inbox",
  localHandler: "/docs/local-development#test-a-handler-without-an-account",
  sendAgent: "/docs/sending#with-a-coding-agent",
  publishCli: "/docs/cli#publish-a-customer-event",
  publishApi: "/docs/sending#publish",
  subscriber: "/docs/sending#add-a-subscriber",
  quickstart: "/docs/quickstart",
  inspect: "/docs/inspecting",
  localDocs: "/docs/local-development",
  agent: "/docs/local-development#with-a-coding-agent",
  verification: "/docs/verifying-signatures",
  retries: "/docs/deliveries#retries",
  replay: "/docs/deliveries#replay",
  receiving: "/docs/receiving",
  sending: "/docs/sending",
  status: "/status",
  security: "/security",
  reliability: "/reliability",
  support: "/support",
  changelog: "/changelog",
  privacy: "/privacy",
  terms: "/terms",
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
