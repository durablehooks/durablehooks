/**
 * A developer whose Stripe secret was wrong puts it right and gets the
 * webhooks it held, then tries events of their own with `dh trigger`.
 *
 * The documented promises (docs/signatures.md, "What a person does"):
 * - A webhook signed with the right secret, while the source has a wrong
 *   one, is held: `dh send` says ingest answered 401 and names
 *   `dh requests verify` to check it again.
 * - Once the secret is right, `dh requests verify --failed` checks every
 *   held one again and says so in one line ("Checked 1 again: 1 verified
 *   and delivered."), and what arrives at the app verifies as Stripe's
 *   own check does, with the secret it has.
 * - `dh trigger stripe --list` lists Stripe's events with what each is.
 * - `dh trigger stripe payment_intent.succeeded` is received verified and
 *   delivered, and arrives as a Stripe test-mode event, signed for the
 *   source's secret.
 * - `dh trigger stripe invoice.paid --fault tampered` is held, says why,
 *   and exits 0: the failure is what was asked for. The request is shown
 *   as a test.
 *
 * The first webhook is signed here, as Stripe signs. The checks at the app
 * are Acme's (`e2e/acme/Providers.ts`).
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { Effect } from "effect";
import { verifyStripe } from "../../acme/Providers.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

const secret = "whsec_journey_right_secret_4e1a";
const wrongSecret = "whsec_journey_wrong_secret_0b3d";
const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Stripe's header for the body, signed now with `key`. */
const stripeSignature = (key: string) => {
  const t = nowSeconds();
  const v1 = createHmac("sha256", key).update(`${t}.${body}`).digest("hex");
  return `stripe-signature: t=${t},v1=${v1}`;
};

journey(
  "a webhook held for a wrong secret is checked again once it is right and delivered; dh trigger sends Stripe's events, and a fault",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("app");
    const dh = yield* Dh.make({
      local: open,
      environment,
      env: { RIGHT_SECRET: secret, WRONG_SECRET: wrongSecret },
    });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        sources: { stripe: { verify: "stripe" } },
        destinations: { app: { url: acme.hook(receiver) } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    const event = yield* dh.write("event.json", body);
    expect((yield* dh.run("apply")).code).toBe(0);
    expect(
      (yield* dh.run("secrets", "set", "stripe", "--from-env", "WRONG_SECRET"))
        .code,
    ).toBe(0);

    // Signed with the right secret, while the source has the wrong one.
    const sent = yield* dh.run(
      "send",
      "stripe",
      "-d",
      `@${event}`,
      "-H",
      stripeSignature(secret),
    );
    expect(sent.code).toBe(1);
    const [, heldId = ""] =
      /^Ingest answered 401: held as (req_\w+)$/m.exec(sent.stderr) ?? [];
    expect(heldId).not.toBe("");
    expect(sent.stderr).toContain(`\`dh requests verify ${heldId}\``);

    // The secret put right, every held one checked again.
    expect(
      (yield* dh.run("secrets", "set", "stripe", "--from-env", "RIGHT_SECRET"))
        .code,
    ).toBe(0);
    const checked = yield* dh.run("requests", "verify", "--failed");
    expect(checked.code).toBe(0);
    expect(checked.stdout).toBe("Checked 1 again: 1 verified and delivered.\n");
    const first = yield* acme.received(receiver, {
      wait: 1,
      timeout: 30_000,
    });
    expect(first.count).toBe(1);
    const [arrival] = first.requests;
    expect(
      verifyStripe(
        arrival?.headers["stripe-signature"],
        new Uint8Array(Buffer.from(arrival?.bodyBase64 ?? "", "base64")),
        secret,
        nowSeconds(),
      ),
    ).toBe("ok");
    expect(arrival?.headers["x-durablehooks-verified"]).toBe("true");

    // Stripe's events, listed.
    const listed = yield* dh.run("trigger", "stripe", "--list");
    expect(listed.code).toBe(0);
    expect(listed.stdout).toMatch(
      /^payment_intent\.succeeded +A payment of \$20\.00 succeeded$/m,
    );
    expect(listed.stdout).toMatch(/^invoice\.paid +/m);

    // One sent: verified, delivered, as a Stripe test-mode event.
    const triggered = yield* dh.run(
      "trigger",
      "stripe",
      "payment_intent.succeeded",
    );
    expect(triggered.code).toBe(0);
    const [, triggeredId = ""] =
      /^Received as (req_\w+), verified \(stripe\), with 1 delivery:$/m.exec(
        triggered.stdout,
      ) ?? [];
    expect(triggeredId).not.toBe("");
    const second = yield* acme.received(receiver, {
      wait: 2,
      timeout: 30_000,
    });
    const [, fixture] = second.requests;
    const fixtureBody = new Uint8Array(
      Buffer.from(fixture?.bodyBase64 ?? "", "base64"),
    );
    const parsed = JSON.parse(new TextDecoder().decode(fixtureBody)) as {
      readonly type: string;
      readonly livemode: boolean;
    };
    expect(parsed).toMatchObject({
      type: "payment_intent.succeeded",
      livemode: false,
    });
    expect(
      verifyStripe(
        fixture?.headers["stripe-signature"],
        fixtureBody,
        secret,
        nowSeconds(),
      ),
    ).toBe("ok");

    // One made to fail: held, and why; what was asked for, so exit 0.
    const tampered = yield* dh.run(
      "trigger",
      "stripe",
      "invoice.paid",
      "--fault",
      "tampered",
    );
    expect(tampered.code).toBe(0);
    const [, tamperedId = ""] =
      /^Received as (req_\w+), held, not delivered:$/m.exec(tampered.stdout) ??
      [];
    expect(tamperedId).not.toBe("");
    expect(tampered.stdout).toContain(
      "  x  No signature matched the secret ending 4e1a.",
    );
    expect(tampered.stdout).toContain(
      "It was sent with --fault tampered, so this is the failure that was asked for.",
    );
    const shown = yield* dh.run("requests", "get", tamperedId);
    expect(shown.stdout.split("\n")[0]).toMatch(/ {2}test {2}held$/);
  }),
  { timeout: 90_000 },
);
