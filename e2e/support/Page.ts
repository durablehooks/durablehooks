/**
 * Effect operations on the runner's browser. Use the live Playwright surface
 * for passive network observation, exact DOM text (the runner normalizes
 * whitespace), and Chromium's virtual authenticator.
 */
import { launch, type Screen } from "@e2e-dev/core";
import { web, type Browser, type WebEngine } from "@e2e-dev/web";
import { Duration, Effect } from "effect";
import { expect } from "e2e";
import { liveSurface, phone } from "./Chromium.ts";

export const pageFor = (
  engine: WebEngine,
  browser: Browser,
  screen: Screen,
) => {
  const live = liveSurface(engine);
  const requests: Array<{ method: string; url: string }> = [];
  live.context().on("request", (request) => {
    requests.push({ method: request.method(), url: request.url() });
  });

  const text = (selector: string) =>
    Effect.promise(
      async () =>
        (await live.page().locator(selector).first().textContent()) ?? "",
    );

  return {
    navigate: (url: string) => Effect.promise(() => browser.goto(url)),
    body: Effect.promise(() => browser.evaluate(() => document.body.innerText)),
    inputValue: (selector: string) =>
      Effect.promise(() => browser.locator(selector).inputValue()),
    evaluate: (expression: string): Effect.Effect<unknown> =>
      Effect.promise(() => browser.evaluate(expression)),
    visible: (selector: string) =>
      Effect.promise(() => browser.locator(selector).isVisible()),
    click: (selector: string) =>
      Effect.promise(() => browser.locator(selector).first().tap()),
    activate: (role: "button" | "tab" | "link" | "option", name: string) =>
      Effect.promise(() => screen.getByRole(role, name).tap()),
    select: (selector: string, value: string) =>
      Effect.promise(() => browser.locator(selector).selectOption({ value })),
    fill: (selector: string, value: string) =>
      Effect.promise(() => browser.locator(selector).fill(value)),
    press: (key: string) => Effect.promise(() => browser.keyboard.press(key)),
    type: (value: string) => Effect.promise(() => browser.keyboard.type(value)),
    resize: (width: number, height: number) =>
      Effect.promise(() => browser.setViewport({ width, height })),
    shows: (selector: string, within: Duration.Input = "15 seconds") =>
      Effect.andThen(
        Effect.promise(() =>
          browser
            .locator(selector)
            .first()
            .waitFor({ state: "attached", timeout: Duration.toMillis(within) }),
        ),
        text(selector),
      ),
    says: (words: string, within: Duration.Input = "15 seconds") =>
      Effect.promise(() =>
        expect(browser.locator("body")).toContainText(words, {
          timeout: Duration.toMillis(within),
        }),
      ),
    text,
    address: Effect.promise(async () => {
      const url = new URL(await browser.url());
      return url.pathname + url.search;
    }),
    requests: Effect.sync(() => requests.slice()),
    addAuthenticator: Effect.promise(async () => {
      const cdp = await live.context().newCDPSession(live.page());
      await cdp.send("WebAuthn.enable");
      const { authenticatorId } = await cdp.send(
        "WebAuthn.addVirtualAuthenticator",
        {
          options: {
            protocol: "ctap2",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        },
      );
      return {
        passkeys: Effect.promise(
          async () =>
            (await cdp.send("WebAuthn.getCredentials", { authenticatorId }))
              .credentials.length,
        ),
      };
    }),
  };
};
export type Page = ReturnType<typeof pageFor>;

/** A second person needs independent cookies even on localhost, where all ports share them. */
export const anotherPage = Effect.fn("Page.anotherPage")(function* (
  url: string,
) {
  const engine = web({ viewport: phone });
  const host = yield* Effect.acquireRelease(
    Effect.promise(() => launch(engine, { app: { url } })),
    (host) => Effect.promise(() => host.close()),
  );
  const session = yield* Effect.promise(() => host.newSession());
  return pageFor(engine, session.browser, session.screen);
});
