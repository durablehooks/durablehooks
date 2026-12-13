/**
 * A developer opens a new environment and takes it to its first delivered
 * webhook on Get started, without leaving the screen.
 *
 * The documented promises (the docs' quickstart): a new environment opens
 * on **Get started**, each step ticking itself once done. Under **Send a
 * webhook**, **curl** gives a command that posts a small JSON body to the
 * ingest address as the source `hello`, and within a few seconds the step
 * names the webhook. Under **Send it to your app**, a URL and **Connect**
 * connect that source to the app, a destination `app`, and "the webhook
 * you just sent is sent on too, so you do not have to send another". **See
 * it delivered** shows what the app answered, such as `200 OK · 84 ms`,
 * and **Open timeline** opens the webhook's page. Get started stays in the
 * sidebar until a webhook is delivered.
 *
 * The command is run exactly as the page prints it, through a shell.
 */
import { expect } from "e2e";
import { Effect } from "effect";
import { Acme } from "../../support/Acme.ts";
import { type Page } from "../../support/Page.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import { browserJourney, submit } from "../../support/BrowserJourney.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Supervised from "../../support/Supervised.ts";

/** Whether the page has an element matching `selector` now. */
const has = (page: Page, selector: string) =>
  Effect.map(
    page.evaluate(
      `document.querySelector(${JSON.stringify(selector)}) !== null`,
    ),
    (found) => found === true,
  );

/** The sidebar's link to Get started (the Overview's card is in `main`). */
const sidebarLink = "a[data-slot=get-started]";

browserJourney(
  "a developer takes a new environment to its first delivered webhook on Get started",
  (page) =>
    Effect.scoped(
      Effect.gen(function* () {
        const open = yield* OpenStack;
        const acme = yield* Acme;
        const environment = yield* Names.environment;
        const receiver = yield* Names.receiver("get-started");
        // Wide enough for the sidebar to be open beside the screen.
        yield* page.resize(1280, 900);

        // A new environment has received nothing: its Overview says so and
        // leads to Get started, which the sidebar also offers.
        yield* page.navigate(`${open.webUrl}/app/env/${environment}`);
        yield* page.says("No webhooks yet");
        yield* page.shows(sidebarLink);
        yield* page.click("main [data-slot=get-started] a");
        yield* page.says("Connect your first webhook");
        const setup = `/app/env/${environment}/setup`;
        expect((yield* page.address).startsWith(setup)).toBe(true);
        yield* page.says("Live");

        // A provider starts verified setup. curl is an explicit sample.
        yield* page.shows(
          "[data-slot=provider-picker] a[data-provider=stripe]",
        );
        yield* page.click('a[href*="way=curl"]');
        yield* page.says("Waiting for a webhook…");
        // The command it shows, run as shown.
        const command = yield* page.shows(
          "[data-step=send] [data-slot=command] pre",
        );
        expect(
          command.startsWith(
            `curl -X POST '${open.ingestUrl}/in/${environment}/hello'`,
          ),
        ).toBe(true);
        const curl = yield* Supervised.start({
          name: "curl from Get started",
          command: "/bin/sh",
          args: ["-c", command],
          env: Supervised.scrubbedEnvironment({}),
          marker: `${environment}/hello`,
          polite: "SIGTERM",
          grace: "2 seconds",
        });
        expect(yield* curl.finished).toBe(0);

        // The step names it, without a reload.
        yield* page.shows("[data-step=send][data-done=true]", "10 seconds");
        expect(
          yield* page.shows("[data-step=send] [data-slot=newest-request]"),
        ).toContain("hello.sent");

        // Its source connected to one of Acme's receivers.
        expect(
          yield* page.shows("[data-step=connect] [data-slot=connect-source]"),
        ).toBe("hello");
        // The form opens once the sample's own deliveries are read: they
        // decide that connecting sends it on, and a connection made before
        // would leave it waiting (`SetupPage.test.ts` proves each state).
        yield* page.shows(
          "[data-step=connect] [data-slot=connect-guard]:not([disabled])",
        );
        yield* submit(
          page,
          { url: acme.hook(receiver) },
          "[data-step=connect] [data-slot=connect-form]",
        );
        yield* page.shows("[data-step=connect][data-done=true]", "10 seconds");
        expect(
          yield* page.shows("[data-step=connect] [data-slot=connection]"),
        ).toContain(`hello→app${acme.hook(receiver)}`);

        // The webhook sent before connecting is the one delivered: the
        // receiver is sent it once, and the step says what it answered.
        const received = yield* acme.received(receiver, {
          wait: 1,
          timeout: 30_000,
        });
        expect(received.count).toBe(1);
        expect(atob(received.requests[0]?.bodyBase64 ?? "")).toBe(
          '{"type":"hello.sent"}',
        );
        // Completion and the latest row refresh independently. The step
        // can already be done while its row still says Pending.
        const answer = yield* page.shows(
          "[data-step=deliver][data-done=true] [data-slot=latest-delivery]:has([data-tone=success])",
          "20 seconds",
        );
        expect(answer).toMatch(/^200 OK · \d+ ms/);
        expect(answer).toContain("app");

        // All of it on the one screen.
        expect((yield* page.address).startsWith(setup)).toBe(true);

        // Nothing more arrives: it was sent on once.
        expect((yield* acme.received(receiver)).count).toBe(1);

        // Open timeline leads to the request, and set up, the sidebar no
        // longer offers Get started.
        yield* page.click("[data-slot=latest-delivery] a");
        yield* eventually(
          Effect.flatMap(page.address, (address) =>
            holds("the request's page", address, (at) =>
              at.startsWith(`/app/env/${environment}/requests/req_`),
            ),
          ),
          { what: "Open timeline to open the request", within: "5 seconds" },
        );
        yield* page.says("Delivered");
        const directory = `/app/env/${environment}/connections`;
        expect(
          yield* page.shows(`a[href="${directory}?section=sources"]`),
        ).toBe("Sources");
        expect(
          yield* page.shows(`a[href="${directory}?section=destinations"]`),
        ).toBe("Destinations");
        expect(yield* has(page, sidebarLink)).toBe(false);
      }),
    ),
);
