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
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Chrome from "../../support/Chrome.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { inChrome, press, signInToDashboard } from "../../support/InChrome.ts";
import { HostedStack } from "../../support/LocalStack.ts";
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
const marked = (page: Chrome.Page) =>
  Effect.flatMap(
    page.evaluate(
      `[...document.querySelectorAll("tr[data-destination]")].filter((row) => row.querySelector("[data-slot=not-in-config]")).map((row) => row.dataset.destination)`,
    ),
    Schema.decodeUnknownEffect(Schema.Array(Schema.String)),
  );

inChrome(
  "an owner adds a destination from Connections in a hosted environment: a webhook delivered to it, marked Not in config, and the lines Add to config gives applied with dh apply",
  (chromePath) =>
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
      const page = yield* Chrome.launch(chromePath);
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
      yield* press(page, "Custom webhook");
      yield* page.shows("[data-slot=connect-dialog] input[name=source]");
      yield* page.fill(
        "[data-slot=connect-dialog] input[name=source]",
        "github",
      );
      yield* page.fill(
        "[data-slot=connect-dialog] input[name=url]",
        acme.hook(worker),
      );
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

inChrome(
  "an owner prepares Polar on a phone, completes setup in dh and sends signed events from two providers to the same app",
  (chromePath) =>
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
      const page = yield* Chrome.launch(chromePath);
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
      yield* press(page, "Create protected endpoint");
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
