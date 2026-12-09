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
 * An environment a machine has run `dh listen` against is listed in the
 * environment menu under "Linked from a machine", with the machine's name,
 * and "online" while it listens (docs/relay.md, section 5).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Chrome from "../../support/Chrome.ts";
import * as Http from "../../support/Http.ts";
import {
  confirmOnPage,
  inChrome,
  signOut,
  submit,
} from "../../support/InChrome.ts";
import { HostedStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";
import { Accounts } from "../../support/World.ts";

/** `GET /v1/whoami` as an API key holder. */
const KeyHolder = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal("KeyHolder"),
    environmentId: Schema.String,
  }),
);

inChrome(
  "a new person signs up in the dashboard, is given somewhere to work, and makes a key for it",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const email = yield* (yield* Accounts).next;
      const page = yield* Chrome.launch(chromePath);

      // The site's "Get started" leads here.
      yield* page.navigate(`${hosted.webUrl}/app/sign-up`);
      yield* page.says("Create your account");
      yield* submit(page, { name: "Mara", email, password: Owner.password });
      // The code mailed to the address confirms it and signs them in.
      yield* confirmOnPage(page, email);

      // They land in an environment made for them, on Get started, and are
      // shown where to send a webhook.
      yield* page.says("Waiting for a webhook…", "30 seconds");
      yield* page.says("Personal");
      yield* page.says("production");
      const address = yield* page.address;
      const environment = /\/app\/env\/(env_[0-9A-Z]{26})\/setup/.exec(
        address,
      )?.[1];
      expect(environment).toBeDefined();
      const command = yield* page.shows(
        "[data-step=send] [data-slot=command] pre",
      );
      const ingest = /curl -X POST '(\S+)\/hello'/.exec(command)?.[1] ?? "";
      expect(ingest).toStartWith(`${hosted.ingestUrl}/in/`);

      // The page holds the environment's socket, opened with the session
      // cookie from the dashboard's own origin: it says "Live", and from
      // then on is not polled. A webhook sent there is shown, with no
      // reload, well inside the minute a screen waits before reading again
      // on its own: it was pushed.
      yield* page.says("Live");
      const sent = yield* Http.send("POST", `${ingest}/hello`, {
        json: { hello: "world" },
      });
      expect(sent.status).toBe(200);
      yield* page.shows("[data-step=send][data-done=true]", "10 seconds");
      expect(
        yield* page.shows("[data-step=send] [data-slot=newest-request]"),
      ).toContain("POST /hello");
      // The Overview counts it.
      yield* page.navigate(`${hosted.webUrl}/app/env/${environment}`);
      yield* page.says("Requests received", "30 seconds");
      expect(yield* page.shows("[data-slot=stat-value]")).toBe("1");

      // They save the list of what they sent, narrowed to its source, as a
      // view of their own; it is in their sidebar, and opens the list again
      // (docs/inspecting, "Saved views").
      yield* page.resize(1280, 900);
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${environment}/requests?source=hello`,
      );
      yield* page.says("/hello");
      yield* page.click("[data-slot=save-view] button");
      yield* page.fill("input[name=name]", "Hellos");
      yield* page.press("Enter");
      expect(
        yield* page.shows("[data-slot=saved-views] a[aria-current=page]"),
      ).toContain("Hellos");
      yield* page.navigate(`${hosted.webUrl}/app/env/${environment}`);
      yield* page.says("Hellos");
      yield* page.click("[data-slot=saved-views] a");
      yield* page.says("/hello");
      expect(yield* page.address).toBe(
        `/app/env/${environment}/requests?source=hello`,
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
      expect(secret).toStartWith("dh_");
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

inChrome(
  "someone who is not signed in sees nothing of an environment but the way in",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const page = yield* Chrome.launch(chromePath);

      yield* page.navigate(
        `${hosted.webUrl}/app/env/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/requests`,
      );
      yield* page.says("Sign in to Durablehooks");

      // Nothing of the environment was asked for on the way.
      expect(
        (yield* page.requests).filter((request) =>
          request.url.includes("/v1/environments/"),
        ),
      ).toEqual([]);
    }),
);

inChrome(
  "the environment menu lists an environment dh listen runs against as linked from that machine, online",
  (chromePath) =>
    Effect.scoped(
      Effect.gen(function* () {
        const hosted = yield* HostedStack;
        const owner = yield* Owner.signUp;
        const place = yield* owner.environment("laptop");
        const dh = yield* owner.cli({ environment: place });
        const machine = `laptop-${yield* Names.word(6)}`;
        const listening = yield* dh.start("listen", "--name", machine);
        yield* listening.line(/^Listening to /, "30 seconds");

        const page = yield* Chrome.launch(chromePath);
        yield* page.navigate(`${hosted.webUrl}/app/env/${owner.production.id}`);
        yield* page.says("Sign in to Durablehooks");
        yield* submit(page, { email: owner.email, password: Owner.password });
        const trigger = 'button[aria-label^="Environment:"]';
        yield* page.shows(trigger);
        yield* page.click(trigger);
        yield* page.says("Linked from a machine");
        // Its presence is asked once the menu is open: until it answers,
        // the machine is said to have connected, never to be online.
        yield* page.says("online");
        const linked = yield* page.shows(
          `[data-menu=environments] a[href$="/env/${place.id}"]`,
        );
        expect(linked).toContain(place.name);
        expect(linked).toContain(machine);
        expect(linked).toContain("online");
      }),
    ),
);
