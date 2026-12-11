/**
 * Verifying, as the object does it when a webhook is received
 * (docs/signatures.md): a source routing says verifies as a preset is
 * checked against its secret, signed here with `node:crypto` as the
 * provider signs, never with the code under test. Verified, it is given
 * its delivery; forged, stale or with no secret set, it is held: stored,
 * given none, and never replayed round the check; in report mode it is
 * delivered anyway. GitHub's signature and GitLab's token verify, a
 * previous secret while it is kept, and a source routing says nothing of
 * is not checked. Then what is counted of it: the sources' overview (where
 * each goes, how it verifies, its secret by its last four, the day's
 * verdicts, the last failure and how many are held now), and held webhooks
 * in the activity's figures.
 *
 * Each request is read as the API answers it (`detailOf`), the check
 * typed. On the harness (`support/ObjectHarness.ts`), as ingest calls the
 * object. What ingest answers a held webhook (401, with no reason), and
 * routing or a secret the API refuses, are the integration layer's
 * (`test/integration/signatures.test.ts`).
 */
import { expect } from "bun:test";
import { createHmac } from "node:crypto";
import { detailOf } from "@durablehooks/api/Verdicts";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routing, routingTo, urlOf } from "./support/Routes.ts";
import { stripeSignature } from "./support/Signatures.ts";

/** A page as the API asks for one when told no size. */
const limit = 50;

const stripeSecret = "whsec_stripe_signing_secret_7a1c";
const githubSecret = "a-github-webhook-secret-5b2d";
const gitlabToken = "a-gitlab-token-8e3f";
const body = '{"id":"evt_1","type":"payment_intent.succeeded"}';

/**
 * Routing in which each source verifies as its name says, `report` in
 * report mode, and all of them go to `app`.
 */
const verifying = routing({
  sources: {
    stripe: { verify: "stripe" },
    report: { verify: { as: "stripe", mode: "report" } },
    github: { verify: "github" },
    gitlab: { verify: "gitlab" },
    webhooks: { verify: "standard-webhooks" },
  },
  destinations: { app: { url: urlOf("app") } },
  connections: ["stripe", "report", "github", "gitlab", "webhooks"].map(
    (source) => ({ source, destination: "app" }),
  ),
});

/** A fresh object with `verifying` applied, and what its tests do to it. */
const setUp = Effect.gen(function* () {
  const h = yield* ObjectHarness.make();
  yield* h.client.applyRouting(verifying);
  const setSecret = (source: string, secret: string, keep = 0) =>
    h.client.setSourceSecret({
      source,
      secret: SigningSecret.make(secret),
      keepPreviousSeconds: keep,
      setBy: "anyone",
    });
  /** A webhook from `source`, as ingest hands it to the object. */
  const send = (source: string, headers: Record<string, string>) =>
    h.receive(`/${source}`, {
      body,
      headers: { "content-type": "application/json", ...headers },
    });
  /** A request as the API reads it, with its deliveries. */
  const read = (id: RequestId) =>
    Effect.all({
      request: Effect.flatMap(h.client.getRequest(id), detailOf),
      deliveries: h.client.requestDeliveries(id),
    });
  /** The requests a list narrowed by verdict shows, newest first. */
  const ids = (verification: VerificationFilter) =>
    Effect.map(h.client.listRequests({ limit, verification }), (page) =>
      page.items.map((item) => String(item.id)),
    );
  return { h, setSecret, send, read, ids };
});

/** Unix seconds now, as a sender reads its clock. */
const nowSeconds = Effect.map(DateTime.now, (now) =>
  Math.floor(DateTime.toEpochMillis(now) / 1000),
);

it.effect(
  "a webhook signed with its source's secret is verified and delivered",
  () =>
    Effect.gen(function* () {
      const { setSecret, send, read, ids } = yield* setUp;
      yield* setSecret("stripe", stripeSecret);

      const sent = yield* send("stripe", {
        "stripe-signature": stripeSignature(
          stripeSecret,
          yield* nowSeconds,
          body,
        ),
      });
      const { request, deliveries } = yield* read(sent.request.id);

      expect(sent.held).toBe(false);
      expect(sent.deliveries).toHaveLength(1);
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
      expect(yield* ids("verified")).toEqual([sent.request.id]);
    }),
);

it.effect(
  "a tampered body is held: stored, given no delivery, its reason read, and not replayed round the check",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, send, read } = yield* setUp;
      yield* setSecret("stripe", stripeSecret);

      const sent = yield* send("stripe", {
        "stripe-signature": stripeSignature(
          stripeSecret,
          yield* nowSeconds,
          '{"id":"evt_1","type":"payment_intent.canceled"}',
        ),
      });
      const { request, deliveries } = yield* read(sent.request.id);

      expect(sent.held).toBe(true);
      expect(sent.deliveries).toEqual([]);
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
      const replayed = yield* h.client
        .replayRequest(request.id, null, "anyone")
        .pipe(Effect.flip);
      expect(replayed).toMatchObject({ _tag: "RequestHeld", id: request.id });
      expect(yield* read(sent.request.id)).toMatchObject({ deliveries: [] });
      // Nothing was handed to the dispatcher.
      expect(h.sent().dispatch).toEqual([]);
    }),
);

it.effect(
  "a stale signature is held for TimestampOutside, and a source with no secret for NoSecret",
  () =>
    Effect.gen(function* () {
      const { setSecret, send, read } = yield* setUp;

      const unset = yield* send("stripe", {
        "stripe-signature": stripeSignature(
          stripeSecret,
          yield* nowSeconds,
          body,
        ),
      });
      yield* setSecret("stripe", stripeSecret);
      const stale = yield* send("stripe", {
        "stripe-signature": stripeSignature(
          stripeSecret,
          (yield* nowSeconds) - 600,
          body,
        ),
      });

      expect(unset.held).toBe(true);
      expect(stale.held).toBe(true);
      expect(
        (yield* read(unset.request.id)).request.verification,
      ).toMatchObject({ status: "failed", reason: "NoSecret" });
      const staleRead = yield* read(stale.request.id);
      expect(staleRead.request.verification?.reason).toBe("TimestampOutside");
      expect(staleRead.request.verification?.check.verdict).toMatchObject({
        reason: {
          _tag: "TimestampOutside",
          differenceSeconds: 600,
          toleranceSeconds: 300,
        },
      });
      expect(staleRead.deliveries).toEqual([]);
    }),
);

it.effect(
  "in report mode a wrong signature is recorded as failed and delivered anyway",
  () =>
    Effect.gen(function* () {
      const { setSecret, send, read } = yield* setUp;
      yield* setSecret("report", stripeSecret);

      const sent = yield* send("report", {
        "stripe-signature": stripeSignature(
          "whsec_someone_elses_secret",
          yield* nowSeconds,
          body,
        ),
      });
      const { request, deliveries } = yield* read(sent.request.id);

      expect(sent.held).toBe(false);
      expect(sent.deliveries).toHaveLength(1);
      expect(deliveries).toHaveLength(1);
      expect(request.held).toBe(false);
      expect(request.verification).toMatchObject({
        status: "failed",
        mode: "report",
        reason: "NoMatch",
      });
    }),
);

it.effect(
  "GitHub's signature and GitLab's token each verify, and a source routing says nothing of is not checked",
  () =>
    Effect.gen(function* () {
      const { setSecret, send, read, ids } = yield* setUp;
      yield* setSecret("github", githubSecret);
      yield* setSecret("gitlab", gitlabToken);

      const github = yield* send("github", {
        "x-hub-signature-256": `sha256=${createHmac("sha256", githubSecret)
          .update(body)
          .digest("hex")}`,
      });
      const gitlab = yield* send("gitlab", { "x-gitlab-token": gitlabToken });
      const forgedToken = yield* send("gitlab", {
        "x-gitlab-token": "guessed",
      });
      const unchecked = yield* send("linear", {});

      expect(
        [github, gitlab, forgedToken, unchecked].map((each) => each.held),
      ).toEqual([false, false, true, false]);
      expect(
        (yield* read(github.request.id)).request.verification,
      ).toMatchObject({ status: "verified", scheme: "github" });
      expect(
        (yield* read(gitlab.request.id)).request.verification,
      ).toMatchObject({ status: "verified", scheme: "gitlab" });
      expect(
        (yield* read(unchecked.request.id)).request.verification,
      ).toBeNull();

      // Narrowed by verdict: each request in exactly one list.
      expect(yield* ids("verified")).toEqual([
        gitlab.request.id,
        github.request.id,
      ]);
      expect(yield* ids("failed")).toEqual([forgedToken.request.id]);
      expect(yield* ids("none")).toEqual([unchecked.request.id]);
    }),
);

it.effect(
  "a rolled secret: the previous one still verifies while it is kept",
  () =>
    Effect.gen(function* () {
      const { setSecret, send, read } = yield* setUp;
      yield* setSecret("stripe", stripeSecret);
      yield* setSecret("stripe", "whsec_stripe_next_secret_4d9e", 3_600);

      const byOld = yield* send("stripe", {
        "stripe-signature": stripeSignature(
          stripeSecret,
          yield* nowSeconds,
          body,
        ),
      });
      const byNew = yield* send("stripe", {
        "stripe-signature": stripeSignature(
          "whsec_stripe_next_secret_4d9e",
          yield* nowSeconds,
          body,
        ),
      });

      expect([byOld.held, byNew.held]).toEqual([false, false]);
      expect(
        (yield* read(byOld.request.id)).request.verification?.check.verdict,
      ).toMatchObject({ key: { lastFour: "7a1c", standing: "previous" } });
      expect(
        (yield* read(byNew.request.id)).request.verification?.check.verdict,
      ).toMatchObject({ key: { lastFour: "4d9e", standing: "current" } });
    }),
);

it.effect(
  "the sources' overview says where each goes, how it verifies, its secret by its last four, and the day's verdicts",
  () =>
    Effect.gen(function* () {
      const { h, setSecret, send } = yield* setUp;
      yield* setSecret("stripe", stripeSecret);
      yield* setSecret("report", stripeSecret);

      const verified = yield* send("stripe", {
        "stripe-signature": stripeSignature(
          stripeSecret,
          yield* nowSeconds,
          body,
        ),
      });
      const held = yield* send("stripe", { "stripe-signature": "t=1,v1=abc" });
      yield* send("report", { "stripe-signature": "t=1,v1=abc" });
      yield* send("linear", {});

      const overview = yield* h.client.sources();
      const byName = new Map(
        overview.sources.map((source) => [source.name, source]),
      );
      const activity = yield* h.client.activity("1h");

      expect([verified.held, held.held]).toEqual([false, true]);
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
        lastFailure: { requestId: held.request.id, held: true },
        heldNow: { count: 1, more: false },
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
      // Never a secret, as it leaves the object for the API Worker.
      expect(JSON.stringify(yield* h.object.sources())).not.toContain(
        stripeSecret,
      );

      // The overview's figures: held is a part of received.
      expect(activity.received).toBe(4);
      expect(activity.held).toBe(1);
      expect(activity.steps.reduce((sum, step) => sum + step.held, 0)).toBe(1);
      expect(
        activity.sources.find((source) => source.source === "stripe"),
      ).toMatchObject({ received: 2, held: 1 });
    }),
);

it.effect(
  "an environment that verifies nothing has sources with no verdicts",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      const overview = yield* h.client.sources();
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
);
