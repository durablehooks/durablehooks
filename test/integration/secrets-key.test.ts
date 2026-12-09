/**
 * Rotating the secrets key, through the stack, as far as the public API
 * reaches: the stack is deployed three times in this file, each with
 * another keyring given through `DURABLEHOOKS_SECRETS_KEYRING` (the
 * override a local stack takes, `SecretsKeyring.setting`), and each time a
 * webhook is sent in through ingest, verified, and delivered to a receiver
 * here signed with the destination's secret, both checked as a provider's
 * and a Standard Webhooks library would.
 *
 * 1. `1:sealing`: secrets set under key 1.
 * 2. `1:reading,2:sealing`: what was set under 1 still verifies and signs,
 *    the destination's secret reveals the same, and what is set now is
 *    sealed under 2 and works beside it.
 * 3. `2:sealing`: key 1 is no longer bound. Without re-encrypting, a source
 *    with a secret still under 1 cannot be checked (503, never a verdict),
 *    and what was set under 2 works. Setting the secrets anew, under 2,
 *    puts it right.
 *
 * Re-encrypting (the environment object's `resealSecrets`) and what the
 * object says it runs with (`secretsKeys`) have no public endpoint, so they
 * are not reached from here: the use case is `adapters/sqlite`'s
 * `Reseal.test.ts`, and the control plane's walk over them is
 * `admin-secrets-key.test.ts`.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import { createHmac } from "node:crypto";
import * as Test from "@alchemy.run/test/Bun";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Effect, Redacted, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Stack from "./Stack.ts";

// Sign-in off, as `bun run dev` runs it: any environment can be used.
process.env["DURABLEHOOKS_AUTH"] = "false";

/** The variable a local stack's keyring is given in. */
const keyringSetting = "DURABLEHOOKS_SECRETS_KEYRING";

// Put back when the file ends; changed below between deploys.
Stack.setting(keyringSetting, "1:sealing");

const { test, stack, redeploy } = Stack.make();
const { newEnvironment } = Stack;

const body = '{"id":"evt_rotation","type":"payment_intent.succeeded"}';

/** What the receiver here was sent. */
const arrived: Array<{
  readonly headers: Record<string, string>;
  readonly body: string;
}> = [];
let receiver: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  receiver = Bun.serve({
    port: 0,
    fetch: async (request) => {
      arrived.push({
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
      return new Response("thanks");
    },
  });
});

afterAllBun(() => receiver.stop(true));

/** Stripe's header for the body at now, signed as Stripe signs. */
const stripeSignature = (secret: string) =>
  Effect.map(DateTime.now, (now) => {
    const t = Math.floor(DateTime.toEpochMillis(now) / 1000);
    return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
  });

/** Whether a Stripe signature header verifies the body with `secret`. */
const stripeVerifies = (header: string | undefined, secret: string) => {
  const t = /t=(\d+)/.exec(header ?? "")?.[1] ?? "";
  return (header ?? "")
    .split(",")
    .filter((part) => part.startsWith("v1="))
    .includes(
      `v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`,
    );
};

/**
 * Whether a Standard Webhooks library would accept the arrival with this
 * secret: an HMAC-SHA256 of `<id>.<timestamp>.<body>` with the base64 after
 * `whsec_`, among the signatures in the header.
 */
const standardVerifies = (
  arrival: { readonly headers: Record<string, string>; readonly body: string },
  secret: string,
) => {
  const id = arrival.headers["webhook-id"] ?? "";
  const timestamp = arrival.headers["webhook-timestamp"] ?? "";
  const expected = `v1,${createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/, ""), "base64"),
  )
    .update(`${id}.${timestamp}.${arrival.body}`)
    .digest("base64")}`;
  return (arrival.headers["webhook-signature"] ?? "")
    .split(" ")
    .includes(expected);
};

const source = SourceName.make("stripe");
const app = DestinationName.make("app");

/** Deploys the stack again with another keyring. */
const withKeyring = (keyring: string) =>
  Effect.gen(function* () {
    // `Stack.setting` above puts the variable back when the file ends.
    process.env[keyringSetting] = keyring;
    yield* redeploy;
  });

test(
  "secrets set under one key verify and sign while the keyring moves to another",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const environmentId = yield* newEnvironment;
    const api = yield* Stack.client(apiUrl);
    yield* Test.getWhenReady(
      `${apiUrl}/v1/environments/${environmentId}/routing`,
    );
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        sources: { stripe: { verify: "stripe" } },
        destinations: { app: { url: `http://localhost:${receiver.port}/` } },
        connections: [{ source: "stripe", destination: "app" }],
      }),
    });

    const setSource = (secret: string, keepPreviousSeconds = 0) =>
      api.secrets.setSource({
        params: { environmentId, source },
        payload: { secret: Redacted.make(secret), keepPreviousSeconds },
      });
    const revealed = api.secrets
      .revealDestination({ params: { environmentId, destination: app } })
      .pipe(Effect.map((answer) => Redacted.value(answer.secret)));

    /** Sends a webhook signed with `secret`: ingest's status. */
    const send = (secret: string) =>
      Effect.gen(function* () {
        const response = yield* HttpClient.execute(
          HttpClientRequest.post(
            `${ingestUrl}/in/${environmentId}/stripe`,
          ).pipe(
            HttpClientRequest.setHeaders({
              "stripe-signature": yield* stripeSignature(secret),
            }),
            HttpClientRequest.bodyText(body, "application/json"),
          ),
        );
        return response.status;
      });

    /** Sends one, and waits for its delivery to arrive. */
    const delivered = (secret: string) =>
      Effect.gen(function* () {
        const before = arrived.length;
        expect(yield* send(secret)).toBe(200);
        return yield* Effect.suspend(() =>
          arrived.length > before
            ? Effect.succeed(arrived[arrived.length - 1]!)
            : Effect.fail("waiting"),
        ).pipe(
          Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 100 }),
          Effect.orDie,
        );
      });

    // 1. One key: what is set is sealed under it.
    const first = "whsec_rotation_first_secret_1111";
    yield* setSource(first);
    const destination = yield* revealed;
    const one = yield* delivered(first);
    expect(stripeVerifies(one.headers["stripe-signature"], first)).toBe(true);
    expect(standardVerifies(one, destination)).toBe(true);

    // 2. Key 2 seals, key 1 still reads.
    yield* withKeyring("1:reading,2:sealing");
    const two = yield* delivered(first);
    expect(stripeVerifies(two.headers["stripe-signature"], first)).toBe(true);
    expect(standardVerifies(two, destination)).toBe(true);
    expect(yield* revealed).toBe(destination);

    // Rolled now, so under key 2, with the old ones kept beside them.
    const second = "whsec_rotation_second_secret_2222";
    yield* setSource(second, 3600);
    const rolled = yield* api.secrets.rollDestination({
      params: { environmentId, destination: app },
      payload: { keepPreviousSeconds: 3600 },
    });
    const rolledDestination = Redacted.value(rolled.secret);
    const both = yield* delivered(second);
    expect(stripeVerifies(both.headers["stripe-signature"], second)).toBe(true);
    expect(standardVerifies(both, rolledDestination)).toBe(true);
    expect(standardVerifies(both, destination)).toBe(true);
    expect((yield* delivered(first)).headers["x-durablehooks-verified"]).toBe(
      "true",
    );

    // 3. Key 1 retired without re-encrypting: what is still under it
    // cannot be read, so the source cannot be checked, and is no verdict.
    yield* withKeyring("2:sealing");
    expect(yield* send(second)).toBe(503);

    // Set anew, everything is under key 2 alone, and works again.
    const third = "whsec_rotation_third_secret_3333";
    yield* setSource(third);
    const fresh = yield* api.secrets.rollDestination({
      params: { environmentId, destination: app },
      payload: { keepPreviousSeconds: 0 },
    });
    const three = yield* delivered(third);
    expect(stripeVerifies(three.headers["stripe-signature"], third)).toBe(true);
    expect(standardVerifies(three, Redacted.value(fresh.secret))).toBe(true);
    expect(standardVerifies(three, rolledDestination)).toBe(false);
  }),
  { timeout: 300_000 },
);
