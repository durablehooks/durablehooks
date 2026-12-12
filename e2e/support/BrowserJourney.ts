/**
 * Register browser journeys with e2e. Each attempt attaches to the outer
 * harness, closing its CLI processes and temporary files before the runner
 * ends the attempt. Let e2e own the browser and its failure trace.
 */
import { test } from "@e2e-dev/web";
import { Console, Effect, type Scope } from "effect";
import { chromium } from "./Chromium.ts";
import { diagnostics } from "./Diagnostics.ts";
import { eventually } from "./Eventually.ts";
import type { WorldServices } from "./Journey.ts";
import * as Mailbox from "./Mailbox.ts";
import { pageFor, type Page } from "./Page.ts";
import * as World from "./World.ts";

export const browserJourney = (
  name: string,
  journey: (
    page: Page,
  ) => Effect.Effect<void, unknown, WorldServices | Scope.Scope>,
  { timeout = 120_000 } = {},
) => {
  test(name, { timeout }, async ({ browser, screen }) => {
    await Effect.runPromise(
      journey(pageFor(chromium, browser, screen)).pipe(
        Effect.scoped,
        Effect.timeout(timeout - 3_000),
        // A failed run's temporary directory is uploaded in CI. Its CLI
        // config and Acme records are only for local troubleshooting.
        Effect.tapCause(() =>
          process.env["CI"]
            ? Effect.void
            : Effect.flatMap(diagnostics, Console.error),
        ),
        Effect.provide(World.World),
      ),
    );
  });
};

/** Fills the fields of a form by their names, and sends it. */
export const submit = (
  page: Page,
  fields: Record<string, string>,
  form = "form",
) =>
  Effect.gen(function* () {
    for (const [name, value] of Object.entries(fields)) {
      yield* page.shows(`${form} input[name=${name}]`);
      yield* page.fill(`${form} input[name=${name}]`, value);
    }
    yield* page.click(`${form} button[type=submit]`);
  });

/** Press a button by its accessible name. */
export const press = (page: Page, words: string) =>
  page.activate("button", words);

/** Opens the account menu at the foot of the dashboard's sidebar, and signs out. */
export const signOut = (page: Page) =>
  Effect.gen(function* () {
    yield* page.shows("[data-menu=account] button");
    if (!(yield* page.visible("[data-menu=account] button")))
      yield* press(page, "Menu");
    yield* page.click("[data-menu=account] button");
    yield* page.shows("[data-menu=account] [role=menuitem]");
    yield* page.click("[data-menu=account] [role=menuitem]");
  });

/**
 * The origins a page of the dashboard may fetch from besides its own: the
 * font its content security policy allows.
 */
export const fontOrigins = [
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
];

/**
 * On "Check your email", after signing up or signing in to an account
 * whose address is not confirmed: reads the code from the newest mail to
 * the address and enters it, as a person does.
 */
export const confirmOnPage = (page: Page, email: string) =>
  Effect.gen(function* () {
    yield* page.says("Check your email");
    yield* page.says(email);
    const code = yield* Mailbox.code(email, "confirm");
    yield* submit(page, { code });
  });

/**
 * Signs in to the dashboard with a password, on its own sign-in page, and
 * waits for the environment the dashboard opens on: its identifier, read
 * from the address.
 */
export const signInToDashboard = (
  page: Page,
  webUrl: string,
  account: { readonly email: string; readonly password: string },
) =>
  Effect.gen(function* () {
    yield* page.navigate(`${webUrl}/app/sign-in`);
    yield* page.says("Sign in to Durablehooks");
    yield* submit(page, account);
    return yield* openedEnvironment(page);
  });

/** The environment the dashboard has opened on, once it has. */
export const openedEnvironment = (page: Page) =>
  eventually(
    Effect.flatMap(page.address, (address) => {
      const environment = /^\/app\/env\/([^/?]+)/.exec(address)?.[1];
      return environment === undefined
        ? Effect.fail(new Error(`the address is ${address}`))
        : Effect.succeed(environment);
    }),
    { what: "the dashboard to open an environment", within: "30 seconds" },
  );

/**
 * Adds a passkey in Settings, by name, as a person does: the page's
 * authenticator makes it (`Page.addAuthenticator`).
 */
export const addPasskey = (
  page: Page,
  webUrl: string,
  environment: string,
  name: string,
) =>
  Effect.gen(function* () {
    yield* page.navigate(
      `${webUrl}/app/env/${environment}/settings?section=passkeys`,
    );
    yield* page.shows("[data-slot=new-passkey-form]");
    yield* submit(page, { name }, "[data-slot=new-passkey-form]");
    yield* page.says(`Passkey "${name}" added`, "30 seconds");
  });
