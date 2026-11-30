/**
 * What the journeys that open a real browser share: running one only where
 * Chrome is, and the few things a person does on any page of the dashboard.
 *
 * Chrome is found by `support/Chrome.ts`. Without it a journey is skipped,
 * unless `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`, which makes that a failure.
 */
import { test } from "bun:test";
import { Effect, type Scope } from "effect";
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

/** Opens the account menu at the end of the dashboard's top bar, and signs out. */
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
