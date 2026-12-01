/**
 * A developer turns on verification for their Stripe source and sees what
 * it does: `dh apply` warns that the source has no secret, `dh secrets
 * set` takes one from a variable, a webhook signed with it is verified and
 * delivered, and one signed with another secret is held, which `dh send`,
 * `dh requests list` and `dh tail` each say, with why.
 *
 * The documented promises (docs/signatures.md, "What a person does"):
 * - `dh apply` warns on stderr of a source that verifies and has no
 *   secret, with the command that sets one.
 * - `dh secrets set <source> --from-env NAME` sets it, never from an
 *   argument, and says what the source now verifies with.
 * - `dh send` says `verified (stripe)` of a verified webhook; of a held one,
 *   that ingest answered 401, held as which request, the reason, and the
 *   preset's hint, and exits 1.
 * - `dh requests list --verification failed` lists only the failed ones,
 *   marked `held`.
 * - `dh tail` marks a held webhook `held:` and says why, from the change.
 * - A verified webhook arrives at the app as a real handler would check
 *   it: with a Stripe signature made when it was delivered, which Stripe's
 *   check accepts with the secret the app already has, and with ours,
 *   which a Standard Webhooks check accepts with the destination's secret
 *   from `dh secrets reveal`; and marked `x-durablehooks-verified: true`.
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
const otherSecret = "whsec_someone_elses_secret_1b7d";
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
  "a Stripe source that verifies: warned of, given its secret, a signed webhook verified and a forged one held",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("app");
    const dh = yield* Dh.make({
      local: open,
      environment,
      env: { STRIPE_WEBHOOK_SECRET: secret },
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
      "stripe verifies as stripe and has no secret: every webhook from it will be held.\n  dh secrets set stripe\n",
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
    expect(set.stdout).toBe(
      "Set. stripe now verifies with the secret ending 9f2c.\n",
    );
    expect(`${set.stdout}${set.stderr}`).not.toContain(secret);

    const tail = yield* dh.start("tail");
    yield* tail.line(/^Watching .+ Press Ctrl-C to stop\.$/, "15 seconds");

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
      /^Received as (req_\w+), verified \(stripe\), with 1 delivery:$/m.exec(
        verified.stdout,
      ) ?? [];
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
      stripeSignature(otherSecret),
    );
    expect(forged.code).toBe(1);
    const [, heldId = ""] =
      /^Ingest answered 401: held as (req_\w+)$/m.exec(forged.stderr) ?? [];
    expect(heldId).not.toBe("");
    expect(forged.stderr).toContain(
      "  x  No signature matched the secret ending 9f2c.\n     Each Stripe endpoint has its own secret",
    );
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
  }),
  { timeout: 90_000 },
);
