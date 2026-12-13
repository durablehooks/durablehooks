/**
 * A developer turns on verification for their Stripe source and sees what
 * it does: `dh apply` warns that the source has no secret, `dh secrets
 * set` takes one from a variable, a webhook signed with it is verified and
 * delivered, and one signed with another secret is held, which `dh send`,
 * `dh requests list` and `dh tail` each say, with why. The other secret
 * turns out to be the endpoint's own: they set it, check the held webhook
 * again and get it, then try events of their own with `dh trigger`.
 *
 * The documented promises (docs/signatures.md, "What a person does"):
 * - `dh apply` warns on stderr of a source that verifies and has no
 *   secret, with the command that sets one.
 * - `dh secrets set <source> --from-env NAME` sets it, never from an
 *   argument, and says what the source now verifies with, never the
 *   secret.
 * - `dh send` says `verified (stripe)` of a verified webhook; of a held one,
 *   that ingest answered 401, held as which request, the reason, the
 *   preset's hint and `dh requests verify` to check it again, and exits 1.
 * - `dh requests list --verification failed` lists only the failed ones,
 *   marked `held`.
 * - `dh tail` marks a held webhook `held:` and says why, from the change.
 * - A verified webhook arrives at the app as a real handler would check
 *   it: with a Stripe signature made when it was delivered, which Stripe's
 *   check accepts with the secret the app already has, and with ours,
 *   which a Standard Webhooks check accepts with the destination's secret
 *   from `dh secrets reveal`; and marked `x-durablehooks-verified: true`.
 * - Once the secret is right, `dh requests verify --failed` checks every
 *   held one again and says what it queued ("Checked 1 again: 1 verified
 *   and queued"), and what arrives verifies with the secret the app has.
 * - `dh trigger stripe --list` lists Stripe's events with what each is.
 * - `dh trigger stripe payment_intent.succeeded` is received verified and
 *   delivered, and arrives as a Stripe test-mode event, signed for the
 *   source's secret.
 * - `dh trigger stripe invoice.paid --fault tampered` is held, says why,
 *   and exits 0: the failure is what was asked for. The request is shown
 *   as a test.
 *
 * The webhooks are signed here, with this file's own code, as Stripe signs
 * them: `t=<seconds>,v1=<hex HMAC of "<seconds>.<body>">`. The checks at
 * the app are Acme's (`e2e/acme/Providers.ts`), written from the
 * libraries' documented behaviour.
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { Effect } from "effect";
import { verifyStandardWebhooks, verifyStripe } from "../../acme/Providers.ts";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

const secret = "whsec_journey_signing_secret_9f2c";
const endpointSecret = "whsec_the_endpoints_own_secret_1b7d";
const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';

const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Stripe's header for the body, signed with `key` `ageSeconds` ago, and
 * when that was.
 */
const stripeSigned = (key: string, ageSeconds = 0) => {
  const t = nowSeconds() - ageSeconds;
  const v1 = createHmac("sha256", key).update(`${t}.${body}`).digest("hex");
  return { header: `stripe-signature: t=${t},v1=${v1}`, t };
};

/** Stripe's header for the body, signed now with `key`. */
const stripeSignature = (key: string) => stripeSigned(key).header;

journey(
  "a Stripe source that verifies: warned of, given its secret, a signed webhook verified and another held; the secret put right, the held one checked again and delivered; dh trigger sends Stripe's events, and a fault",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("app");
    const dh = yield* Dh.make({
      local: open,
      environment,
      env: {
        STRIPE_WEBHOOK_SECRET: secret,
        ENDPOINT_SECRET: endpointSecret,
      },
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

    // Applied, and warned of on stderr: it has no secret yet.
    const applied = yield* dh.run("apply");
    expect(applied.code).toBe(0);
    expect(applied.stderr).toContain(
      "Warning: stripe has no secret; its webhooks will be held. Set one: dh secrets set stripe\n",
    );
    expect(applied.stdout).toContain("Sources\n  stripe  verifies as stripe");

    // The secret, from a variable.
    const set = yield* dh.run(
      "secrets",
      "set",
      "stripe",
      "--from-env",
      "STRIPE_WEBHOOK_SECRET",
    );
    expect(set.code).toBe(0);
    expect(set.stdout).toBe("Set stripe's secret, ending 9f2c\n");
    expect(`${set.stdout}${set.stderr}`).not.toContain(secret);

    const tail = yield* dh.start("tail");
    yield* tail.line(/^Watching .+ Ctrl-C to stop\.$/, "15 seconds");

    // Signed with the secret two minutes ago: verified, and delivered.
    const signed = stripeSigned(secret, 120);
    const verified = yield* dh.run(
      "send",
      "stripe",
      "-d",
      `@${event}`,
      "-H",
      signed.header,
    );
    expect(verified.code).toBe(0);
    const [, verifiedId = ""] =
      /^Received {4}(req_\w+) {2}verified \(stripe\)$/m.exec(verified.stdout) ??
      [];
    expect(verifiedId).not.toBe("");
    const arrived = yield* acme.received(receiver, {
      wait: 1,
      timeout: 30_000,
    });
    expect(arrived.count).toBe(1);
    // As the app checks it: Stripe's signature made fresh when it was
    // delivered, for the secret it already has; ours, for the
    // destination's; and the verdict.
    const [request] = arrived.requests;
    const delivered = new Uint8Array(
      Buffer.from(request?.bodyBase64 ?? "", "base64"),
    );
    const headers = request?.headers ?? {};
    expect(
      verifyStripe(
        headers["stripe-signature"],
        delivered,
        secret,
        nowSeconds(),
      ),
    ).toBe("ok");
    const freshT = Number(
      /t=(\d+)/.exec(headers["stripe-signature"] ?? "")?.[1],
    );
    expect(freshT).toBeGreaterThanOrEqual(signed.t + 120);
    const revealed = yield* dh.run("secrets", "reveal", "--destination", "app");
    expect(revealed.code).toBe(0);
    expect(
      verifyStandardWebhooks(
        headers,
        delivered,
        revealed.stdout.trim(),
        nowSeconds(),
      ),
    ).toBe("ok");
    expect(headers["x-durablehooks-verified"]).toBe("true");

    // Signed with another secret: held, and said why, with Stripe's hint.
    const forged = yield* dh.run(
      "send",
      "stripe",
      "-d",
      `@${event}`,
      "-H",
      stripeSignature(endpointSecret),
    );
    expect(forged.code).toBe(1);
    const [, heldId = ""] =
      /^Held {8}(req_\w+) \(401\)$/m.exec(forged.stderr) ?? [];
    expect(heldId).not.toBe("");
    expect(forged.stderr).toContain(
      "Reason      No signature matched the secret ending 9f2c.\n            Each Stripe endpoint has its own secret",
    );
    expect(forged.stderr).toContain(`dh requests verify ${heldId}`);
    expect(forged.stdout).toBe("");

    // Listed among the failed, and only it.
    const failed = yield* dh.run(
      "requests",
      "list",
      "--verification",
      "failed",
    );
    expect(failed.code).toBe(0);
    expect(failed.stdout).toMatch(new RegExp(`^${heldId}  .+  held$`, "m"));
    expect(failed.stdout).not.toContain(verifiedId);

    // Tail said each as it came, the held one with its reason.
    yield* tail.line(
      new RegExp(`-->  ${verifiedId}  POST +/stripe  .+  verified$`),
      "15 seconds",
    );
    yield* tail.line(
      new RegExp(
        `-->  ${heldId}  POST +/stripe  .+  held: No signature matched the secret ending 9f2c\\.`,
      ),
      "15 seconds",
    );
    // The held one was given no delivery.
    const owed = yield* dh.run("requests", "deliveries", heldId);
    expect(owed.stdout).toContain("No deliveries");

    // The endpoint's own secret was the other one: put right, and every
    // held webhook checked again.
    const reset = yield* dh.run(
      "secrets",
      "set",
      "stripe",
      "--from-env",
      "ENDPOINT_SECRET",
    );
    expect(reset.code).toBe(0);
    expect(`${reset.stdout}${reset.stderr}`).not.toContain(endpointSecret);
    const checked = yield* dh.run("requests", "verify", "--failed");
    expect(checked.code).toBe(0);
    expect(checked.stdout).toBe(
      "Checked 1 again: 1 verified and queued\n1 delivery queued. Responses: dh deliveries list\n",
    );
    const released = yield* acme.received(receiver, {
      wait: 2,
      timeout: 30_000,
    });
    expect(released.count).toBe(2);
    const [, again] = released.requests;
    expect(again?.headers["x-durablehooks-request-id"]).toBe(heldId);
    expect(
      verifyStripe(
        again?.headers["stripe-signature"],
        new Uint8Array(Buffer.from(again?.bodyBase64 ?? "", "base64")),
        endpointSecret,
        nowSeconds(),
      ),
    ).toBe("ok");
    expect(again?.headers["x-durablehooks-verified"]).toBe("true");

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
      /^Received {4}(req_\w+) {2}verified \(stripe\)$/m.exec(
        triggered.stdout,
      ) ?? [];
    expect(triggeredId).not.toBe("");
    const third = yield* acme.received(receiver, {
      wait: 3,
      timeout: 30_000,
    });
    const [, , fixture] = third.requests;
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
        endpointSecret,
        nowSeconds(),
      ),
    ).toBe("ok");

    // One made to fail: held, and why; what was asked for, so exit 0.
    const completed = yield* dh.run(
      "trigger",
      "stripe",
      "invoice.paid",
      "--wait",
      "--json",
    );
    expect(completed.code).toBe(0);
    expect(completed.stdout).toContain('"delivered"');
    expect(completed.stdout).not.toContain("whsec_");

    const tampered = yield* dh.run(
      "trigger",
      "stripe",
      "invoice.paid",
      "--fault",
      "tampered",
    );
    expect(tampered.code).toBe(0);
    const [, tamperedId = ""] =
      /^Received {4}(req_\w+) {2}held$/m.exec(tampered.stdout) ?? [];
    expect(tamperedId).not.toBe("");
    expect(tampered.stdout).toContain(
      "Reason      No signature matched the secret ending 1b7d.",
    );
    expect(tampered.stdout).toContain("Fault       tampered (as asked)");
    const shown = yield* dh.run("requests", "get", tamperedId);
    expect(shown.stdout.split("\n")[0]).toMatch(/ {2}test {2}held$/);
  }),
  { timeout: 120_000 },
);
