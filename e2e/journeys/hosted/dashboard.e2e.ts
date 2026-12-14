/**
 * A person signs up in the hosted dashboard and finds somewhere to work:
 * a workspace and an environment made for them, the address to send
 * webhooks to, and the settings that go with it.
 *
 * The documented promises: what happens in an environment is pushed to
 * the dashboard, which says "Live" while it is (docs/relay.md, section 1,
 * "Watchers"); an account in no workspace gets a workspace,
 * "Personal", with an environment, "production" (docs/definition.md,
 * "First login"); an API key works in one environment, and its secret is
 * shown once (docs/definition.md, "API keys"); the dashboard runs on the
 * API contract the CLI uses (docs/definition.md, "Dashboard"); a list
 * narrowed is saved as a view of the person's own, in their sidebar
 * (docs/definition.md, "Saved views").
 *
 * Signed out, the dashboard shows nothing of an environment but the way
 * in, and asks the API nothing about it.
 *
 * An environment a machine has run `dh listen` against, listed in the
 * environment menu under "Linked from a machine", online, is
 * `local-environment.e2e.ts`'s.
 */
import { expect } from "e2e";
import { Effect, Schema } from "effect";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import {
  confirmOnPage,
  browserJourney,
  signOut,
  submit,
} from "../../support/BrowserJourney.ts";
import { HostedStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";
import { Accounts } from "../../support/World.ts";

/** `GET /v1/whoami` as an API key holder. */
const KeyHolder = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal("KeyHolder"),
    environmentId: Schema.String,
  }),
);

browserJourney(
  "someone signed out sees nothing of an environment but the way in; a new person signs up, is given somewhere to work, sees a webhook pushed, saves a view and makes a key",
  (page) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const email = yield* (yield* Accounts).next;

      // 1. Signed out, an environment's address shows the way in, and
      // nothing of the environment is asked for on the way.
      yield* page.navigate(
        `${hosted.webUrl}/app/env/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/requests`,
      );
      yield* page.says("Sign in to Durablehooks");
      expect(
        (yield* page.requests).filter((request) =>
          request.url.includes("/v1/environments/"),
        ),
      ).toEqual([]);

      yield* page.navigate(hosted.webUrl + "/");
      yield* page.activate("button", "Try Durablehooks");
      yield* page.activate("button", "Send example webhook");
      yield* page.says("invoice.paid");
      const original = yield* page.shows("#capture");
      yield* page.activate("link", "Keep workspace");
      // The hosted test stack admits individual addresses by invitation.
      yield* page.navigate(`${hosted.webUrl}/app/sign-up`);
      yield* page.says("Create your account");
      yield* submit(page, { name: "Mara", email, password: Owner.password });
      // The code mailed to the address confirms it and signs them in.
      yield* confirmOnPage(page, email);

      // They land in an environment made for them, on Webhooks, with a
      // capture URL to send a webhook to before anything is set up
      // (docs/definition.md, "Capture address").
      yield* page.says("Send a webhook to this URL", "30 seconds");
      yield* page.says("Personal");
      yield* page.says("production");
      const address = yield* page.address;
      const environment = /\/app\/env\/(env_[0-9A-Z]{26})\/requests/.exec(
        address,
      )?.[1];
      expect(environment).toBeDefined();

      yield* page.says("Your URL is now permanent");
      const capture = yield* page.shows("[data-slot=capture-url]");
      expect(capture === original).toBe(true);

      // The page holds the environment's socket, opened with the session
      // cookie from the dashboard's own origin: it says "Live", and from
      // then on is not polled. Plain text sent there is shown, with no
      // reload, well inside the minute a screen waits before reading again
      // on its own: it was pushed. Nothing routes it, so it is Captured.
      yield* page.says("Live");
      const sent = yield* Http.send("POST", capture, {
        text: "hello from curl",
      });
      expect(sent.status).toBe(200);
      yield* page.shows("[data-slot=captured]", "10 seconds");
      const source = (yield* page.shows("[data-slot=row-link]")).match(
        /inbox-[a-z0-9_-]+/,
      )?.[0];
      expect(source).toBeDefined();
      // Get started stays a click away, to connect a provider.
      yield* page.click("[data-slot=setup-forwarding]");
      yield* eventually(
        Effect.flatMap(page.address, (at) =>
          holds("Get started", at, (where) =>
            where.includes("/setup?provider=other"),
          ),
        ),
        { what: "Set up forwarding to open Get started", within: "5 seconds" },
      );
      // The Overview counts it.
      yield* page.navigate(`${hosted.webUrl}/app/env/${environment}`);
      yield* page.says("Requests received", "30 seconds");
      expect(yield* page.shows("[data-slot=stat-value]")).toBe("1");

      // They save the list of what they sent, narrowed to its source, as a
      // view of their own; it is in their sidebar, and opens the list again
      // (docs/inspecting, "Saved views").
      yield* page.resize(1280, 900);
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${environment}/requests?source=${source}`,
      );
      yield* page.shows("[data-slot=captured]");
      yield* page.click("[data-slot=save-view] button");
      yield* page.fill("input[name=name]", "Captures");
      yield* page.press("Enter");
      expect(
        yield* page.shows("[data-slot=saved-views] a[aria-current=page]"),
      ).toContain("Captures");
      yield* page.navigate(`${hosted.webUrl}/app/env/${environment}`);
      yield* page.says("Captures");
      yield* page.click("[data-slot=saved-views] a");
      yield* page.shows("[data-slot=captured]");
      expect(yield* page.address).toBe(
        `/app/env/${environment}/requests?source=${source}`,
      );

      // They make a key for the environment. Its secret is shown, and it
      // works, in that environment.
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${environment}/settings?section=keys`,
      );
      yield* page.says("No API keys");
      yield* submit(page, { name: "ci" }, "[data-slot=new-key-form]");
      yield* page.says('Key "ci" created');
      const secret = yield* page.shows("[data-slot=secret]");
      expect(secret.startsWith("dh_")).toBe(true);
      const holder = yield* Http.send("GET", `${hosted.apiUrl}/v1/whoami`, {
        token: secret,
      });
      expect(
        yield* Schema.decodeUnknownEffect(KeyHolder)(holder.text),
      ).toMatchObject({ environmentId: environment });

      // They are the workspace's one member, its owner.
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${environment}/settings?section=members`,
      );
      yield* page.says(email);
      yield* page.says("Owner");

      // Signed out, the same address asks them to sign in, and signing in
      // brings them back to it.
      yield* signOut(page);
      yield* page.says("Sign in to Durablehooks");
      yield* submit(page, { email, password: Owner.password });
      yield* page.says("Members");
      expect(yield* page.address).toBe(
        `/app/env/${environment}/settings?section=members`,
      );
    }),
);
