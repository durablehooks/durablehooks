/**
 * The control plane in a real browser, at its own address. A person with an
 * ordinary account cannot sign in there, and is told exactly what a wrong
 * password is told, so the door does not say who is an operator. The
 * operator signs in, is shown the control plane, which opens on the
 * Overview of every tenant, finds their own sign-in in the operator log, lets a new address sign up, which can then make an
 * account on the public site, and signs out.
 *
 * The documented promises: the control plane is its own Worker on its own
 * origin, for the operators `DURABLEHOOKS_OPERATORS` names; a sign-in for
 * an address that is not an operator's is answered as a wrong password;
 * every sign-in and every change is in the operator log; an operator can
 * let an address sign up with no deploy (docs/definition.md, "Control
 * plane", "Sign-up"); the control plane opens on every tenant's usage,
 * a few minutes behind at most, which the stacks here make a second
 * (docs/usage.md, "What reads it").
 *
 * The hosted stack's operator is `operator@example.test`
 * (`support/LocalStack.ts`), on no sign-up list: an operator's address may
 * always sign up (docs/definition.md, "Sign-up"). An operator is an
 * ordinary account, so it is made the way any account is, once: on a stack
 * that outlives runs it is already there.
 *
 * The second journey is what an operator does about a tenant: they open
 * the Overview, and see the tenant's webhook counted on its workspace's
 * usage within seconds (the stacks report usage every second,
 * `usageFlushSeconds`); the Overview counts every tenant, which journeys
 * share, so only its shape is checked;
 * they find its workspace, open an environment and see its deliveries with
 * only the destination's host; suspend it, which refuses its webhooks with 403 and
 * tells its tenant in the dashboard; resume it; disable the tenant's
 * account, which ends their dashboard session; enable it; find each of
 * these in the log with its reason; and delete the environment, which
 * cannot be confirmed until its slug is typed, after which its address is
 * one nobody has (docs/definition.md, "Control plane").
 *
 * The third is how an operator gets there from a support ticket: they
 * paste a sender's ingest URL into the find and land on the environment,
 * where a whole API key pasted instead is refused and nothing is looked
 * up; narrow its deliveries to the failed one; suspend it, and read beside
 * the suspension who suspended it and why, and the same in its history.
 *
 * The fourth is rotating the secrets key: the operator opens the Secrets
 * key screen and reads the fingerprint of the one key the stack runs with
 * (16 hexadecimal characters, as `bun run bootstrap:key` prints the
 * offline copy's), re-encrypts every environment, a tenant's secret among
 * them, with a reason, and reads that nothing was left under another
 * version, which the log keeps with the reason (docs/signatures.md, "The
 * secrets key's life").
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Browser from "../../support/Browser.ts";
import * as Chrome from "../../support/Chrome.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import {
  fontOrigins,
  inChrome,
  press,
  submit,
} from "../../support/InChrome.ts";
import {
  attemptsUntilFailed,
  HostedStack,
  operatorAddress,
} from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

/** The operator's account, made unless a run before this one made it. */
const operatorAccount = Effect.gen(function* () {
  const hosted = yield* HostedStack;
  const made = yield* (yield* Browser.make(hosted.apiUrl)).signUp({
    name: "Operator",
    email: operatorAddress,
    password: Owner.password,
  });
  // 422 is the sign-in system's "that account already exists".
  expect([200, 422]).toContain(made.status);
});

/** Signs the operator in to the control plane, on a page of its own. */
const operatorPage = (chromePath: string) =>
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    yield* operatorAccount;
    const page = yield* Chrome.launch(chromePath);
    yield* page.navigate(`${hosted.adminUrl}/`);
    yield* page.says("Sign in to the control plane");
    yield* submit(page, { email: operatorAddress, password: Owner.password });
    yield* page.says("Every tenant at once", "30 seconds");
    return page;
  });

/** Follows the link with exactly these words, as a person clicks it. */
const follow = (page: Chrome.Page, words: string) =>
  page
    .evaluate(
      `(() => { const a = [...document.querySelectorAll("main a")].find((each) => each.textContent.trim() === ${JSON.stringify(words)}); if (!a) throw new Error("no link " + ${JSON.stringify(words)}); a.click(); })()`,
    )
    .pipe(Effect.asVoid);

/** Answers the control plane's open question with a reason. */
const answer = (page: Chrome.Page, reason: string) =>
  submit(page, { reason }, "[data-slot=reason-form]");

/** Whether the open question's answer can be given. */
const canConfirm = (page: Chrome.Page) =>
  page
    .evaluate(
      `!document.querySelector("[data-slot=reason-form] button[type=submit]").disabled`,
    )
    .pipe(Effect.map((enabled) => enabled === true));

/** Waits until nothing matches the selector any more. */
const gone = (page: Chrome.Page, selector: string) =>
  eventually(
    Effect.flatMap(
      page.evaluate(
        `document.querySelector(${JSON.stringify(selector)}) === null`,
      ),
      (absent) =>
        holds(`${selector} to be gone`, absent, (value) => value === true),
    ),
    { what: `${selector} to be gone`, within: "15 seconds" },
  );

/**
 * The newest row of the log that holds every one of `words`, once there is
 * one. Not simply the first row: the log is everyone's, and the other
 * journey here signs the same operator in and acts while this one reads,
 * so the newest row may be its.
 */
const logRow = (page: Chrome.Page, ...words: ReadonlyArray<string>) =>
  eventually(
    Effect.flatMap(
      page.evaluate(
        `(() => { const words = ${JSON.stringify(words)}; const row = [...document.querySelectorAll("main tbody tr")].find((each) => words.every((word) => each.textContent.includes(word))); return row ? row.textContent : null; })()`,
      ),
      (row) =>
        typeof row === "string"
          ? Effect.succeed(row)
          : Effect.fail(new Error("no row of the log holds them yet")),
    ),
    {
      what: `the log to have a row with ${words.join(", ")}`,
      within: "15 seconds",
    },
  );

const Created = Schema.Struct({ id: Schema.String, name: Schema.String });

/** A webhook posted to an environment's address, and what it was answered. */
const post = (address: string) =>
  Http.send("POST", `${address}/stripe`, { json: { type: "invoice.paid" } });

/** Signs in on the control plane's page, and says what the page said. */
const tryToSignIn = (page: Chrome.Page, email: string, password: string) =>
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    // A fresh page each time, so what it says is this try's answer.
    yield* page.navigate(`${hosted.adminUrl}/`);
    yield* page.says("Sign in to the control plane");
    yield* submit(page, { email, password });
    return yield* page.shows("[role=alert]");
  });

inChrome(
  "only an operator signs in to the control plane; they read their sign-in in the log, let an address sign up, and sign out",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      expect(hosted.adminUrl).not.toBe("");
      const tenant = yield* owner;
      yield* operatorAccount;
      const page = yield* Chrome.launch(chromePath);

      // An ordinary account, with its own right password, is turned away
      // with the very words a wrong password gets.
      const asTenant = yield* tryToSignIn(page, tenant.email, Owner.password);
      const wrongPassword = yield* tryToSignIn(
        page,
        operatorAddress,
        "not the password",
      );
      expect(asTenant).toBe(wrongPassword);
      expect(wrongPassword).toBe("That email and password did not work.");

      // The operator signs in, and is shown the control plane.
      yield* page.navigate(`${hosted.adminUrl}/`);
      yield* page.says("Sign in to the control plane");
      yield* submit(page, { email: operatorAddress, password: Owner.password });
      // It opens on the Overview, at the root, with the tabs beside it.
      yield* page.says("Every tenant at once", "30 seconds");
      yield* page.says("Control plane");
      yield* page.says("Sign out");
      yield* page.shows('nav a[href="/workspaces"]');
      expect(yield* page.address).toBe("/");

      // The log has that sign-in, which succeeded.
      yield* page.click('a[href="/log"]');
      yield* page.says("Everything done in the control plane");
      yield* logRow(page, "Sign in", operatorAddress, "Succeeded");

      // An address nobody has allowed cannot make an account...
      const invited = `invited-${yield* Names.word(8)}@example.test`;
      const site = yield* Browser.make(hosted.webUrl);
      const account = {
        name: "Invited",
        email: invited,
        password: Owner.password,
      };
      expect((yield* site.signUp(account)).status).toBe(403);

      // ...until the operator allows it here, with a reason.
      yield* page.click('a[href="/sign-up"]');
      yield* page.says("Who may create an account");
      yield* submit(
        page,
        { email: invited, reason: "Starting on Monday" },
        "[data-slot=allow-form]",
      );
      yield* page.says(`${invited} can now create an account.`);
      yield* page.says(`Added by ${operatorAddress}`);
      expect((yield* site.signUp(account)).status).toBe(200);

      // Which the log records, with the reason given.
      yield* page.click('a[href="/log"]');
      const allowed = yield* logRow(page, invited);
      expect(allowed).toContain("Allow an address to sign up");
      expect(allowed).toContain("Starting on Monday");

      // Everything the page fetched came from its own origin, or the font.
      const allowedOrigins = new Set([
        new URL(hosted.adminUrl).origin,
        ...fontOrigins,
      ]);
      expect(
        (yield* page.requests).filter(
          (request) =>
            !request.url.startsWith("data:") &&
            !allowedOrigins.has(new URL(request.url).origin),
        ),
      ).toEqual([]);

      // Signed out, the control plane asks to sign in again.
      yield* press(page, "Sign out");
      yield* page.says("Sign in to the control plane");
    }),
);

inChrome(
  "an operator finds a tenant's environment, suspends and resumes it, disables and enables its owner, and deletes it once its slug is typed",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      // A tenant of its own: disabling it must not touch anyone else's.
      const tenant = yield* Owner.signUp;
      const name = `Globex ${yield* Names.word(6)}`;
      const workspace = Schema.decodeUnknownSync(Created)(
        Http.json(yield* tenant.api("POST", "/v1/workspaces", { name })),
      );
      const environment = Schema.decodeUnknownSync(Owner.Environment)(
        Http.json(
          yield* tenant.api(
            "POST",
            `/v1/workspaces/${workspace.id}/environments`,
            { name: "shop" },
          ),
        ),
      );
      const receiver = yield* Names.receiver("shop");
      const hook = acme.hook(receiver, "/private/path");
      const dh = yield* tenant.cli({ environment });
      yield* dh.write(
        "durablehooks.config.ts",
        `export default ${JSON.stringify({
          destinations: { shop: { url: hook } },
          connections: [{ source: "stripe", destination: "shop" }],
        })};\n`,
      );
      expect((yield* dh.run("apply")).code).toBe(0);
      const address = tenant.ingest(environment);
      expect((yield* post(address)).status).toBe(200);
      yield* acme.received(receiver, { wait: 1, timeout: 30_000 });

      // The tenant, signed in to their dashboard.
      const dashboard = yield* Chrome.launch(chromePath);
      const tenantScreen = `${hosted.webUrl}/app/env/${environment.id}`;
      yield* dashboard.navigate(tenantScreen);
      yield* dashboard.says("Sign in to Durablehooks");
      yield* submit(dashboard, {
        email: tenant.email,
        password: Owner.password,
      });
      yield* dashboard.says("Deliveries per hour", "30 seconds");

      // The operator opens the control plane on the Overview. It counts
      // every tenant, which every journey shares, so only its shape is
      // checked here; the workspace's own usage, below, is what shows
      // this webhook was counted.
      const page = yield* operatorPage(chromePath);
      yield* page.navigate(`${hosted.adminUrl}/`);
      yield* page.says("Every tenant at once", "30 seconds");
      yield* page.shows("[data-slot=tenants]");
      expect(yield* page.address).toBe("/");

      // The operator finds the workspace by its name, and opens it.
      yield* page.click('a[href="/workspaces"]');
      yield* page.says("Every workspace, across every tenant");
      yield* submit(page, { q: name }, "[data-slot=search-form]");
      yield* page.says(name);
      yield* follow(page, name);
      yield* page.says("In the order they joined");

      // Its usage: the one webhook its one environment received.
      const workspaceScreen = yield* page.address;
      yield* eventually(
        Effect.gen(function* () {
          yield* page.navigate(`${hosted.adminUrl}${workspaceScreen}`);
          yield* page.says("In the order they joined");
          const row = yield* page.evaluate(
            `(() => { const link = [...document.querySelectorAll("main tbody a")].find((each) => each.textContent.trim() === "shop"); return link ? link.closest("tr").querySelector("[data-slot=received]").textContent : ""; })()`,
          );
          return yield* holds(
            "the environment's row to count one received",
            String(row),
            (received) => received === "1",
          );
        }),
        {
          what: "the workspace's usage to count the webhook",
          within: "30 seconds",
          every: "1 second",
        },
      );
      yield* follow(page, "shop");

      // Its delivery, with the destination's host and nothing more of it.
      yield* page.says("Deliveries per hour", "30 seconds");
      const host = new URL(hook).host;
      yield* page.says(host);
      const seen = String(yield* page.evaluate("document.body.innerText"));
      expect(seen).not.toContain("/private/path");
      expect(seen).not.toContain("invoice.paid");

      // Suspended, with a reason: its webhooks are refused.
      yield* press(page, "Suspend");
      yield* page.says(`Suspend shop?`);
      yield* answer(page, "Chargeback dispute");
      yield* page.shows("[data-slot=suspended-banner]");
      expect((yield* post(address)).status).toBe(403);
      yield* dashboard.navigate(tenantScreen);
      yield* dashboard.says("This environment is suspended", "30 seconds");

      // Resumed: a webhook is accepted again, and the tenant is told nothing.
      yield* press(page, "Resume");
      yield* page.says("Resume shop?");
      yield* answer(page, "Dispute settled");
      yield* gone(page, "[data-slot=suspended-banner]");
      expect((yield* post(address)).status).toBe(200);
      yield* dashboard.navigate(tenantScreen);
      yield* dashboard.says("Deliveries per hour", "30 seconds");
      expect(
        String(yield* dashboard.evaluate("document.body.innerText")),
      ).not.toContain("This environment is suspended");

      // The tenant's account, disabled: their dashboard session ends.
      yield* page.click('a[href="/people"]');
      yield* submit(page, { q: tenant.email }, "[data-slot=search-form]");
      yield* page.says(tenant.email);
      yield* follow(page, tenant.email);
      yield* page.says("Sessions");
      yield* press(page, "Disable");
      yield* page.says(`Disable ${tenant.email}?`);
      yield* answer(page, "Suspected account takeover");
      yield* page.shows("[data-slot=disabled-banner]");
      yield* dashboard.navigate(tenantScreen);
      yield* dashboard.says("Sign in to Durablehooks", "30 seconds");

      // Enabled again.
      yield* press(page, "Enable");
      yield* page.says(`Enable ${tenant.email}?`);
      yield* answer(page, "Owner confirmed by phone");
      yield* gone(page, "[data-slot=disabled-banner]");

      // The log has each of these, with its reason.
      yield* page.click('a[href="/log"]');
      yield* page.says("Owner confirmed by phone");
      const log = String(yield* page.evaluate("document.body.innerText"));
      for (const words of [
        "Suspend an environment",
        "Chargeback dispute",
        "Resume an environment",
        "Dispute settled",
        "Disable an account",
        "Suspected account takeover",
        "Enable an account",
      ]) {
        expect(log).toContain(words);
      }

      // Deleted, once its slug is typed exactly.
      yield* page.navigate(`${hosted.adminUrl}/environments/${environment.id}`);
      yield* page.says("Deliveries per hour", "30 seconds");
      yield* press(page, "Delete");
      yield* page.says("Delete shop for good?");
      yield* page.fill(
        "[data-slot=reason-form] input[name=reason]",
        "Asked to by its owner",
      );
      yield* page.fill(
        "[data-slot=reason-form] input[name=confirmation]",
        environment.slug.slice(1),
      );
      expect(yield* canConfirm(page)).toBe(false);
      yield* page.fill(
        "[data-slot=reason-form] input[name=confirmation]",
        environment.slug,
      );
      yield* eventually(
        Effect.flatMap(canConfirm(page), (can) =>
          holds("the delete to be allowed", can, (value) => value),
        ),
        { what: "the delete to be allowed", within: "5 seconds" },
      );
      yield* page.click("[data-slot=reason-form] button[type=submit]");
      yield* page.says("In the order they joined", "30 seconds");
      expect(yield* page.address).toBe(`/workspaces/${workspace.id}`);
      const unknown = yield* eventually(
        Effect.flatMap(post(address), (answered) =>
          holds(
            "the address to be unknown",
            answered,
            (each) => each.status === 404,
          ),
        ),
        {
          what: "the deleted environment's address to be unknown",
          within: "30 seconds",
        },
      );
      expect(unknown.text).toContain("No environment has this address");
    }),
);

inChrome(
  "an operator pastes an ingest URL into the find, lands on the environment, narrows its deliveries to failed, and reads who suspended it and why",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      const tenant = yield* owner;
      const workspace = Schema.decodeUnknownSync(Created)(
        Http.json(
          yield* tenant.api("POST", "/v1/workspaces", {
            name: `Initech ${yield* Names.word(6)}`,
          }),
        ),
      );
      const environment = Schema.decodeUnknownSync(Owner.Environment)(
        Http.json(
          yield* tenant.api(
            "POST",
            `/v1/workspaces/${workspace.id}/environments`,
            { name: "billing" },
          ),
        ),
      );
      // One destination that takes what it is sent, one that never does.
      const good = yield* Names.receiver("books");
      const broken = yield* Names.receiver("ledger");
      yield* acme.script(broken, { status: 500, body: "down for good" });
      const dh = yield* tenant.cli({ environment });
      yield* dh.write(
        "durablehooks.config.ts",
        `export default ${JSON.stringify({
          destinations: {
            books: { url: acme.hook(good) },
            ledger: { url: acme.hook(broken) },
          },
          connections: [
            { source: "stripe", destination: "books" },
            { source: "stripe", destination: "ledger" },
          ],
        })};\n`,
      );
      expect((yield* dh.run("apply")).code).toBe(0);
      const address = tenant.ingest(environment);
      expect((yield* post(address)).status).toBe(200);
      yield* acme.received(good, { wait: 1, timeout: 30_000 });
      yield* acme.received(broken, {
        wait: attemptsUntilFailed,
        timeout: 30_000,
      });

      const page = yield* operatorPage(chromePath);
      const find = "[data-slot=find-form]";

      // A whole key, pasted by mistake: refused where it was typed, and
      // nothing is looked up or opened.
      yield* submit(
        page,
        { q: `dh_${yield* Names.word(12)}${yield* Names.word(12)}` },
        find,
      );
      yield* page.says("That looks like an API key. Nothing was looked up.");
      expect(yield* page.address).toBe("/");

      // The sender's ingest URL, from a support ticket, opens its environment.
      yield* submit(page, { q: `${address}/stripe` }, find);
      yield* page.says("Deliveries per hour", "30 seconds");
      yield* page.says("billing");
      expect(yield* page.address).toBe(`/environments/${environment.id}`);

      // Its deliveries, narrowed to the one that failed.
      yield* page.click(
        `[aria-label=State] a[href="/environments/${environment.id}?status=failed"]`,
      );
      const failedRows = yield* eventually(
        Effect.flatMap(
          page.evaluate(
            `[...document.querySelectorAll("#deliveries tbody tr")].map((row) => row.textContent)`,
          ),
          (rows) =>
            holds(
              "one failed delivery, and only it",
              rows as ReadonlyArray<string>,
              (each) =>
                Array.isArray(each) &&
                each.length === 1 &&
                String(each[0]).includes("Failed"),
            ),
        ),
        { what: "the deliveries narrowed to failed", within: "30 seconds" },
      );
      expect(failedRows[0]).toContain("500");
      expect(yield* page.address).toBe(
        `/environments/${environment.id}?status=failed`,
      );

      // Suspended: beside since when, who did it and why; and in its history.
      yield* press(page, "Suspend");
      yield* page.says("Suspend billing?");
      yield* answer(page, "Card declined three times");
      yield* page.shows("[data-slot=suspended-banner]");
      yield* page.says(
        `By ${operatorAddress}: Card declined three times`,
        "30 seconds",
      );
      const history = yield* page.shows("[data-slot=history]", "30 seconds");
      yield* eventually(
        Effect.flatMap(page.text("[data-slot=history]"), (text) =>
          holds(
            "the suspension in its history",
            text,
            (each) =>
              each.includes("Suspend an environment") &&
              each.includes("Card declined three times"),
          ),
        ),
        { what: "the suspension in its history", within: "30 seconds" },
      );
      expect(history).toContain("History");
      expect((yield* post(address)).status).toBe(403);
    }),
);

inChrome(
  "an operator reads the secrets key's fingerprint, re-encrypts every environment, and reads that nothing is left under another version",
  (chromePath) =>
    Effect.gen(function* () {
      const tenant = yield* owner;
      const workspace = Schema.decodeUnknownSync(Created)(
        Http.json(
          yield* tenant.api("POST", "/v1/workspaces", {
            name: `Umbrella ${yield* Names.word(6)}`,
          }),
        ),
      );
      const environment = Schema.decodeUnknownSync(Owner.Environment)(
        Http.json(
          yield* tenant.api(
            "POST",
            `/v1/workspaces/${workspace.id}/environments`,
            { name: "payments" },
          ),
        ),
      );
      // A secret of the tenant's, so the walk has one to look at.
      const acme = yield* Acme;
      const receiver = yield* Names.receiver("payments");
      const dh = yield* tenant.cli({ environment });
      yield* dh.write(
        "durablehooks.config.ts",
        `export default ${JSON.stringify({
          sources: { stripe: { verify: "stripe" } },
          destinations: { payments: { url: acme.hook(receiver) } },
          connections: [{ source: "stripe", destination: "payments" }],
        })};\n`,
      );
      const applied = yield* dh.run("apply");
      expect(applied.code, applied.stderr).toBe(0);
      expect(
        (yield* tenant.api(
          "PUT",
          `/v1/environments/${environment.id}/sources/stripe/secret`,
          { secret: `whsec_${yield* Names.word(24)}` },
        )).status,
      ).toBe(200);

      const page = yield* operatorPage(chromePath);
      yield* page.click('a[href="/secrets-key"]');
      yield* page.says("Keys in use", "30 seconds");
      yield* page.says(
        "Compare it with the one bun run bootstrap:key prints for the offline copy",
      );
      // The one version the stack runs with seals, shown by fingerprint.
      const fingerprint = yield* page.shows(
        "[data-slot=fingerprint]",
        "30 seconds",
      );
      expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
      expect(yield* page.text("[data-version]")).toContain("Seals");

      // Re-encrypting asks first, with what will and will not happen.
      yield* press(page, "Re-encrypt every environment");
      yield* page.says("Re-encrypt every environment's secrets?");
      yield* page.says("No secret changes");
      yield* answer(page, "Checking the rotation");

      // Every page asked, nothing was under another version.
      const outcome = yield* page.shows("[data-slot=outcome]", "60 seconds");
      expect(outcome).toContain(
        "Nothing was left to re-encrypt, nothing was unreadable, and every environment answered.",
      );
      yield* page.says("Every environment's secrets are under version 1");
      expect(yield* page.text("[data-slot=progress]")).toMatch(
        /environments asked/,
      );

      // The log keeps it, with the reason.
      yield* page.click('a[href="/log"]');
      yield* logRow(
        page,
        "Re-encrypt secrets under the sealing key",
        "Checking the rotation",
      );
    }),
);
