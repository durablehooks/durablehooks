/**
 * Stripe rolls a source's signing secret, and keeps the old one working
 * for a while, as it lets a person do. The developer rolls it here too,
 * keeping the old one, and webhooks keep being verified throughout: before
 * the roll with the old secret, during the overlap with either, and once
 * the overlap is ended, with the new one alone.
 *
 * The documented promises (docs/cli, "Secrets"; docs/verifying-signatures):
 * `dh secrets roll <source> --keep 1h` takes the new secret (never as an
 * argument: here from the variable `--from-env` names), says it by its
 * last four, and says the old one is kept, by its last four, until when;
 * while it is kept a webhook signed with either is verified and delivered.
 * Without `--keep`, `set` leaves the secret it is given the only one:
 * every older one stops being accepted at once, the one `--keep` kept
 * included. So the overlap is ended here by setting the new secret again,
 * as a person ends one early, and not by waiting an hour: a webhook signed
 * with the old secret is then held, answered 401, and never delivered.
 *
 * Proven elsewhere: the overlap running out on its own, a millisecond
 * before its end and at it, and at most three secrets at once, against
 * the clock (`adapters/sqlite/test/Secrets.test.ts`); the dashboard's
 * **Roll secret** on a source's screen, with its "Keep old secret"
 * choices (`apps/web/test/app/SignatureScreens.test.ts`, the secret
 * section), whose call is the one `dh` makes, on the object
 * (`apps/environment/test/Secrets.test.ts`, a secret rolled with an
 * overlap; `Verifying.test.ts`, the previous one verifying while it is
 * kept).
 *
 * The webhooks are signed here, with this file's own code, as Stripe signs
 * them: `t=<seconds>,v1=<hex HMAC of "<seconds>.<body>">`.
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { Effect, Schema } from "effect";
import { Acme } from "../../support/Acme.ts";
import * as Dh from "../../support/Dh.ts";
import * as Http from "../../support/Http.ts";
import { journey } from "../../support/Journey.ts";
import { OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";

/** The part of a webhook's body this file looks at, as it arrived. */
const Event = Schema.fromJsonString(Schema.Struct({ id: Schema.String }));

const oldSecret = "whsec_the_secret_stripe_rolled_a41c";
const newSecret = "whsec_the_secret_stripe_rolled_to_7e05";

/** Stripe's header for `body`, signed now with `key`. */
const stripeSignature = (key: string, body: string) => {
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", key).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
};

journey(
  "a Stripe source's secret rolled with the old one kept: webhooks signed with the old one verified before and during the overlap, with the new one during and after, and the old one held once the overlap is ended",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const acme = yield* Acme;
    const environment = yield* Names.environment;
    const receiver = yield* Names.receiver("app");
    const dh = yield* Dh.make({
      local: open,
      environment,
      env: { OLD_SECRET: oldSecret, NEW_SECRET: newSecret },
    });
    yield* dh.write(
      "durablehooks.config.ts",
      `export default ${JSON.stringify({
        sources: { stripe: { verify: "stripe" } },
        destinations: { app: { url: acme.hook(receiver) } },
        connections: [{ source: "stripe", destination: "app" }],
      })};\n`,
    );
    expect((yield* dh.run("apply")).code).toBe(0);
    expect(
      (yield* dh.run("secrets", "set", "stripe", "--from-env", "OLD_SECRET"))
        .stdout,
    ).toBe("Set stripe's secret, ending a41c\n");

    /** Sends a webhook signed with `key`, and says what ingest answered. */
    let sent = 0;
    const signedWith = (key: string) =>
      Effect.gen(function* () {
        sent += 1;
        const event = { id: `evt_${sent}`, type: "invoice.paid" };
        // Sent as JSON, which is the text signed.
        const answer = yield* Http.send(
          "POST",
          `${open.ingestUrl}/in/${environment}/stripe`,
          {
            json: event,
            headers: {
              "stripe-signature": stripeSignature(key, JSON.stringify(event)),
            },
          },
        );
        return answer.status;
      });

    // 1. Before the roll: the old secret verifies.
    expect(yield* signedWith(oldSecret)).toBe(200);

    // 2. Rolled, the old one kept for an hour: either verifies.
    const rolled = yield* dh.run(
      "secrets",
      "roll",
      "stripe",
      "--from-env",
      "NEW_SECRET",
      "--keep",
      "1h",
    );
    expect(rolled.code).toBe(0);
    expect(rolled.stdout).toMatch(
      /^Set stripe's secret, ending 7e05\nKept the one ending a41c until \S+\n$/,
    );
    expect(`${rolled.stdout}${rolled.stderr}`).not.toContain(newSecret);
    expect(yield* signedWith(oldSecret)).toBe(200);
    expect(yield* signedWith(newSecret)).toBe(200);

    // 3. The overlap ended: the new secret set again with nothing kept.
    // The new one still verifies; the old one is held.
    const ended = yield* dh.run(
      "secrets",
      "set",
      "stripe",
      "--from-env",
      "NEW_SECRET",
    );
    expect(ended.stdout).toBe("Set stripe's secret, ending 7e05\n");
    expect(yield* signedWith(newSecret)).toBe(200);
    expect(yield* signedWith(oldSecret)).toBe(401);

    // Every verified one reached the app, and the held one did not.
    const received = yield* acme.received(receiver, {
      wait: 4,
      timeout: 30_000,
    });
    expect(received.count).toBe(4);
    const ids = yield* Effect.forEach(received.requests, (request) =>
      Effect.map(
        Schema.decodeUnknownEffect(Event)(
          Buffer.from(request.bodyBase64, "base64").toString(),
        ),
        (event) => event.id,
      ),
    );
    expect([...ids].sort()).toEqual(["evt_1", "evt_2", "evt_3", "evt_4"]);
  }),
  { timeout: 60_000 },
);
