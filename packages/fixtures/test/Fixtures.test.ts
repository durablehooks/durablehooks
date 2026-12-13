/**
 * The fixtures' registry, every fixture of it: it builds JSON, carries the
 * headers its provider sends, names a provider the presets' registry has,
 * is recognisably a test, holds nothing like a secret or a card number,
 * and two builds share no identifier.
 */
import { describe, expect, test } from "bun:test";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { DateTime, Effect, Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import type { Built, Fixture } from "../src/Fixture.ts";
import * as Fixtures from "../src/Fixtures.ts";
import * as Fresh from "../src/Fresh.ts";

const build = (fixture: Fixture): Built =>
  Effect.runSync(
    Fixtures.build(fixture).pipe(Effect.provide(SecureRandom.layerWebCrypto)),
  );

/** The headers each provider sends with every event, besides a signature. */
const providersHeaders: Record<string, ReadonlyArray<string>> = {
  polar: ["content-type", "webhook-api-version"],
  stripe: ["user-agent", "content-type"],
  github: ["x-github-event", "x-github-delivery", "user-agent", "content-type"],
  shopify: [
    "x-shopify-topic",
    "x-shopify-shop-domain",
    "x-shopify-webhook-id",
    "content-type",
  ],
};

/** Every string in a JSON value that looks like an identifier. */
const identifiers = (value: unknown): ReadonlyArray<string> => {
  if (typeof value === "string") {
    return /^[a-z]+_[A-Za-z0-9_]{8,}$/.test(value) ||
      /^[0-9a-f]{40}$/.test(value)
      ? [value]
      : [];
  }
  // A large number is an identifier, but not a time in unix seconds,
  // which two builds in one second share.
  if (typeof value === "number") {
    return value >= 1e8 &&
      Number.isInteger(value) &&
      !(value > 1e9 && value < 3e9)
      ? [String(value)]
      : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap(identifiers);
  }
  if (value !== null && typeof value === "object") {
    return Object.values(value).flatMap(identifiers);
  }
  return [];
};

describe("The fixtures", () => {
  test("are the events the plan begins with", () => {
    expect(
      Fixtures.fixtures.map(
        (fixture) => `${fixture.provider} ${fixture.event}`,
      ),
    ).toEqual([
      "stripe payment_intent.succeeded",
      "stripe checkout.session.completed",
      "stripe invoice.paid",
      "stripe invoice.payment_failed",
      "stripe customer.subscription.created",
      "stripe customer.subscription.deleted",
      "stripe charge.refunded",
      "github ping",
      "github push",
      "github pull_request.opened",
      "github issues.opened",
      "github workflow_run.completed",
      "github workflow_run.completed.rerun",
      "shopify orders/create",
      "shopify orders/paid",
      "shopify app/uninstalled",
      "polar subscription.active",
      "polar subscription.created",
      "polar subscription.updated",
      "polar subscription.canceled",
      "polar subscription.uncanceled",
      "polar subscription.cycled",
      "polar subscription.revoked",
      "polar subscription.past_due",
    ]);
    expect(Fixtures.providers).toEqual([
      "stripe",
      "github",
      "shopify",
      "polar",
    ]);
  });

  test("are found by provider and event, and only so", () => {
    expect(Fixtures.forProvider("github")).toHaveLength(6);
    expect(Fixtures.forProvider("gitlab")).toEqual([]);
    expect(Fixtures.find("stripe", "invoice.paid")._tag).toBe("Some");
    expect(Fixtures.find("github", "invoice.paid")._tag).toBe("None");
  });

  for (const fixture of Fixtures.fixtures) {
    describe(`${fixture.provider} ${fixture.event}`, () => {
      const built = build(fixture);
      const body = JSON.parse(built.body) as Record<string, unknown>;

      test("names a provider the presets' registry has, and says what it is", () => {
        expect(Presets.presetNames).toContain(
          fixture.provider as Presets.PresetName,
        );
        expect(fixture.description.length).toBeGreaterThan(10);
        expect(fixture.description).not.toContain("\n");
      });

      test("builds JSON, in lower-case headers its provider sends", () => {
        expect(typeof body).toBe("object");
        for (const name of providersHeaders[fixture.provider] ?? []) {
          expect(built.headers[name]).toBeString();
        }
        for (const name of Object.keys(built.headers)) {
          expect(name).toBe(name.toLowerCase());
        }
      });

      test("carries no signature: the service makes it", () => {
        for (const name of Object.keys(built.headers)) {
          expect(name).not.toMatch(/signature|hmac|token/);
        }
      });

      test("is recognisably a test, and holds nothing like a card or a secret", () => {
        expect(built.body).not.toMatch(/whsec_|sk_live|\b\d{13,19}\b.*card/);
        expect(built.body).not.toMatch(/\b4242424242424242\b/);
        expect(built.body).not.toContain('"livemode":true');
        if (fixture.provider === "stripe") {
          expect(body["livemode"]).toBe(false);
          expect(body["type"]).toBe(fixture.event);
        }
        if (fixture.provider === "shopify") {
          expect(built.headers["x-shopify-topic"]).toBe(fixture.event);
        }
        if (fixture.provider === "github") {
          expect(
            fixture.event.startsWith(built.headers["x-github-event"]!),
          ).toBe(true);
          // The hook's target is the repository the body names.
          expect(built.headers["x-github-hook-installation-target-id"]).toBe(
            String((body["repository"] as { readonly id: number }).id),
          );
        }
        // Every address is an example one.
        for (const email of built.body.match(/[\w.+-]+@[\w.-]+/g) ?? []) {
          expect(email).toMatch(/@example\.com$/);
        }
      });

      test("two builds share no identifier", () => {
        const again = build(fixture);
        const first = new Set(identifiers(body));
        const second = identifiers(JSON.parse(again.body));
        expect(first.size).toBeGreaterThan(0);
        expect(second.filter((id) => first.has(id))).toEqual([]);
      });
    });
  }
});

/** What a CI handler reads of a `workflow_run` body. */
const Side = Schema.Struct({ id: Schema.Number, name: Schema.String });
const decodeRun = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      action: Schema.String,
      workflow_run: Schema.Struct({
        id: Schema.Number,
        run_number: Schema.Number,
        run_attempt: Schema.Number,
        head_sha: Schema.String,
        check_suite_id: Schema.Number,
        path: Schema.String,
        status: Schema.String,
        conclusion: Schema.String,
        event: Schema.String,
        previous_attempt_url: Schema.NullOr(Schema.String),
        created_at: Schema.String,
        run_started_at: Schema.String,
        updated_at: Schema.String,
        pull_requests: Schema.Array(
          Schema.Struct({
            number: Schema.Number,
            head: Schema.Struct({ ref: Schema.String, repo: Side }),
            base: Schema.Struct({ ref: Schema.String, repo: Side }),
          }),
        ),
      }),
      repository: Schema.Struct({
        id: Schema.Number,
        full_name: Schema.String,
      }),
    }),
  ),
);

describe("GitHub's workflow run and its rerun", () => {
  const at = DateTime.makeUnsafe("2026-12-01T12:00:00Z");
  const bytes = new Uint8Array(1024).map((_, index) => (index * 37 + 11) % 256);
  const built = (event: string) => {
    const fixture = Fixtures.find("github", event);
    if (fixture._tag === "None") throw new Error(`No github ${event}`);
    const { headers, body } = fixture.value.build(Fresh.make(at, bytes));
    return { headers, body: decodeRun(body) };
  };
  const failure = built("workflow_run.completed");
  const rerun = built("workflow_run.completed.rerun");

  test("say what a CI handler reads: the event, the workflow, the attempt and how it ended", () => {
    for (const { headers, body } of [failure, rerun]) {
      expect(headers["x-github-event"]).toBe("workflow_run");
      expect(body).toMatchObject({
        action: "completed",
        workflow_run: {
          path: ".github/workflows/ci.yml",
          status: "completed",
          event: "pull_request",
        },
        repository: { full_name: "example-org/example-repo" },
      });
      // The run's pull request is on the repository the body names.
      expect(body.workflow_run.pull_requests[0]?.base.repo.id).toBe(
        body.repository.id,
      );
    }
    expect(failure.body.workflow_run).toMatchObject({
      run_attempt: 1,
      conclusion: "failure",
      previous_attempt_url: null,
    });
    expect(rerun.body.workflow_run).toMatchObject({
      run_attempt: 2,
      conclusion: "success",
    });
  });

  test("built from the same bytes, are the same run in two deliveries", () => {
    for (const key of [
      "id",
      "run_number",
      "head_sha",
      "check_suite_id",
    ] as const) {
      expect(rerun.body.workflow_run[key]).toBe(failure.body.workflow_run[key]);
    }
    expect(rerun.body.workflow_run.pull_requests).toEqual(
      failure.body.workflow_run.pull_requests,
    );
    expect(rerun.body.repository).toEqual(failure.body.repository);
    expect(rerun.body.workflow_run.previous_attempt_url).toEndWith(
      `/actions/runs/${failure.body.workflow_run.id}/attempts/1`,
    );
    expect(rerun.headers["x-github-delivery"]).not.toBe(
      failure.headers["x-github-delivery"],
    );
  });

  test("tell one history: made and failed, rerun a minute later, just passed", () => {
    const first = failure.body.workflow_run;
    const second = rerun.body.workflow_run;
    expect(first).toMatchObject({
      created_at: "2026-12-01T11:50:50Z",
      run_started_at: "2026-12-01T11:50:50Z",
      updated_at: "2026-12-01T11:55:02Z",
    });
    expect(second).toMatchObject({
      created_at: "2026-12-01T11:50:50Z",
      run_started_at: "2026-12-01T11:56:02Z",
      updated_at: "2026-12-01T12:00:00Z",
    });
  });
});

describe("Fixtures.eventHeader", () => {
  test("names the header a hand-written event of a provider needs", () => {
    expect(Fixtures.eventHeader("github", "workflow_job.completed")).toEqual(
      Option.some("x-github-event: workflow_job"),
    );
    expect(Fixtures.eventHeader("github", "star")).toEqual(
      Option.some("x-github-event: star"),
    );
    expect(Fixtures.eventHeader("shopify", "orders/updated")).toEqual(
      Option.some("x-shopify-topic: orders/updated"),
    );
    expect(Fixtures.eventHeader("stripe", "invoice.created")).toEqual(
      Option.none(),
    );
  });

  test("never makes a header of a name the provider would not send", () => {
    for (const name of [
      "Workflow_Job",
      "ci-failure",
      "workflow_job.completed.again",
      "workflow_job.",
      "1push",
      "push\r\nx-evil: 1",
      "a".repeat(65),
    ])
      expect(Fixtures.eventOf("github", name)).toEqual(Option.none());
    for (const name of ["orders", "orders/paid/now", "Orders/Paid"])
      expect(Fixtures.eventOf("shopify", name)).toEqual(Option.none());
    expect(Fixtures.eventHeaderName("github")).toEqual(
      Option.some("x-github-event"),
    );
    expect(Fixtures.eventHeaderName("polar")).toEqual(Option.none());
  });
});

describe("Fresh", () => {
  const at = DateTime.makeUnsafe("2026-12-01T12:00:00Z");

  test("writes the time as each provider does", () => {
    const fresh = Fresh.make(at, new Uint8Array([1, 2, 3]));
    expect(fresh.seconds).toBe(1_796_126_400);
    expect(fresh.iso).toBe("2026-12-01T12:00:00.000Z");
    expect(fresh.secondsAfter(60)).toBe(1_796_126_460);
    expect(fresh.isoBefore(252)).toBe("2026-12-01T11:55:48Z");
    // To the second, as GitHub writes a run's times.
    expect(
      Fresh.make(
        DateTime.makeUnsafe("2026-12-01T12:00:00.987Z"),
        new Uint8Array([1]),
      ).isoBefore(0),
    ).toBe("2026-12-01T12:00:00Z");
  });

  test("makes identifiers of the length asked, from the bytes given", () => {
    const bytes = new Uint8Array(64).map((_, index) => index * 7);
    const fresh = Fresh.make(at, bytes);
    expect(fresh.id("evt_")).toMatch(/^evt_[A-Za-z0-9]{24}$/);
    expect(fresh.hex(40)).toMatch(/^[0-9a-f]{40}$/);
    expect(String(fresh.digits(9))).toMatch(/^[1-9]\d{8}$/);
    expect(fresh.uuid()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    // The same bytes, the same values.
    expect(Fresh.make(at, bytes).id("evt_")).toBe(
      Fresh.make(at, bytes).id("evt_"),
    );
  });
});
