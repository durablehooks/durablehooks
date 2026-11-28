/**
 * A person signs up in the hosted dashboard and finds somewhere to work:
 * a workspace and an environment made for them, the address to send
 * webhooks to, and the settings that go with it.
 *
 * The documented promises: an account in no workspace gets a workspace,
 * "Personal", with an environment, "production" (docs/definition.md,
 * "First login"); an API key works in one environment, and its secret is
 * shown once (docs/definition.md, "API keys"); the dashboard runs on the
 * API contract the CLI uses (docs/definition.md, "Dashboard").
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import * as Chrome from "../../support/Chrome.ts";
import * as Http from "../../support/Http.ts";
import { inChrome, submit } from "../../support/InChrome.ts";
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

      // They land in an environment made for them, and are shown where to
      // send a webhook.
      yield* page.says("Send your first webhook", "30 seconds");
      yield* page.says("Personal");
      yield* page.says("production");
      const address = yield* page.address;
      const environment = /\/app\/env\/(env_[0-9A-Z]{26})/.exec(address)?.[1];
      expect(environment).toBeDefined();
      const command = yield* page.shows("pre");
      const ingest = /curl -X POST (\S+)\/hello/.exec(command)?.[1] ?? "";
      expect(ingest).toStartWith(`${hosted.ingestUrl}/in/`);

      // A webhook sent there is counted, with no reload.
      const sent = yield* Http.send("POST", `${ingest}/hello`, {
        json: { hello: "world" },
      });
      expect(sent.status).toBe(200);
      yield* page.says("Deliveries per hour", "30 seconds");
      expect(yield* page.shows(".tile strong")).toBe("1");

      // They make a key for the environment. Its secret is shown, and it
      // works, in that environment.
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${environment}/settings?section=keys`,
      );
      yield* page.says("No API keys");
      yield* submit(page, { name: "ci" }, "form.inline");
      yield* page.says('"ci" was created');
      const secret = yield* page.shows(".secret span");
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
      yield* page.shows("#account [role=menuitem]");
      yield* page.click("#account [role=menuitem]");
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
