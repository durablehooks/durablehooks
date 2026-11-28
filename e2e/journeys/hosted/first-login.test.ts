/**
 * An owner with a deployment signs in for the first time.
 *
 * As documented (README, "Against a deployed stack"; docs/definition.md,
 * "First login"): `dh login` prints an address with a code, the person
 * creates their account on that page and approves, and the first login
 * creates a workspace, Personal, with an environment, production, and
 * selects it. After that, commands need no flags. It says where to send
 * webhooks, host and all (docs/definition.md, "Worker addresses").
 *
 * The person at the page is the fast browser here; `sign-in-page.test.ts`
 * does the same in Chrome.
 */
import { expect } from "bun:test";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Browser from "../../support/Browser.ts";
import * as Dh from "../../support/Dh.ts";
import { journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import { Accounts } from "../../support/World.ts";

const password = "correct horse battery staple";

const Accepted = Schema.fromJsonString(
  Schema.Struct({ id: Schema.String, deliveries: Schema.Array(Schema.String) }),
);

journey(
  "an owner signs in with dh login for the first time, and webhooks reach the environment it made",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const acme = yield* Acme;
    const email = yield* (yield* Accounts).next;
    const dh = yield* Dh.make({ local: yield* OpenStack });

    // The terminal gives an address with the code in it.
    const login = yield* dh.start(
      "--api-url",
      hosted.apiUrl,
      "login",
      "--no-browser",
    );
    const [, printed = "", userCode = ""] = yield* login.line(
      /(\S+\/device\?user_code=([A-Z0-9]+))/,
      "30 seconds",
    );
    expect(printed).toBe(`${hosted.apiUrl}/device?user_code=${userCode}`);

    // The person creates their account there, and approves the code.
    const browser = yield* Browser.make(hosted.apiUrl);
    const signedUp = yield* browser.signUp({ name: "Owner", email, password });
    expect(signedUp.status).toBe(200);
    const claimed = yield* browser.claim(userCode);
    expect(claimed).toMatchObject({
      status: 200,
      body: { status: "pending", client_id: "durablehooks-cli" },
    });
    expect((yield* browser.approve(userCode)).status).toBe(200);

    // The CLI says who signed in, and what it made.
    expect(yield* login.finished).toBe(0);
    const said = yield* login.outputOf("stdout");
    expect(said).toContain(`Signed in to ${hosted.apiUrl} as ${email}.`);
    expect(said).toContain(
      "Created the workspace Personal and its environment production.",
    );
    const sendTo = /send to\s+(\S*\/in\/[^/\s]+)\/<source>/.exec(said)?.[1];
    expect(sendTo?.slice(0, hosted.ingestUrl.length)).toBe(hosted.ingestUrl);
    expect(sendTo?.slice(hosted.ingestUrl.length)).toMatch(/^\/in\/[a-z0-9]+$/);

    // A provider sends to the address it printed, on the ingest Worker.
    const emitted = yield* acme.emitStripe({ to: `${sendTo}/stripe` });
    const [answer] = emitted.answers;
    expect(answer).toMatchObject({ status: 200 });
    const accepted = yield* Schema.decodeUnknownEffect(Accepted)(
      answer !== undefined && "body" in answer ? answer.body : "",
    );

    // A plain command, with no flags, shows it.
    const listed = yield* dh.run("requests", "list");
    expect(listed.code).toBe(0);
    expect(listed.stdout).toContain(accepted.id);
    expect(listed.stdout).toContain("/stripe");
  }),
  { timeout: 120_000 },
);
