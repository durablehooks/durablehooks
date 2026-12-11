/**
 * A workspace's plan held through the whole stack (docs/billing.md):
 * webhooks in at ingest, counted on the `billable` meter in the object,
 * reported on the usage queue, recorded in the ledger by the meter Worker,
 * which sums the workspace's month, reads its plan (Free: no row), works
 * out its terms and tells each environment with its settle; then ingest
 * refuses the workspace's webhooks with 429 and `Retry-After`, until the
 * month ends. A test event still goes through, and another workspace of
 * the same person, which counted little, is not refused.
 *
 * Sign-in on and billing on (`DURABLEHOOKS_BILLING`), with Free's
 * allowance made 5 (`DURABLEHOOKS_FREE_ALLOWANCE`, a local stack's only),
 * so 110% of it is the sixth billable delivery. Reports go every second
 * (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`). Every other file has billing off,
 * the default, and nothing is ever refused there: `usage.test.ts` sends
 * webhooks past this allowance and the plan's own.
 */
import * as Test from "@alchemy.run/test/Bun";
import { expect } from "bun:test";
import { Api } from "@durablehooks/api/Api";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Stack from "./Stack.ts";

const owner = `billing-${crypto.randomUUID().slice(0, 8)}@example.test`;

process.env["DURABLEHOOKS_AUTH"] = "true";
Stack.setting("DURABLEHOOKS_SIGNUP_ALLOWLIST", owner);
Stack.setting("DURABLEHOOKS_BILLING", "true");
Stack.setting("DURABLEHOOKS_FREE_ALLOWANCE", "5");
// Reports within a second of a count, so the meter decides within seconds.
Stack.setting("DURABLEHOOKS_USAGE_FLUSH_SECONDS", "1");

const { test, stack } = Stack.make();

const password = "correct horse battery staple";
const timeout = { timeout: 180_000 };

/** Free's allowance on this stack, and the count it is refused from. */
const allowance = 5;
const refusedFrom = Math.ceil(allowance * 1.1);

const SignedIn = Schema.Struct({ token: Schema.String });

/** The owner, signed up and in: the API, as `dh` calls it. */
const signedIn = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
  const post = (path: string, json: object) =>
    Effect.promise(async () => {
      const response = await fetch(`${apiUrl}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: apiUrl },
        body: JSON.stringify(json),
      });
      return {
        status: response.status,
        body: (await response.json()) as unknown,
      };
    });
  const signUp = yield* post("/api/auth/sign-up/email", {
    name: "billing",
    email: owner,
    password,
  });
  expect(signUp.status).toBe(200);
  const signIn = yield* post("/api/auth/sign-in/email", {
    email: owner,
    password,
  });
  const { token } = yield* Schema.decodeUnknownEffect(SignedIn)(
    signIn.body,
  ).pipe(Effect.orDie);
  return yield* HttpApiClient.make(Api, {
    baseUrl: apiUrl,
    transformClient: HttpClient.mapRequest(
      HttpClientRequest.bearerToken(token),
    ),
  });
});

/** A webhook to an environment's address, as a sender posts it. */
const webhook = (slug: string) =>
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    return yield* Effect.promise(async () => {
      const response = await fetch(`${ingestUrl}/in/${slug}/stripe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"type":"invoice.paid"}',
      });
      return {
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
        body: (await response.json()) as Record<string, unknown>,
      };
    });
  });

test(
  "a Free workspace past 110% of its allowance is refused at ingest until the month ends; a test event still goes through",
  Effect.gen(function* () {
    const api = yield* signedIn;
    const workspace = yield* api.workspaces.create({
      payload: { name: "Busy Ltd" },
    });
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    // A second Free workspace of the same person, which counts little.
    const quiet = yield* api.workspaces.create({
      payload: { name: "Quiet Ltd" },
    });
    const quietEnvironment = yield* api.environments.create({
      params: { workspaceId: quiet.id },
      payload: { name: "production" },
    });

    // Routed nowhere, each webhook is one billable delivery: up to 110%
    // nothing is refused, since nothing past it has been counted.
    for (let n = 0; n < refusedFrom; n++) {
      expect((yield* webhook(environment.slug)).status).toBe(200);
    }
    // Once the meter has recorded them and told the environment, ingest
    // refuses. Until then each webhook is taken and counted, which only
    // takes the workspace further past.
    const refused = yield* webhook(environment.slug).pipe(
      Effect.flatMap((sent) =>
        sent.status === 429
          ? Effect.succeed(sent)
          : sent.status === 200
            ? Effect.fail("not refused yet")
            : Effect.die(`ingest answered ${sent.status}`),
      ),
      Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 160 }),
    );

    expect(refused.status).toBe(429);
    expect(String(refused.body["error"])).toStartWith("Allowance reached");
    // Until the month ends, said at most a day ahead, so the sender
    // retries.
    const wait = Number(refused.retryAfter);
    expect(Number.isInteger(wait)).toBe(true);
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(86_400);

    // Refused again: a refused webhook counts nothing, so cannot lift it.
    expect((yield* webhook(environment.slug)).status).toBe(429);

    // A test event is never refused for the allowance.
    const tested = yield* api.sources.test({
      params: {
        environmentId: environment.id,
        source: SourceName.make("stripe"),
      },
      payload: { body: '{"type":"invoice.paid"}' },
    });
    expect(tested.held).toBe(false);

    // The other workspace has its own allowance.
    expect((yield* webhook(quietEnvironment.slug)).status).toBe(200);
  }),
  timeout,
);
