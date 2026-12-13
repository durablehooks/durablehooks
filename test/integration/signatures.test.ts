/**
 * An environment's secrets, and verifying, where only the whole stack
 * shows it: the API Worker, the environment object, its SQLite, and the
 * secrets key the stack makes in the simulator and binds to the
 * environment Worker alone. Sign-in is off here; who may reach these
 * endpoints is `hosted.test.ts`'s.
 *
 * A secret with space around it, or a previous one kept past seven days,
 * is refused by the API without quoting it. Two first reveals of a
 * destination's secret at once give one secret (calls interleave only in
 * workerd), and every answer under a secret's path is `no-store`. One
 * environment's secrets are not another's.
 *
 * Then verifying, in through ingest and read back through the API's
 * client: a webhook held for a forged signature is answered 401 with a
 * fixed message and no reason, and its reason is read through the API.
 * Routing whose `verify` no preset has, or with a key misspelt, is refused
 * naming the source, and a secret a source's scheme cannot use is refused
 * when it is set, without saying what it was.
 *
 * What the object decides of all this (secrets set, listed, rolled and
 * removed; each verdict, report mode, a previous secret; the sources'
 * overview; checking held webhooks again; their timelines; test events)
 * is `apps/environment/test/` (`Secrets.test.ts`, `Verifying.test.ts`,
 * `CheckingAgain.test.ts`, `TestEvents.test.ts`), on the object itself.
 * That a paused environment refuses before it checks is
 * `apps/environment/test/Usage.test.ts`'s.
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import * as Test from "@alchemy.run/test/Bun";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { DateTime, Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Stack from "./Stack.ts";

const decodeRouting = Schema.decodeUnknownSync(RoutingDefinition);

// Sign-in off, as `bun run dev` runs it (the `open` lane, `Lanes.ts`): any
// environment can be used.

const { test, stack } = Stack.make();
const { newEnvironment, timeout } = Stack;

const stripe = SourceName.make("stripe");
const app = DestinationName.make("app");

/** Routing with one destination, `app`, which `stripe` goes to. */
const routing = Schema.decodeUnknownSync(RoutingDefinition)({
  destinations: { app: { url: "http://localhost:3000/webhooks" } },
  connections: [{ source: "stripe", destination: "app" }],
});

/** A fresh environment with `routing` applied, and the API's client. */
const setUp = Effect.gen(function* () {
  const { apiUrl } = yield* stack;
  const environmentId = yield* newEnvironment;
  const api = yield* Stack.client(apiUrl);
  yield* Test.getWhenReady(
    `${apiUrl}/v1/environments/${environmentId}/routing`,
  );
  yield* api.routing.apply({
    query: {},
    params: { environmentId },
    payload: routing,
  });
  return { api, apiUrl, environmentId };
});

const secretOf = (text: string) => Redacted.make(text);

/** A body the typed client would refuse to send, sent as JSON anyway. */
const putRaw = (url: string, body: unknown) =>
  HttpClient.execute(
    HttpClientRequest.put(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
  );

test(
  "a source needs no routing to be given a secret, and a secret with space around it, or a previous one kept past seven days, is refused",
  Effect.gen(function* () {
    const { api, apiUrl, environmentId } = yield* setUp;
    const github = SourceName.make("github");

    const set = yield* api.secrets.setSource({
      params: { environmentId, source: github },
      payload: { secret: secretOf("a-github-secret-1234") },
    });
    const padded = yield* putRaw(
      `${apiUrl}/v1/environments/${environmentId}/sources/github/secret`,
      { secret: "another-github-secret\n" },
    );
    const paddedBody = yield* padded.text;
    // Kept no longer than seven days.
    const tooLong = yield* putRaw(
      `${apiUrl}/v1/environments/${environmentId}/sources/github/secret`,
      { secret: "a-github-secret-3333", keepPreviousSeconds: 8 * 86_400 },
    );

    expect(set.lastFour).toBe("1234");
    expect(padded.status).toBe(400);
    // The refusal does not quote what it refused.
    expect(paddedBody).not.toContain("another-github-secret");
    expect(tooLong.status).toBe(400);
    expect(
      (yield* api.secrets.list({ params: { environmentId } })).map(
        (summary) => summary.lastFour,
      ),
    ).toEqual(["1234"]);
  }),
  timeout,
);

test(
  "a destination's secret revealed twice at once is one secret, and an answer that carries it is never stored by a cache",
  Effect.gen(function* () {
    const { api, apiUrl, environmentId } = yield* setUp;
    const params = { environmentId, destination: app };

    const [one, two] = yield* Effect.all(
      [
        api.secrets.revealDestination({ params }),
        api.secrets.revealDestination({ params }),
      ],
      { concurrency: 2 },
    );
    const text = Redacted.value(one.secret);
    expect(text).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Redacted.value(two.secret)).toBe(text);

    const raw = yield* HttpClient.get(
      `${apiUrl}/v1/environments/${environmentId}/destinations/app/secret`,
    );
    expect(raw.status).toBe(200);
    expect(raw.headers["cache-control"]).toBe("no-store");
  }),
  timeout,
);

test(
  "one environment's secrets are not another's",
  Effect.gen(function* () {
    const mine = yield* setUp;
    const theirs = yield* setUp;
    const reveal = (environmentId: EnvironmentId.EnvironmentId) =>
      mine.api.secrets.revealDestination({
        params: { environmentId, destination: app },
      });

    yield* mine.api.secrets.setSource({
      params: { environmentId: mine.environmentId, source: stripe },
      payload: { secret: secretOf("whsec_only_mine_9999") },
    });
    const myApp = yield* reveal(mine.environmentId);
    const theirApp = yield* reveal(theirs.environmentId);

    expect(
      (yield* mine.api.secrets.list({
        params: { environmentId: theirs.environmentId },
      })).map((summary) => [summary.kind, summary.name]),
    ).toEqual([["destination", "app"]]);
    expect(Redacted.value(myApp.secret)).not.toBe(
      Redacted.value(theirApp.secret),
    );
  }),
  timeout,
);

// Verifying, when a webhook is received.

const stripeSecret = "whsec_stripe_signing_secret_7a1c";
const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';

/** What ingest tells a held webhook's sender. */
const heldMessage =
  "The webhook failed verification: it was stored and will not be delivered";

/**
 * Routing in which each source verifies as its name says, `report` in
 * report mode, and all of them go to `app`.
 */
const verifying = decodeRouting({
  sources: {
    stripe: { verify: "stripe" },
    report: { verify: { as: "stripe", mode: "report" } },
    github: { verify: "github" },
    gitlab: { verify: "gitlab" },
    webhooks: { verify: "standard-webhooks" },
  },
  destinations: { app: { url: "http://localhost:3000/webhooks" } },
  connections: ["stripe", "report", "github", "gitlab", "webhooks"].map(
    (source) => ({ source, destination: "app" }),
  ),
});

/** A fresh environment with `verifying` applied, and the API's client. */
const setUpVerifying = Effect.gen(function* () {
  const { ingestUrl, apiUrl } = yield* stack;
  const environmentId = yield* newEnvironment;
  const api = yield* Stack.client(apiUrl);
  yield* Test.getWhenReady(
    `${apiUrl}/v1/environments/${environmentId}/routing`,
  );
  yield* api.routing.apply({
    query: {},
    params: { environmentId },
    payload: verifying,
  });
  const setSecret = (source: string, secret: string, keep = 0) =>
    api.secrets.setSource({
      params: { environmentId, source: SourceName.make(source) },
      payload: { secret: secretOf(secret), keepPreviousSeconds: keep },
    });
  /** Posts a webhook from `source` to ingest: its status and its answer. */
  const send = (source: string, headers: Record<string, string>) =>
    HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/${environmentId}/${source}`).pipe(
        HttpClientRequest.setHeaders(headers),
        HttpClientRequest.bodyText(body, "application/json"),
      ),
    ).pipe(
      Effect.flatMap((response) =>
        Effect.map(response.json, (answer) => ({
          status: response.status,
          answer: answer as {
            readonly id: string;
            readonly deliveries?: ReadonlyArray<string>;
            readonly error?: string;
          },
        })),
      ),
    );
  /** A request as the API reads it, with its deliveries. */
  const read = (id: string) =>
    Effect.all({
      request: api.requests.get({
        params: { environmentId, requestId: RequestId.make(id) },
      }),
      deliveries: api.requests.deliveries({
        params: { environmentId, requestId: RequestId.make(id) },
      }),
    });
  return { api, environmentId, setSecret, send, read };
});

/** Unix seconds now, as a sender reads its clock. */
const nowSeconds = Effect.map(DateTime.now, (now) =>
  Math.floor(DateTime.toEpochMillis(now) / 1000),
);

/** Stripe's header for `signed` at `t`, signed as Stripe signs. */
const stripeSignature = (secret: string, t: number, signed = body) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${signed}`).digest("hex")}`;

test(
  "a tampered body is held: 401 with no reason, stored, given no delivery, and its reason read through the API",
  Effect.gen(function* () {
    const { setSecret, send, read } = yield* setUpVerifying;
    yield* setSecret("stripe", stripeSecret);

    const sent = yield* send("stripe", {
      "stripe-signature": stripeSignature(
        stripeSecret,
        yield* nowSeconds,
        '{"id":"evt_1","type":"payment_intent.canceled"}',
      ),
    });
    const { request, deliveries } = yield* read(sent.answer.id);

    expect(sent.status).toBe(401);
    expect(sent.answer).toEqual({ id: sent.answer.id, error: heldMessage });
    expect(JSON.stringify(sent.answer)).not.toContain("NoMatch");
    expect(new TextDecoder().decode(request.body)).toBe(body);
    expect(request.held).toBe(true);
    expect(deliveries).toEqual([]);
    expect(request.verification).toMatchObject({
      status: "failed",
      mode: "enforce",
      reason: "NoMatch",
      scheme: "stripe",
    });
    expect(request.verification?.check.verdict).toMatchObject({
      _tag: "Failed",
      reason: { _tag: "NoMatch", tried: [{ lastFour: "7a1c" }] },
    });
  }),
  timeout,
);

test(
  "routing whose verify no preset has is refused, naming the source, and the routing in force stays",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { api, environmentId } = yield* setUpVerifying;
    const before = yield* api.routing.get({ params: { environmentId } });

    const refused = yield* HttpClient.execute(
      HttpClientRequest.put(
        `${apiUrl}/v1/environments/${environmentId}/routing`,
      ).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          sources: { stripe: { verify: "strip" } },
          destinations: {},
          connections: [],
        }),
      ),
    );
    const refusal = yield* refused.text;
    const after = yield* api.routing.get({ params: { environmentId } });

    expect(refused.status).toBe(400);
    expect(JSON.parse(refusal)).toMatchObject({
      _tag: "InvalidVerify",
      source: "stripe",
    });
    // The registry's own words: the presets it could have been.
    expect(refusal).toContain('\\"stripe\\" | \\"github\\"');
    expect(after.version).toBe(before.version);
    expect(after.definition.verifyOf(stripe)).toBe("stripe");
  }),
  timeout,
);

test(
  "routing in which a source's key is misspelt is refused, naming the key and the source, and the routing in force stays",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { api, environmentId } = yield* setUpVerifying;
    const before = yield* api.routing.get({ params: { environmentId } });
    const apply = (sources: unknown) =>
      HttpClient.execute(
        HttpClientRequest.put(
          `${apiUrl}/v1/environments/${environmentId}/routing`,
        ).pipe(
          HttpClientRequest.bodyJsonUnsafe({
            sources,
            destinations: {},
            connections: [],
          }),
        ),
      );

    // A client that sends `verfiy` would otherwise apply a source that
    // silently does not verify.
    const misspelt = yield* apply({ stripe: { verfiy: "stripe" } });
    expect(misspelt.status).toBe(400);
    expect(yield* misspelt.json).toEqual({
      _tag: "InvalidVerify",
      source: "stripe",
      message: '"verfiy" is not a key a source takes. It takes verify.',
    });
    // And a key inside verify that no form of it takes.
    const inside = yield* apply({
      stripe: { verify: { as: "stripe", tolerancSeconds: 600 } },
    });
    expect(inside.status).toBe(400);
    expect(yield* inside.text).toContain("tolerancSeconds");

    const after = yield* api.routing.get({ params: { environmentId } });
    expect(after.version).toBe(before.version);
    expect(after.definition.verifyOf(stripe)).toBe("stripe");
  }),
  timeout,
);

test(
  "a secret a source's scheme cannot use is refused when it is set, without saying what it was",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { api, environmentId, setSecret } = yield* setUpVerifying;
    const malformed = "whsec_this is not base64!";

    const refused = yield* setSecret("webhooks", malformed).pipe(Effect.flip);
    const raw = yield* putRaw(
      `${apiUrl}/v1/environments/${environmentId}/sources/webhooks/secret`,
      { secret: malformed },
    );
    const rawBody = yield* raw.text;
    // Any secret, for a source routing does not verify.
    const anything = yield* setSecret("linear", malformed);

    expect(refused).toMatchObject({ _tag: "InvalidSecret" });
    expect(raw.status).toBe(400);
    expect(rawBody).not.toContain("not base64!");
    expect(anything.name).toBe("linear");
    expect(
      (yield* api.secrets.list({ params: { environmentId } })).map(
        (summary) => summary.name,
      ),
    ).toEqual(["linear"]);
  }),
  timeout,
);

test(
  "provider setup protects both sources, reuses destinations and refuses remote writes on a development stack",
  Effect.gen(function* () {
    const { api, environmentId, apiUrl } = yield* setUp;
    const params = { environmentId };
    const catalogue = yield* api.routing.providers({ params });
    expect(catalogue.map((each) => each.name)).toEqual(["polar", "github"]);
    const refused = yield* Effect.flip(
      api.routing.setup({
        params,
        payload: {
          provider: "polar",
          sandbox: true,
          source: "sales",
          destination: "app",
          token: secretOf("never-forward-this"),
        },
      }),
    );
    expect(refused._tag).toBe("SetupError");
    expect(JSON.stringify(refused)).not.toContain("never-forward-this");
    expect(
      (yield* api.routing.get({ params })).definition.connections,
    ).toHaveLength(1);
    for (const { name, defaults } of catalogue) {
      const payload = { provider: name, destination: "app", source: name };
      const bad = yield* Effect.flip(
        api.routing.setup({
          params,
          payload: { ...payload, events: ["not.an.event"] },
        }),
      );
      expect(bad._tag).toBe("SetupError");
      const setup = yield* api.routing.setup({ params, payload });
      expect(setup).toMatchObject({ registered: false, events: defaults });
      expect(setup.endpoint.endsWith("/in/" + environmentId + "/" + name)).toBe(
        true,
      );
      const source = SourceName.make(name);
      const summary = (yield* api.sources.list({ params })).sources.find(
        (s) => s.name === name,
      );
      expect(summary?.verify?.mode).toBe("enforce");
      expect(summary?.verify?.preset?.name).toBe(name);
      expect(summary?.secret).toBeNull();
      yield* api.secrets.setSource({
        params: { environmentId, source },
        payload: {
          secret: secretOf(
            name === "polar"
              ? "whsec_" + Buffer.alloc(32, 2).toString("base64")
              : "github-fixture-secret",
          ),
        },
      });
      const sent = yield* api.sources.test({
        params: { environmentId, source },
        payload: { body: "{}", headers: {}, fault: undefined },
      });
      expect(sent.held).toBe(false);
      expect(sent.verification?.status).toBe("verified");
      expect(sent.deliveries).toHaveLength(1);
    }
    const response = yield* HttpClient.get(
      apiUrl + "/v1/environments/" + environmentId + "/routing/providers",
    );
    expect(response.headers["cache-control"]).toBe("no-store");
  }),
  timeout,
);

test(
  "a request stored unchecked is not replayed once its source enforces verification, by request or by delivery, from any client, and stays unchecked",
  Effect.gen(function* () {
    const { ingestUrl, apiUrl } = yield* stack;
    const { api, environmentId } = yield* setUp;
    // Received before stripe verified anything: stored, delivered, unchecked.
    const response = yield* HttpClient.execute(
      HttpClientRequest.post(`${ingestUrl}/in/${environmentId}/stripe`).pipe(
        HttpClientRequest.bodyText(body, "application/json"),
      ),
    );
    const { id } = (yield* response.json) as { readonly id: string };
    const requestId = RequestId.make(id);
    const params = { environmentId, requestId };
    const before = (yield* api.requests.deliveries({ params })).map(
      (detail) => detail.delivery,
    );
    const seen = yield* api.requests.replayPlan({ params, query: {} });
    expect(response.status).toBe(200);
    expect(before.map((delivery) => delivery.destination)).toEqual(["app"]);
    expect(seen.refusal).toBeNull();
    expect(seen.targets.map((target) => target.origin)).toEqual([
      "http://localhost:3000",
    ]);

    // Then stripe enforces.
    yield* api.routing.apply({
      query: {},
      params: { environmentId },
      payload: verifying,
    });

    // Confirmed against routing before it did: stale, nothing sent.
    const stale = yield* Effect.flip(
      api.requests.replay({
        params,
        payload: {
          expect: {
            routingVersion: seen.routingVersion,
            targets: seen.targets.map((target) => ({
              destination: target.destination,
              delivery:
                target.delivery === null
                  ? null
                  : {
                      id: target.delivery.id,
                      status: target.delivery.status,
                      attemptCount: target.delivery.attemptCount,
                    },
            })),
          },
        },
      }),
    );
    // Read again, it says why, and every client is refused.
    const now = yield* api.requests.replayPlan({ params, query: {} });
    const byRequest = yield* Effect.flip(
      api.requests.replay({ params, payload: {} }),
    );
    // A client older than the precondition sends no body at all.
    const byDelivery = yield* HttpClient.execute(
      HttpClientRequest.post(
        `${apiUrl}/v1/environments/${environmentId}/deliveries/${before[0]!.id}/replay`,
      ),
    );
    expect(byDelivery.status).toBe(409);
    expect(yield* byDelivery.json).toMatchObject({ _tag: "RequestUnverified" });
    const after = (yield* api.requests.deliveries({ params })).map(
      (detail) => detail.delivery,
    );
    const request = yield* api.requests.get({ params });

    expect(stale._tag).toBe("ReplayStale");
    expect(now.refusal).toBe("unverified");
    expect(byRequest._tag).toBe("RequestUnverified");

    // No delivery made for it. (Its own retries to an address nothing
    // answers go on; that a refusal reopens nothing is the object's test,
    // `apps/environment/test/Replaying.test.ts`.)
    expect(after.map((delivery) => delivery.id)).toEqual(
      before.map((delivery) => delivery.id),
    );
    // No trust given after the fact, and none taken away.
    expect(request.verification).toBeNull();
  }),
  timeout,
);
