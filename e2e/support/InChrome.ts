/**
 * What the journeys that open a real browser share: running one only where
 * Chrome is, and the few things a person does on any page of the dashboard.
 *
 * Chrome is found by `support/Chrome.ts`. Without it a journey is skipped,
 * unless `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`, which makes that a failure.
 */
import { test } from "bun:test";
import { Effect, type Scope } from "effect";
import { eventually } from "./Eventually.ts";
import * as Chrome from "./Chrome.ts";
import { journey, type WorldServices } from "./Journey.ts";
import * as Mailbox from "./Mailbox.ts";

const chrome = Chrome.find();

/** A journey in Chrome: skipped without it, failed without it if required. */
export const inChrome = (
  name: string,
  effect: (
    path: string,
  ) => Effect.Effect<void, unknown, WorldServices | Scope.Scope>,
  options: { readonly timeout?: number } = {},
) => {
  if (chrome._tag === "Missing" && Chrome.required()) {
    test(name, () => {
      throw new Error(`DURABLEHOOKS_E2E_REQUIRE_CHROME=1: ${chrome.reason}`);
    });
    return;
  }
  journey(
    name,
    chrome._tag === "Missing"
      ? Effect.die(new Error(chrome.reason))
      : effect(chrome.path),
    {
      skip: chrome._tag === "Missing" ? chrome.reason : undefined,
      ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    },
  );
};

/** Fills the fields of a form by their names, and sends it. */
export const submit = (
  page: Chrome.Page,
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

/** Presses the button with exactly these words on it. */
export const press = (page: Chrome.Page, words: string) =>
  page
    .evaluate(
      `(() => { const b = [...document.querySelectorAll("button")].find((each) => each.textContent.trim() === ${JSON.stringify(words)}); if (!b) throw new Error("no button " + ${JSON.stringify(words)}); b.click(); })()`,
    )
    .pipe(Effect.asVoid);

/** Opens the account menu at the foot of the dashboard's sidebar, and signs out. */
export const signOut = (page: Chrome.Page) =>
  Effect.gen(function* () {
    yield* page.shows("[data-menu=account] button");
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
export const confirmOnPage = (page: Chrome.Page, email: string) =>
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
  page: Chrome.Page,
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
export const openedEnvironment = (page: Chrome.Page) =>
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
 * authenticator makes it (`Chrome.Page.addAuthenticator`).
 */
export const addPasskey = (
  page: Chrome.Page,
  webUrl: string,
  environment: string,
  name: string,
) =>
  Effect.gen(function* () {
    yield* page.navigate(
      `${webUrl}/app/env/${environment}/settings?section=passkeys`,
    );
    yield* page.says("Yours alone, in every workspace you are in.");
    yield* submit(page, { name }, "[data-slot=new-passkey-form]");
    yield* page.says(`"${name}" was added.`, "30 seconds");
  });
