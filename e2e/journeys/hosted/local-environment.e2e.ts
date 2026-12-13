/**
 * A new person connects their own machine to their local environment,
 * reading every command off the dashboard, and sees a webhook delivered
 * through it to an app on `localhost`.
 *
 * The documented promises (docs/definition.md, "Local environment";
 * docs/relay.md, section 1, "Watchers"; the docs' local development page):
 * - The environment menu always offers the person's own local environment,
 *   under "Linked from a machine", before it exists; picking it makes it
 *   and opens it, on Get started, as any new environment.
 * - Under **Send it to your app**, an app's address on the machine
 *   (`localhost`) is connected, sent by the machine (`via: "listen"`), not
 *   from the cloud. **Start listening** then gives the commands, each
 *   written for this environment and this stack: sign `dh` in, point it
 *   at the environment, and `dh listen`.
 * - When `dh listen` connects, the page says the machine is online without
 *   a reload, at once rather than at presence's half-minute read: who is
 *   listening is pushed to the page. **See it delivered** shows what the
 *   app answered.
 * - `dh listen` connects with the session `dh login` stored, and says on
 *   stderr which environment and API it is listening to, and as which
 *   machine; `dh listener --json` shows that machine online, listening as
 *   the person who signed in, and the environment menu names it, online
 *   (docs/relay.md, sections 4 and 5). Once it stops, nobody is
 *   listening, and a webhook sent meanwhile arrives when it starts again
 *   (sections 2, 3).
 *
 * Proven a layer down: `dh listen` with another environment's key refused,
 * never listening (`apps/cli/test/Program.test.ts`, and the relay's
 * refusal in `test/integration/hosted.test.ts`).
 *
 * The commands are run exactly as the page prints them, with one addition:
 * `--no-browser` on `dh login`, since the person's browser here is the
 * journey's own Chrome, sent to the address `dh` prints.
 *
 * A second journey: a developer on Get started of their hosted
 * environment, with a provider chosen, picks **On my machine** before
 * pasting a `localhost` address there. It opens their own local
 * environment on its Get started, with the same way and provider, the
 * first time and every time after, and writes nothing of the hosted one;
 * the environment menu leads back to it. Proven a layer down: the search
 * it keeps, its refusal said, and where it is offered
 * (`apps/web/test/app/SetupTarget.test.ts`).
 */
import { expect } from "e2e";
import { Effect, Schema } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import { type Page } from "../../support/Page.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import {
  confirmOnPage,
  browserJourney,
  press,
  submit,
} from "../../support/BrowserJourney.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";
import * as Supervised from "../../support/Supervised.ts";
import { Accounts } from "../../support/World.ts";

/** `dh listener --json`: who is listening, if anyone. */
const Presence = Schema.Struct({
  listening: Schema.NullOr(
    Schema.Struct({
      machine: Schema.String,
      principal: Schema.Struct({ _tag: Schema.String }),
      online: Schema.Boolean,
    }),
  ),
});

/** `dh deliveries get --json`: only what is looked at. */
const DeliveryDetail = Schema.Struct({
  delivery: Schema.Struct({ status: Schema.String, via: Schema.String }),
  attempts: Schema.Array(Schema.Unknown),
});

/** A command as the page prints it, as the words `dh` is given. */
const argsOf = (command: string): ReadonlyArray<string> => {
  const [program, ...args] = command.trim().split(/\s+/);
  expect(program).toBe("dh");
  return args;
};

/** A command **Start listening** gives to copy, by what it does. */
const commandOf = (page: Page, command: "login" | "use" | "listen") =>
  page.shows(
    `[data-step=listen] [data-command=${command}] [data-slot=command] pre`,
  );

browserJourney(
  "a new person picks their local environment, connects their app on localhost, runs the commands it shows, and sees a webhook delivered through their machine",
  (page) =>
    Effect.scoped(
      Effect.gen(function* () {
        const hosted = yield* HostedStack;
        const acme = yield* Acme;
        const email = yield* (yield* Accounts).next;
        const dh = yield* Dh.make({ local: yield* OpenStack });
        const receiver = yield* Names.receiver("local-app");

        // A new person, in the workspace made for them.
        yield* page.navigate(`${hosted.webUrl}/app/sign-up`);
        yield* page.says("Create your account");
        yield* submit(page, { name: "Ines", email, password: Owner.password });
        yield* confirmOnPage(page, email);
        yield* page.says("Send a webhook to this URL", "30 seconds");
        const production = yield* page.address;
        const trigger = 'button[aria-label^="Environment:"]';

        // The menu offers their local environment before it exists.
        yield* page.click(trigger);
        yield* page.says("Linked from a machine");
        expect(yield* page.shows("[data-slot=new-local]")).toContain(
          "not connected",
        );
        yield* page.click("[data-slot=new-local]");

        // Picking it makes it and opens it, on Webhooks, which leads to
        // Get started.
        const address = yield* eventually(
          Effect.flatMap(page.address, (at) =>
            holds(
              "the new environment's Webhooks",
              at,
              (here) => here !== production && here.endsWith("/requests"),
            ),
          ),
          { what: "the local environment to open", within: "30 seconds" },
        );
        const environment = /^\/app\/env\/(env_[0-9A-Z]{26})\/requests/.exec(
          address,
        )?.[1];
        expect(environment).toBeDefined();
        yield* page.click("[data-slot=connect-provider]");
        yield* page.says("Connect your first webhook", "30 seconds");
        // The live region starts empty. Presence can answer after the
        // setup page is already waiting for a webhook.
        expect(
          yield* page.shows("[data-slot=machine-status]:not(:empty)"),
        ).toBe("not connected");

        // A webhook, sent with the command the page shows, to this
        // environment's own address.
        yield* page.click('a[href*="way=curl"]');
        yield* page.says("Waiting for a webhook…");
        const curl = yield* page.shows(
          "[data-step=send] [data-slot=command] pre",
        );
        expect(curl.startsWith(`curl -X POST '${hosted.ingestUrl}/in/`)).toBe(
          true,
        );
        const sent = yield* Supervised.start({
          name: "curl from Get started",
          command: "/bin/sh",
          args: ["-c", curl],
          env: Supervised.scrubbedEnvironment({}),
          // The address is the environment's own, in the command line.
          marker: /'(\S+)'/.exec(curl)?.[1] ?? curl,
          polite: "SIGTERM",
          grace: "2 seconds",
        });
        expect(yield* sent.finished).toBe(0);
        yield* page.shows("[data-step=send][data-done=true]", "10 seconds");

        // Their app, on this machine, connected: sent through the machine.
        const app = acme.hook(receiver);
        expect(new URL(app).hostname).toBe("localhost");
        yield* submit(
          page,
          { url: app },
          "[data-step=connect] [data-slot=connect-form]",
        );
        yield* page.shows("[data-step=connect][data-done=true]", "10 seconds");

        // 1. Sign dh in, to the API this dashboard talks to.
        const login = yield* commandOf(page, "login");
        expect(login).toBe(`dh login --api-url ${hosted.apiUrl}`);
        const signingIn = yield* dh.start(...argsOf(login), "--no-browser");
        const [device = ""] = yield* signingIn.line(
          /\S+\/device\?user_code=[A-Z0-9]+/,
          "30 seconds",
        );
        yield* page.navigate(device);
        yield* page.says("Sign in the CLI?");
        yield* press(page, "Approve");
        yield* page.says("The CLI is signed in");
        expect(yield* signingIn.finished).toBe(0);

        // Back on the steps.
        yield* page.navigate(`${hosted.webUrl}/app/env/${environment}/setup`);
        yield* page.says("Waiting for your machine…", "30 seconds");

        // 2. Point dh at this environment.
        const use = yield* commandOf(page, "use");
        expect(use).toMatch(/^dh use [0-9a-hjkmnp-tv-z]{12}$/);
        const used = yield* dh.run(...argsOf(use));
        expect(used.code).toBe(0);
        expect(used.stdout).toContain(environment ?? "");

        // 3. dh listen. The page is told, and says so well inside the half
        // minute presence is otherwise read in.
        const listen = yield* commandOf(page, "listen");
        expect(listen).toBe("dh listen");
        yield* Effect.scoped(
          Effect.gen(function* () {
            const listening = yield* dh.start(...argsOf(listen));
            const [, machine = ""] = yield* listening.line(
              new RegExp(
                `^Listening to .+ \\(${environment}\\) at ${hosted.apiUrl} as (.+)\\. Ctrl-C to stop\\.$`,
              ),
              "30 seconds",
            );
            yield* page.shows(
              "[data-slot=machine-status] [data-tone=success]",
              "10 seconds",
            );
            expect(yield* page.shows("[data-slot=machine-status]")).toContain(
              "online",
            );
            yield* page.shows(
              "[data-step=listen][data-done=true]",
              "10 seconds",
            );
            // `dh listener` and the environment menu say who listens.
            expect((yield* dh.json(Presence, "listener")).listening).toEqual({
              machine,
              principal: { _tag: "SignedInUser" },
              online: true,
            });
            yield* page.click(trigger);
            yield* page.says("Linked from a machine");
            yield* page.says("online");
            const linked = yield* page.shows(
              `[data-menu=environments] a[href$="/env/${environment}/requests"]`,
            );
            expect(linked).toContain(machine);
            expect(linked).toContain("online");
            yield* page.press("Escape");

            // The webhook sent before connecting reaches the app through
            // the machine, once, and the page says what the app answered.
            const received = yield* acme.received(receiver, {
              wait: 1,
              timeout: 30_000,
            });
            expect(received.count).toBe(1);
            // Completion and the latest row refresh independently. The step
            // can already be done while its row still says Pending.
            const answer = yield* page.shows(
              "[data-step=deliver][data-done=true] [data-slot=latest-delivery]:has([data-tone=success])",
              "20 seconds",
            );
            expect(answer).toMatch(/^200 OK/);
          }),
        );

        // 4. Stopped: nobody listens, and a webhook sent meanwhile waits.
        yield* eventually(
          Effect.flatMap(dh.json(Presence, "listener"), (shown) =>
            holds(
              "nobody listening",
              shown,
              (value) => value.listening === null,
            ),
          ),
          { what: "the listener to go away", within: "10 seconds" },
        );
        const ingestAt = /'(\S+)'/.exec(curl)?.[1] ?? "";
        const whileAway = yield* Accepted.of(
          yield* acme.emit({ to: ingestAt, json: { while: "away" } }),
        );
        const [waiting = ""] = whileAway.deliveries;
        expect(waiting).not.toBe("");
        // Started again, it is sent: once, by the machine.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const again = yield* dh.start(...argsOf(listen));
            yield* again.line(/^Listening to /, "30 seconds");
            const both = yield* acme.received(receiver, {
              wait: 2,
              timeout: 30_000,
            });
            expect(both.count).toBe(2);
            expect(
              both.requests[1]?.headers["x-durablehooks-delivery-id"],
            ).toBe(waiting);
            yield* again.line(
              new RegExp(`^${waiting}  delivered `),
              "30 seconds",
            );
          }),
        );
        const settled = yield* eventually(
          Effect.flatMap(
            dh.json(DeliveryDetail, "deliveries", "get", waiting),
            (detail) =>
              holds(
                "delivered",
                detail,
                (d) => d.delivery.status === "delivered",
              ),
          ),
          { what: "the delivery to be delivered", within: "15 seconds" },
        );
        expect(settled.delivery.via).toBe("listen");
        expect(settled.attempts).toHaveLength(1);
      }),
    ),
  { timeout: 180_000 },
);

browserJourney(
  "a developer on a hosted environment picks On my machine, lands on their own local environment's Get started with the provider kept, and the menu leads back",
  (page) =>
    Effect.scoped(
      Effect.gen(function* () {
        const hosted = yield* HostedStack;
        const email = yield* (yield* Accounts).next;

        yield* page.navigate(`${hosted.webUrl}/app/sign-up`);
        yield* page.says("Create your account");
        yield* submit(page, { name: "Ines", email, password: Owner.password });
        yield* confirmOnPage(page, email);
        yield* page.says("Send a webhook to this URL", "30 seconds");
        const production = /^\/app\/env\/(env_[0-9A-Z]{26})\/requests/.exec(
          yield* page.address,
        )?.[1];
        expect(production).toBeDefined();

        /** On my machine, from this environment's Get started with `provider`. */
        const onMyMachine = (provider: "polar" | "stripe") =>
          Effect.gen(function* () {
            yield* page.navigate(
              `${hosted.webUrl}/app/env/${production}/setup?way=provider&provider=${provider}`,
            );
            yield* page.says("App on localhost?", "30 seconds");
            const before = (yield* page.requests).length;
            yield* page.click("[data-slot=on-my-machine]");
            const address = yield* eventually(
              Effect.flatMap(page.address, (at) =>
                holds(
                  "the local environment's Get started",
                  at,
                  (here) =>
                    !here.startsWith(`/app/env/${production}`) &&
                    /^\/app\/env\/env_[0-9A-Z]{26}\/setup\?/.test(here),
                ),
              ),
              { what: "the local environment to open", within: "30 seconds" },
            );
            const url = new URL(address, hosted.webUrl);
            // Provider is the default way and the router omits defaults.
            expect([...url.searchParams]).toEqual([["provider", provider]]);
            // Opening it wrote one thing: the local environment, made or
            // found. Nothing of the hosted one.
            const writes = (yield* page.requests)
              .slice(before)
              .filter(({ method }) => method !== "GET" && method !== "HEAD");
            expect(writes.map(({ method }) => method)).toEqual(["POST"]);
            expect(
              new URL(writes[0]?.url ?? "", hosted.apiUrl).pathname,
            ).toMatch(/\/workspaces\/[^/]+\/environments\/local$/);
            // Get started of the local one, which does not offer it again,
            // and the bar names it.
            yield* page.shows(
              provider === "polar"
                ? "[data-slot=provider-form]"
                : "[data-slot=connect-form]",
            );
            yield* page.says("dh listen");
            yield* page.shows("[data-slot=machine-status]:not(:empty)");
            expect(yield* page.visible("[data-slot=setup-target]")).toBe(false);
            return /^\/app\/env\/(env_[0-9A-Z]{26})\//.exec(address)?.[1];
          });

        const first = yield* onMyMachine("polar");
        expect(first).toBeDefined();
        expect(first).not.toBe(production);

        // The menu leads back to the hosted environment, on its Webhooks.
        yield* page.click('button[aria-label^="Environment:"]');
        yield* page.says("Hosted");
        yield* page.click(
          `[data-menu=environments] a[href$="/env/${production}/requests"]`,
        );
        yield* eventually(
          Effect.flatMap(page.address, (at) =>
            holds("production", at, (here) =>
              here.startsWith(`/app/env/${production}`),
            ),
          ),
          { what: "production to open", within: "15 seconds" },
        );

        // Asked again, it opens the same one, with this provider.
        expect(yield* onMyMachine("stripe")).toBe(first);
      }),
    ),
  { timeout: 120_000 },
);
