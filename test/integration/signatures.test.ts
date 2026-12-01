/**
 * An environment's secrets through the whole stack: the API Worker, the
 * environment object, its SQLite, and the secrets key the stack makes in
 * the simulator and binds to the environment Worker alone. Sign-in is off
 * here; who may reach these endpoints is `hosted.test.ts`'s.
 *
 * A source's secret is set, listed by its last four, rolled with an
 * overlap and removed. A destination's is made the first time it is
 * revealed and is the same after, is rolled, and is only for a
 * destination routing has. Every answer under a secret's path is
 * `no-store`, and one environment's secrets are not another's.
 *
 * Then verifying, in through ingest and read back through the API's
 * client: a source routing says verifies as a preset is checked against
 * its secret, signed here with `node:crypto` as the provider signs, never
 * with the code under test. Verified, it is delivered (200); forged, stale
 * or with no secret set, it is held (401, its reason read through the API
 * and never in ingest's answer); in report mode it is delivered anyway.
 * Routing whose `verify` no preset has is refused naming the source, and a
 * secret a source's scheme cannot use is refused when it is set.
 *
 * Then what is counted of it: the sources' overview (where each goes, how
 * it verifies, its secret by its last four, the day's verdicts and the
 * last failure), and held webhooks in the activity's figures. That a
 * paused environment refuses before it checks is `usage-object.test.ts`'s,
 * whose probe can pause one.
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

// Sign-in off, as `bun run dev` runs it: any environment can be used.
process.env["DURABLEHOOKS_AUTH"] = "false";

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
  yield* api.routing.apply({ params: { environmentId }, payload: routing });
  return { api, apiUrl, environmentId };
});

const secretOf = (text: string) => Redacted.make(text);

/** A body the typed client would refuse to send, sent as JSON anyway. */
const putRaw = (url: string, body: unknown) =>
  HttpClient.execute(
    HttpClientRequest.put(url).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
  );

test(
  "a source's secret is set, listed by its last four, rolled with an overlap, and removed",
  Effect.gen(function* () {
    const { api, apiUrl, environmentId } = yield* setUp;
    const params = { environmentId, source: stripe };

    const set = yield* api.secrets.setSource({
      params,
      payload: { secret: secretOf("whsec_first_secret_1111") },
    });
    expect(set).toMatchObject({
      kind: "source",
      name: "stripe",
      lastFour: "1111",
      setBy: "anyone",
      previous: [],
    });

    const listed = yield* api.secrets.list({ params: { environmentId } });
    expect(listed).toEqual([set]);
    expect(JSON.stringify(listed)).not.toContain("whsec_first_secret");

    // Rolled, keeping the old one a day.
    const before = yield* DateTime.now;
    const rolled = yield* api.secrets.setSource({
      params,
      payload: {
        secret: secretOf("whsec_second_secret_2222"),
        keepPreviousSeconds: 86_400,
      },
    });
    expect(rolled.lastFour).toBe("2222");
    expect(rolled.previous.map((previous) => previous.lastFour)).toEqual([
      "1111",
    ]);
    const until = DateTime.toEpochMillis(rolled.previous[0]!.acceptedUntil);
    expect(until - DateTime.toEpochMillis(before)).toBeGreaterThanOrEqual(
      86_400_000,
    );
    expect(until - DateTime.toEpochMillis(before)).toBeLessThan(86_460_000);

    // Kept no longer than seven days.
    const tooLong = yield* putRaw(
      `${apiUrl}/v1/environments/${environmentId}/sources/stripe/secret`,
      { secret: "whsec_third_secret_3333", keepPreviousSeconds: 8 * 86_400 },
    );
    expect(tooLong.status).toBe(400);
    expect(
      (yield* api.secrets.list({ params: { environmentId } }))[0]?.lastFour,
    ).toBe("2222");

    yield* api.secrets.removeSource({ params });
    expect(yield* api.secrets.list({ params: { environmentId } })).toEqual([]);
    const again = yield* api.secrets.removeSource({ params }).pipe(Effect.flip);
    expect(again).toMatchObject({ _tag: "SecretNotFound", name: "stripe" });
  }),
  timeout,
);

test(
  "a source needs no routing to be given a secret, and a secret with space around it is refused",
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

    expect(set.lastFour).toBe("1234");
    expect(padded.status).toBe(400);
    // The refusal does not quote what it refused.
    expect(paddedBody).not.toContain("another-github-secret");
    expect(
      (yield* api.secrets.list({ params: { environmentId } })).map(
        (summary) => summary.lastFour,
      ),
    ).toEqual(["1234"]);
  }),
  timeout,
);

test(
  "a destination's secret is made the first time it is revealed, the same after, and rolled",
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
    const three = yield* api.secrets.revealDestination({ params });
    const text = Redacted.value(one.secret);

    expect(text).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Redacted.value(two.secret)).toBe(text);
    expect(Redacted.value(three.secret)).toBe(text);
    expect(one).toMatchObject({
      destination: "app",
      lastFour: text.slice(-4),
      setBy: "anyone",
    });

    const rolled = yield* api.secrets.rollDestination({
      params,
      payload: { keepPreviousSeconds: 3_600 },
    });
    const now = yield* api.secrets.revealDestination({ params });
    expect(Redacted.value(rolled.secret)).not.toBe(text);
    expect(Redacted.value(now.secret)).toBe(Redacted.value(rolled.secret));
    const listed = yield* api.secrets.list({ params: { environmentId } });
    expect(
      listed.map((summary) => [
        summary.kind,
        summary.name,
        summary.lastFour,
        summary.previous.map((previous) => previous.lastFour),
      ]),
    ).toEqual([["destination", "app", rolled.lastFour, [text.slice(-4)]]]);

    // An answer that carries a secret is never stored by a cache.
    const raw = yield* HttpClient.get(
      `${apiUrl}/v1/environments/${environmentId}/destinations/app/secret`,
    );
    expect(raw.status).toBe(200);
    expect(raw.headers["cache-control"]).toBe("no-store");
  }),
  timeout,
);

test(
  "a destination routing does not have is refused, and none is made for it",
  Effect.gen(function* () {
    const { api, environmentId } = yield* setUp;
    const nowhere = {
      environmentId,
      destination: DestinationName.make("nowhere"),
    };

    const revealed = yield* api.secrets
      .revealDestination({ params: nowhere })
      .pipe(Effect.flip);
    const rolled = yield* api.secrets
      .rollDestination({ params: nowhere, payload: {} })
      .pipe(Effect.flip);

    expect(revealed).toMatchObject({
      _tag: "DestinationNotFound",
      name: "nowhere",
    });
    expect(rolled._tag).toBe("DestinationNotFound");
    expect(yield* api.secrets.list({ params: { environmentId } })).toEqual([]);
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
const githubSecret = "a-github-webhook-secret-5b2d";
const gitlabToken = "a-gitlab-token-8e3f";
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
  yield* api.routing.apply({ params: { environmentId }, payload: verifying });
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
  "a webhook signed with its source's secret is verified and delivered",
  Effect.gen(function* () {
    const { api, environmentId, setSecret, send, read } = yield* setUpVerifying;
    yield* setSecret("stripe", stripeSecret);

    const sent = yield* send("stripe", {
      "stripe-signature": stripeSignature(stripeSecret, yield* nowSeconds),
    });
    const { request, deliveries } = yield* read(sent.answer.id);

    expect(sent.status).toBe(200);
    expect(sent.answer.deliveries).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
    expect(request.held).toBe(false);
    expect(request.verification).toMatchObject({
      status: "verified",
      mode: "enforce",
      reason: null,
      scheme: "stripe",
    });
    expect(request.verification?.check.verdict).toMatchObject({
      _tag: "Verified",
      key: { lastFour: "7a1c", standing: "current" },
    });
    expect(
      request.verification?.check.steps.map((step) => step._tag),
    ).toContain("TimestampWithin");
    const listed = yield* api.requests.list({
      params: { environmentId },
      query: { verification: "verified" },
    });
    expect(listed.items.map((item) => String(item.id))).toEqual([
      sent.answer.id,
    ]);
  }),
  timeout,
);

test(
  "a tampered body is held: 401 with no reason, stored, given no delivery, and its reason read through the API",
  Effect.gen(function* () {
    const { api, environmentId, setSecret, send, read } = yield* setUpVerifying;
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

    // Not replayed round the check.
    const replayed = yield* api.requests
      .replay({
        params: { environmentId, requestId: request.id },
        payload: {},
      })
      .pipe(Effect.flip);
    expect(replayed).toMatchObject({ _tag: "RequestHeld", id: request.id });
    expect(yield* read(sent.answer.id)).toMatchObject({ deliveries: [] });
  }),
  timeout,
);

test(
  "a stale signature is held for TimestampOutside, and a source with no secret for NoSecret",
  Effect.gen(function* () {
    const { setSecret, send, read } = yield* setUpVerifying;

    const unset = yield* send("stripe", {
      "stripe-signature": stripeSignature(stripeSecret, yield* nowSeconds),
    });
    yield* setSecret("stripe", stripeSecret);
    const stale = yield* send("stripe", {
      "stripe-signature": stripeSignature(
        stripeSecret,
        (yield* nowSeconds) - 600,
      ),
    });

    expect(unset.status).toBe(401);
    expect(stale.status).toBe(401);
    expect(stale.answer.error).toBe(heldMessage);
    expect((yield* read(unset.answer.id)).request.verification).toMatchObject({
      status: "failed",
      reason: "NoSecret",
    });
    const staleRead = yield* read(stale.answer.id);
    expect(staleRead.request.verification?.reason).toBe("TimestampOutside");
    expect(staleRead.request.verification?.check.verdict).toMatchObject({
      reason: { _tag: "TimestampOutside", toleranceSeconds: 300 },
    });
    expect(staleRead.deliveries).toEqual([]);
  }),
  timeout,
);

test(
  "in report mode a wrong signature is recorded as failed and delivered anyway",
  Effect.gen(function* () {
    const { setSecret, send, read } = yield* setUpVerifying;
    yield* setSecret("report", stripeSecret);

    const sent = yield* send("report", {
      "stripe-signature": stripeSignature(
        "whsec_someone_elses_secret",
        yield* nowSeconds,
      ),
    });
    const { request, deliveries } = yield* read(sent.answer.id);

    expect(sent.status).toBe(200);
    expect(sent.answer.deliveries).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
    expect(request.held).toBe(false);
    expect(request.verification).toMatchObject({
      status: "failed",
      mode: "report",
      reason: "NoMatch",
    });
  }),
  timeout,
);

test(
  "GitHub's signature and GitLab's token each verify, and a source routing says nothing of is not checked",
  Effect.gen(function* () {
    const { api, environmentId, setSecret, send, read } = yield* setUpVerifying;
    yield* setSecret("github", githubSecret);
    yield* setSecret("gitlab", gitlabToken);

    const github = yield* send("github", {
      "x-hub-signature-256": `sha256=${createHmac("sha256", githubSecret)
        .update(body)
        .digest("hex")}`,
    });
    const gitlab = yield* send("gitlab", { "x-gitlab-token": gitlabToken });
    const forgedToken = yield* send("gitlab", { "x-gitlab-token": "guessed" });
    const unchecked = yield* send("linear", {});

    expect(
      [github, gitlab, forgedToken, unchecked].map((s) => s.status),
    ).toEqual([200, 200, 401, 200]);
    expect((yield* read(github.answer.id)).request.verification).toMatchObject({
      status: "verified",
      scheme: "github",
    });
    expect((yield* read(gitlab.answer.id)).request.verification).toMatchObject({
      status: "verified",
      scheme: "gitlab",
    });
    expect((yield* read(unchecked.answer.id)).request.verification).toBeNull();

    // Narrowed by verdict: each request in exactly one list.
    const ids = (verification: "verified" | "failed" | "none") =>
      Effect.map(
        api.requests.list({
          params: { environmentId },
          query: { verification },
        }),
        (page) => page.items.map((item) => String(item.id)),
      );
    expect(yield* ids("verified")).toEqual([
      gitlab.answer.id,
      github.answer.id,
    ]);
    expect(yield* ids("failed")).toEqual([forgedToken.answer.id]);
    expect(yield* ids("none")).toEqual([unchecked.answer.id]);
  }),
  timeout,
);

test(
  "a rolled secret: the previous one still verifies while it is kept",
  Effect.gen(function* () {
    const { setSecret, send, read } = yield* setUpVerifying;
    yield* setSecret("stripe", stripeSecret);
    yield* setSecret("stripe", "whsec_stripe_next_secret_4d9e", 3_600);

    const byOld = yield* send("stripe", {
      "stripe-signature": stripeSignature(stripeSecret, yield* nowSeconds),
    });
    const byNew = yield* send("stripe", {
      "stripe-signature": stripeSignature(
        "whsec_stripe_next_secret_4d9e",
        yield* nowSeconds,
      ),
    });

    expect([byOld.status, byNew.status]).toEqual([200, 200]);
    expect(
      (yield* read(byOld.answer.id)).request.verification?.check.verdict,
    ).toMatchObject({ key: { lastFour: "7a1c", standing: "previous" } });
    expect(
      (yield* read(byNew.answer.id)).request.verification?.check.verdict,
    ).toMatchObject({ key: { lastFour: "4d9e", standing: "current" } });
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
  "the sources' overview says where each goes, how it verifies, its secret by its last four, and the day's verdicts",
  Effect.gen(function* () {
    const { api, environmentId, setSecret, send } = yield* setUpVerifying;
    yield* setSecret("stripe", stripeSecret);
    yield* setSecret("report", stripeSecret);

    const verified = yield* send("stripe", {
      "stripe-signature": stripeSignature(stripeSecret, yield* nowSeconds),
    });
    const held = yield* send("stripe", { "stripe-signature": "t=1,v1=abc" });
    yield* send("report", { "stripe-signature": "t=1,v1=abc" });
    yield* send("linear", {});

    const overview = yield* api.sources.list({ params: { environmentId } });
    const byName = new Map(
      overview.sources.map((source) => [source.name, source]),
    );
    const activity = yield* api.activity.get({
      params: { environmentId },
      query: { window: "1h" },
    });

    expect([verified.status, held.status]).toEqual([200, 401]);
    expect(overview.sources.map((source) => source.name)).toEqual([
      "github",
      "gitlab",
      "linear",
      "report",
      "stripe",
      "webhooks",
    ]);
    expect(byName.get("stripe")).toMatchObject({
      inRouting: true,
      destinations: ["app"],
      verify: {
        scheme: "stripe",
        pattern: "hmac",
        preset: { name: "stripe", title: "Stripe" },
        mode: "enforce",
        toleranceSeconds: 300,
        goesStale: true,
      },
      secret: { lastFour: "7a1c", setBy: "anyone", previous: [] },
      counts: { received: 2, verified: 1, failed: 1, held: 1, unchecked: 0 },
      lastFailure: { requestId: held.answer.id, held: true },
    });
    // `abc` is no hex signature.
    expect(byName.get("stripe")?.lastFailure?.reason).toBe("MalformedHeader");
    expect(byName.get("report")).toMatchObject({
      verify: { mode: "report" },
      counts: { received: 1, verified: 0, failed: 1, held: 0 },
      lastFailure: { held: false },
    });
    expect(byName.get("github")).toMatchObject({
      verify: { scheme: "github", toleranceSeconds: null, goesStale: false },
      secret: null,
      counts: { received: 0 },
      lastFailure: null,
    });
    expect(byName.get("github")?.unsecured).toBe(true);
    // Not in routing: here because a webhook came from it.
    expect(byName.get("linear")).toMatchObject({
      inRouting: false,
      destinations: [],
      verify: null,
      counts: { received: 1, unchecked: 1 },
    });
    expect(JSON.stringify(overview)).not.toContain(stripeSecret);

    // The overview's figures: held is a part of received.
    expect(activity.received).toBe(4);
    expect(activity.held).toBe(1);
    expect(activity.steps.reduce((sum, step) => sum + step.held, 0)).toBe(1);
    expect(
      activity.sources.find((source) => source.source === "stripe"),
    ).toMatchObject({ received: 2, held: 1 });
  }),
  timeout,
);

test(
  "an environment that verifies nothing has sources with no verdicts",
  Effect.gen(function* () {
    const { api, environmentId } = yield* setUp;
    const overview = yield* api.sources.list({ params: { environmentId } });
    expect(overview.sources).toMatchObject([
      {
        name: "stripe",
        inRouting: true,
        destinations: ["app"],
        verify: null,
        secret: null,
        lastFailure: null,
      },
    ]);
  }),
  timeout,
);
