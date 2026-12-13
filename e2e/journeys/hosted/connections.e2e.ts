/**
 * An owner whose hosted environment's routing comes from a config file
 * adds a destination from the dashboard: a second source sent to another
 * app, from Connections' **New connection**. Webhooks to that source are
 * delivered there at once; the dashboard marks what it added **Not in
 * config**, and **Add to config** gives the lines that bring the file up
 * to date, which `dh apply` then takes.
 *
 * The documented promises (docs/routing; docs/definition.md, "Routing"):
 * **New connection** connects a source to the address of an app,
 * merged into the routing in force, the destination named for the person
 * (`app`, then `app-2`); on a hosted environment that is not a member's
 * own local one, it is sent from the cloud, not through `dh listen`.
 * What was added that way is marked **Not in config** where routing also
 * holds what a file applied, and **Add to config** says the lines to add
 * to `destinations` and `connections`; a file with them is applied, and
 * nothing is marked any more.
 *
 * Proven elsewhere: a file behind what was connected refused by `dh
 * apply`, and `--force` (`local/routing-changes.test.ts`); Get started's
 * form, and a member's own local environment adding `via: "listen"`
 * (`local/get-started`, `hosted/local-environment`); the name chosen, the
 * marks and the lines for every case (`apps/web/test/app`: `Setup`,
 * `NotInConfig`, `Connections`, and `Verification` for the commands); an
 * address that is not public refused at connect
 * (`test/integration/destinations.test.ts`).
 */
import { expect } from "e2e";
import { createHmac } from "node:crypto";
import { DateTime, Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import { type Page } from "../../support/Page.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import {
  browserJourney,
  press,
  signInToDashboard,
} from "../../support/BrowserJourney.ts";
import { attemptsUntilFailed, HostedStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

/**
 * The config file as a person keeps it, with `app` for `stripe`, and the
 * lines **Add to config** gives pasted at the end of each list.
 */
const configFile = (
  appUrl: string,
  added: { readonly destinations: string; readonly connections: string },
) =>
  [
    "export default {",
    "  destinations: {",
    `    app: { url: ${JSON.stringify(appUrl)} },`,
    ...(added.destinations === "" ? [] : [added.destinations]),
    "  },",
    "  connections: [",
    '    { source: "stripe", destination: "app" },',
    ...(added.connections === "" ? [] : [added.connections]),
    "  ],",
    "};",
    "",
  ].join("\n");

/** How many rows of Connections are marked Not in config now. */
const marked = (page: Page) =>
  Effect.flatMap(
    page.evaluate(
      `[...document.querySelectorAll("tr[data-destination]")].filter((row) => row.querySelector("[data-slot=not-in-config]")).map((row) => row.dataset.destination)`,
    ),
    Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
  );

browserJourney(
  "an owner adds a destination from Connections in a hosted environment: a webhook delivered to it, marked Not in config, and the lines Add to config gives applied with dh apply",
  (page) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      const { cli, email, environment, ingest } = yield* owner;
      const connecting = yield* environment("connect");
      const dh = yield* cli({ environment: connecting });
      const app = yield* Names.receiver("app");
      const worker = yield* Names.receiver("worker");

      // 1. Routing from a config file: stripe to the app.
      yield* dh.write(
        "durablehooks.config.ts",
        configFile(acme.hook(app), { destinations: "", connections: "" }),
      );
      expect((yield* dh.run("apply")).code).toBe(0);

      // 2. In the dashboard, GitHub's webhooks are sent to another app.
      yield* page.resize(1280, 900);
      yield* signInToDashboard(page, hosted.webUrl, {
        email,
        password: Owner.password,
      });
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${connecting.id}/connections`,
      );
      yield* page.shows('tr[data-destination="app"]', "30 seconds");
      yield* press(page, "New connection");
      yield* press(page, "Other provider");
      yield* page.shows("[data-slot=connect-dialog] input[name=source]");
      yield* page.fill(
        "[data-slot=connect-dialog] input[name=source]",
        "github",
      );
      yield* page.fill(
        "[data-slot=connect-dialog] input[name=url]",
        acme.hook(worker),
      );
      yield* page.click(
        "[data-slot=connect-dialog] [role=combobox][aria-required=true]",
      );
      yield* page.shows("[role=option]");
      yield* page.activate("option", "Add no check");
      expect(
        yield* page.inputValue("[data-slot=connect-dialog] input[name=verify]"),
      ).toBe("unsigned");
      yield* page.click("[data-slot=connect-dialog] button[type=submit]");

      // It is named for them, and marked as not yet in the file.
      const added = yield* eventually(
        Effect.flatMap(page.text('tr[data-destination="app-2"]'), (text) =>
          holds("app-2 to be listed", text, (t) =>
            t.includes(acme.hook(worker)),
          ),
        ),
        { what: "app-2 to be listed", within: "20 seconds" },
      );
      expect(added).toContain("Not in config");
      expect(yield* marked(page)).toEqual(["app-2"]);

      // 3. A webhook to the source is delivered there, from the cloud.
      const sent = yield* Http.send("POST", `${ingest(connecting)}/github`, {
        json: { action: "opened" },
      });
      expect(sent.status).toBe(200);
      const received = yield* acme.received(worker, {
        wait: 1,
        timeout: 30_000,
      });
      expect(received.count).toBe(1);

      // 4. Add to config gives the lines; the file with them is applied,
      // and nothing is marked any more.
      yield* page.click('button[aria-label="Add app-2 to the config file"]');
      yield* page.shows(
        "[data-slot=add-to-config-dialog] [data-slot=file] pre",
      );
      const [destinations = "", connections = ""] = yield* Effect.flatMap(
        page.evaluate(
          `[...document.querySelectorAll("[data-slot=add-to-config-dialog] [data-slot=file] pre")].map((each) => each.textContent)`,
        ),
        Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
      );
      expect(destinations).toContain(JSON.stringify(acme.hook(worker)));
      expect(connections).toBe(
        '    { source: "github", destination: "app-2" },',
      );
      yield* press(page, "Close");
      yield* dh.write(
        "durablehooks.config.ts",
        configFile(acme.hook(app), { destinations, connections }),
      );
      const applied = yield* dh.run("apply");
      expect(applied.code).toBe(0);
      yield* eventually(
        Effect.flatMap(marked(page), (rows) =>
          holds(
            "nothing to be marked Not in config",
            rows,
            (r) => r.length === 0,
          ),
        ),
        { what: "nothing to be marked Not in config", within: "20 seconds" },
      );
    }),
  { timeout: 120_000 },
);

browserJourney(
  "an owner prepares Polar on a phone, completes setup in dh and sends signed events from two providers to the same app",
  (page) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      const { cli, email, environment, ingest } = yield* owner;
      const env = yield* environment("providers");
      const dh = yield* cli({
        environment: env,
        env: {
          POLAR_SIGNING_KEY: "whsec_" + Buffer.alloc(32, 7).toString("base64"),
          GITHUB_SIGNING_KEY: "github-journey-signing-key",
        },
      });
      const app = yield* Names.receiver("providers");
      yield* signInToDashboard(page, hosted.webUrl, {
        email,
        password: Owner.password,
      });
      yield* page.resize(390, 844);
      yield* page.navigate(
        hosted.webUrl + "/app/env/" + env.id + "/connections",
      );
      yield* page.shows("[data-slot=new-connection]", "30 seconds");
      yield* press(page, "New connection");
      yield* page.click(
        "[data-slot=connect-dialog] button[data-provider=polar]",
      );
      yield* page.fill(
        "[data-slot=provider-form] input[name=url]",
        acme.hook(app),
      );
      yield* press(page, "Manual");
      yield* press(page, "Create source");
      yield* page.shows("[data-slot=provider-result] pre", "20 seconds");
      expect(yield* page.text("[data-slot=provider-result] pre")).toBe(
        ingest(env) + "/polar",
      );
      expect(
        (yield* Http.send("POST", ingest(env) + "/polar", {
          json: { type: "subscription.active" },
        })).status,
      ).toBe(401);
      expect(
        (yield* dh.run(
          "secrets",
          "set",
          "polar",
          "--from-env",
          "POLAR_SIGNING_KEY",
        )).code,
      ).toBe(0);
      expect(
        (yield* dh.run("trigger", "polar", "subscription.active")).code,
      ).toBe(0);
      const github = yield* dh.run(
        "connect",
        "github",
        "--destination",
        "app",
        "--event",
        "push",
        "--json",
      );
      expect(github.code).toBe(0);
      expect(github.stdout).toContain(ingest(env) + "/github");
      expect(
        (yield* dh.run(
          "secrets",
          "set",
          "github",
          "--from-env",
          "GITHUB_SIGNING_KEY",
        )).code,
      ).toBe(0);
      expect((yield* dh.run("trigger", "github", "push")).code).toBe(0);
      expect(
        (yield* acme.received(app, { wait: 2, timeout: 30000 })).count,
      ).toBe(2);
    }),
  { timeout: 120000 },
);

browserJourney(
  "Get started • protect a Stripe endpoint and recover the failed delivery on a phone",
  (page) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      const { email, environment, ingest } = yield* owner;
      const env = yield* environment("first-verified");
      const receiver = yield* Names.receiver("first-verified");
      const route = hosted.webUrl + "/app/env/" + env.id + "/setup";
      const endpoint = ingest(env) + "/billing";
      const key = "whsec_test_receiver_6a19";
      yield* signInToDashboard(page, hosted.webUrl, {
        email,
        password: Owner.password,
      });
      yield* page.resize(390, 844);
      yield* page.navigate(route);
      yield* page.click("[data-slot=provider-picker] a[data-provider=stripe]");
      const form = "[data-slot=connect-form]";
      yield* page.shows(form);
      expect(
        yield* page.evaluate(
          'document.querySelector("[data-slot=connect-form] input[name=url]").getBoundingClientRect().height < 64',
        ),
      ).toBe(true);
      yield* page.fill(form + " input[name=source]", "billing");
      yield* page.fill(form + " input[name=url]", acme.hook(receiver));
      yield* press(page, "Create source");
      yield* page.says("Connect Stripe");
      expect(
        yield* page.evaluate(
          'document.querySelector("[data-slot=source-address] span[title]").title',
        ),
      ).toBe(endpoint);

      const event = {
        id: "evt_synthetic",
        object: "event",
        type: "invoice.paid",
      };
      const send = (secret: string) =>
        Effect.gen(function* () {
          const t = DateTime.toEpochSeconds(yield* DateTime.now);
          const v1 = createHmac("sha256", secret)
            .update(t + "." + JSON.stringify(event))
            .digest("hex");
          return yield* Http.send("POST", endpoint, {
            json: event,
            headers: { "stripe-signature": "t=" + t + ",v1=" + v1 },
          });
        });
      // Before setup and with the wrong key, neither event reaches the app.
      expect((yield* send(key)).status).toBe(401);
      yield* page.fill("[data-slot=secret-form] input[name=secret]", key);
      yield* page.click("[data-slot=secret-form] button[type=submit]");
      // Wait for the saved secret in the refreshed source, not transient
      // feedback from the form that submitted it.
      yield* page.says("Ending 6a19");
      expect((yield* send("whsec_wrong_key")).status).toBe(401);
      expect((yield* acme.received(receiver)).count).toBe(0);

      yield* acme.script(receiver, { status: 503 });
      expect((yield* send(key)).status).toBe(200);
      yield* page.navigate(route);
      yield* page.shows("[data-step=send] [data-verdict=verified]");
      yield* page.says(
        "Failed after " + attemptsUntilFailed + " attempts",
        "30 seconds",
      );
      yield* acme.script(receiver, { status: 204 });
      yield* press(page, "Replay delivery");
      // No replay until the developer confirms the selected destination,
      // named and never its URL: where it goes is decided when it is sent.
      const question = yield* page.shows("[data-slot=replay-question]");
      expect(question).toContain("current URL");
      expect(question).not.toContain(acme.hook(receiver));
      expect((yield* acme.received(receiver)).count).toBe(attemptsUntilFailed);
      yield* press(page, "Confirm replay");
      yield* page.shows("[data-step=deliver][data-done=true]", "30 seconds");
      yield* page.says("204 No Content");
      const sent = yield* acme.received(receiver);
      expect(sent.count).toBe(attemptsUntilFailed + 1);
      expect(sent.requests[0]?.headers["webhook-id"]).toBeDefined();
      expect(
        new Set(sent.requests.map((r) => r.headers["webhook-id"])).size,
      ).toBe(1);
      expect(
        sent.requests.every(
          (r) => r.headers["x-durablehooks-verified"] === "true",
        ),
      ).toBe(true);
      expect(yield* page.visible("[data-slot=replay-failed]")).toBe(false);
    }),
  { timeout: 120000 },
);
