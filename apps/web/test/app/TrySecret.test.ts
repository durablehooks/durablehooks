/**
 * Testing a secret on a request's page (docs/signatures.md, "The
 * dashboard"): which scheme a secret is tried with, the service's own
 * check run in the browser against the request as it arrived, what the
 * form sends and keeps (a secret only ever redacted), setting one that
 * passed and checking the request again, and how the card shows the
 * provider it was checked as.
 */
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import * as Checks from "@durablehooks/signatures/domain/Check";
import { stripe } from "@durablehooks/signatures/domain/presets/Stripe";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { it } from "@durablehooks/testing/it";
import { describe, expect, test } from "bun:test";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect, Redacted, Result, Schema } from "effect";
import * as Trial from "../../src/app/domain/TrySecret.ts";
import * as Verdict from "../../src/app/domain/Verdict.ts";
import {
  CheckRequest,
  RequestPageMessage,
  RequestPageNoDeps,
} from "../../src/app/pages/requests/RequestPage.ts";
import {
  SetTriedSecret,
  TrySecret,
  TrySecretEvents,
  TrySecretMessage,
  TrySecretNoDeps,
  TrySecretOnRequest,
  trial,
} from "../../src/app/pages/requests/TrySecret.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { environmentId, requestId } from "./fixtures.ts";
import { checkedTimeline } from "./timelines.ts";
import {
  checkedAgain,
  checkedRequest,
  current,
  failures,
  passed,
  verdict,
} from "./verdicts.ts";

/** Routing whose `stripe` source verifies as `verify` says. */
const routingWith = (verify: unknown) =>
  new AppliedRouting({
    version: 1,
    appliedAt: null,
    definition: Schema.decodeUnknownSync(RoutingDefinition)({
      sources: { stripe: verify === undefined ? {} : { verify } },
      destinations: {},
      connections: [],
    }),
  });

/** Stripe's worked example, as a request held for the wrong secret. */
const example = new RequestDetail({
  id: requestId(1),
  environmentId,
  receivedAt: DateTime.makeUnsafe(stripe.example.at),
  method: "POST",
  path: "/stripe",
  query: "",
  source: "stripe",
  headers: { ...stripe.example.headers },
  body: new TextEncoder().encode(stripe.example.body),
  verification: verdict(failures.NoMatch),
  test: false,
});

describe("which scheme a secret is tried with", () => {
  test.each([
    [
      "routing's, as it says it now",
      routingWith({ as: "stripe", toleranceSeconds: 600 }),
      "stripe",
      { as: "stripe", toleranceSeconds: 600 },
    ],
    [
      "the request's own preset, before routing is read",
      undefined,
      "stripe",
      "stripe",
    ],
    [
      "the request's own preset, when routing no longer verifies it",
      routingWith(undefined),
      "stripe",
      "stripe",
    ],
    [
      "nothing, for a pattern routing no longer writes out",
      undefined,
      "hmac",
      null,
    ],
  ] as const)("%s", (_, routing, scheme, expected) => {
    expect(Trial.verifyFor({ routing, source: "stripe", scheme })).toEqual(
      expected,
    );
  });

  test.each([
    ["", "Paste the secret first."],
    [" whsec_x", "The secret starts or ends with a space. Remove it."],
    ["whsec_x", null],
  ])("a secret typed as %j", (typed, problem) => {
    expect(Trial.typedProblem(typed)).toBe(problem);
  });

  test("which button sent the form", () => {
    expect(Trial.intentOf("set")).toBe("set");
    expect(Trial.intentOf("try")).toBe("try");
    expect(Trial.intentOf("")).toBe("try");
  });
});

describe("how a scheme is shown, as its provider", () => {
  test.each([
    [
      "a preset, by its provider",
      "stripe" as const,
      {
        name: "stripe",
        title: "Stripe",
        caption:
          "Preset · HMAC signature in stripe-signature · within 5 minutes",
      },
    ],
    [
      "a preset with its tolerance changed",
      { as: "stripe", toleranceSeconds: 600 } as const,
      {
        name: "stripe",
        title: "Stripe",
        caption:
          "Preset · HMAC signature in stripe-signature · within 10 minutes",
      },
    ],
    [
      "a token, written out in routing",
      { as: "token", header: "x-hook-token" } as const,
      {
        name: "token",
        title: "Shared token",
        caption: "Configured in routing · Shared token in x-hook-token",
      },
    ],
  ] as const)("%s", (_, verify, shown) => {
    expect(Verdict.shownOf(verify)).toEqual(shown);
  });

  test.each([
    [
      "stripe",
      {
        name: "stripe",
        title: "Stripe",
        caption:
          "Preset · HMAC signature in stripe-signature · within 5 minutes",
      },
    ],
    [
      "hmac",
      {
        name: "hmac",
        title: "HMAC signature",
        caption: "Configured in routing",
      },
    ],
  ] as const)("a request checked as %s", (scheme, shown) => {
    expect(Verdict.checkedAs(scheme, passed())).toEqual(shown);
  });

  test("a request checked as a preset says the time its check allowed, never the preset's own", () => {
    // Routing allowed ten minutes: the request names only "stripe".
    const tenMinutes = Checks.matched(
      [
        ...passed().steps.filter(
          (step) =>
            step._tag !== "TimestampWithin" && step._tag !== "SignatureMatched",
        ),
        Checks.timestamp({
          header: "stripe-signature",
          signedSeconds: Math.floor(
            DateTime.toEpochMillis(DateTime.makeUnsafe(stripe.example.at)) /
              1000,
          ),
          at: DateTime.makeUnsafe(stripe.example.at),
          toleranceSeconds: 600,
        }).step,
      ],
      "signature",
      [current],
      current,
    );
    expect(Verdict.checkedAs("stripe", tenMinutes).caption).toBe(
      "Preset · HMAC signature in stripe-signature · within 10 minutes",
    );
    // A check that never read a timestamp says no time.
    expect(Verdict.checkedAs("stripe", failures.MissingHeader).caption).toBe(
      "Preset · HMAC signature in stripe-signature",
    );
  });
});

describe("trying a secret in the browser", () => {
  it.effect("the right secret verifies the request, as it arrived", () =>
    Effect.gen(function* () {
      const outcome = yield* trial(
        "stripe",
        Redacted.make(stripe.example.secret),
        example,
      );
      expect(Result.isSuccess(outcome)).toBe(true);
      if (Result.isSuccess(outcome)) {
        expect(outcome.success.verified).toBe(true);
        expect(Trial.trialLine(outcome.success, "stripe")).toEqual({
          passed: true,
          text: "This secret verifies this request.",
        });
      }
    }).pipe(Effect.provide(CryptoAtOnce)),
  );

  it.effect("a wrong one fails as the service would: no match", () =>
    Effect.gen(function* () {
      const outcome = yield* trial(
        "stripe",
        Redacted.make("whsec_not_the_one_wxyz"),
        example,
      );
      expect(Result.isSuccess(outcome)).toBe(true);
      if (Result.isSuccess(outcome)) {
        const reason = Verdict.reasonOf(outcome.success);
        expect(reason?._tag).toBe("NoMatch");
        expect(Trial.trialLine(outcome.success, "stripe")).toEqual({
          passed: false,
          text: "No signature matched the secret ending wxyz.",
        });
      }
    }).pipe(Effect.provide(CryptoAtOnce)),
  );

  it.effect("the arrival, never now, is what the time is read against", () =>
    Effect.gen(function* () {
      const late = new RequestDetail({
        ...example,
        receivedAt: DateTime.add(example.receivedAt, { hours: 1 }),
      });
      const outcome = yield* trial(
        "stripe",
        Redacted.make(stripe.example.secret),
        late,
      );
      expect(
        Result.isSuccess(outcome) && Verdict.reasonOf(outcome.success)?._tag,
      ).toBe("TimestampOutside");
    }).pipe(Effect.provide(CryptoAtOnce)),
  );
});

describe("the form that tests a secret", () => {
  const props = {
    environmentId,
    source: "stripe",
    scheme: "stripe",
    request: example,
    offerSet: true,
    pushed: false,
  };
  // Routing in force, which a secret is tried with.
  const sceneOf = (given: typeof props) =>
    HtmlScene.make(TrySecretNoDeps, given).pipe(
      Effect.map((s) => {
        s.loaded("routing", routingWith("stripe"));
        return s;
      }),
    );
  const storyOf = (given: typeof props) =>
    Story.make(TrySecretNoDeps, given).pipe(
      Effect.map((s) => {
        s.loaded("routing", routingWith("stripe"));
        return s;
      }),
    );

  it.effect(
    "reads the secret on submit, redacted, and tries it in the browser",
    () =>
      Effect.gen(function* () {
        const s = yield* sceneOf(props);
        // Where the secret goes is the ⓘ beside the field's label.
        s.expect(Locator.attr("for", "try-secret")).toHaveText("Test a secret");
        s.expect(Locator.attr("id", "try-secret")).toHaveAttribute(
          "type",
          "password",
        );
        s.fire(Locator.attr("data-slot", "try-secret"), "submit", {
          entries: [
            ["secret", "whsec_right"],
            ["intent", "try"],
          ],
        }).expectExact(TrySecretOnRequest);
        const args = s.pending[0]?.command.args as {
          readonly secret: Redacted.Redacted<string>;
        };
        expect(Redacted.isRedacted(args.secret)).toBe(true);
        expect(Redacted.value(args.secret)).toBe("whsec_right");
        s.resolve(
          TrySecretOnRequest,
          TrySecretMessage.CompletedTrySecret({ check: passed() }),
        );
        s.expect(Locator.attr("data-slot", "tried")).toHaveText(
          /This secret verifies this request\./,
        );
        s.expect(
          HtmlLocator.role("button", {
            name: "Set as stripe's secret and check again",
          }),
        ).toExist();
      }),
  );

  it.effect("says why a secret failed, and offers no set", () =>
    Effect.gen(function* () {
      const s = yield* sceneOf(props);
      s.fire(Locator.attr("data-slot", "try-secret"), "submit", {
        entries: [["secret", "whsec_wrong"]],
      }).expectExact(TrySecretOnRequest);
      s.resolve(
        TrySecretOnRequest,
        TrySecretMessage.CompletedTrySecret({ check: failures.NoMatch }),
      );
      s.expect(Locator.attr("data-slot", "tried")).toHaveText(
        /No signature matched the secret ending 9f2c, nor the previous one ending 1a2b/,
      );
      s.expect(
        HtmlLocator.role("button", {
          name: "Set as stripe's secret and check again",
        }),
      ).toBeAbsent();
    }),
  );

  it.effect("a request not held is never offered the set", () =>
    Effect.gen(function* () {
      const s = yield* sceneOf({
        ...props,
        offerSet: false,
      });
      s.fire(Locator.attr("data-slot", "try-secret"), "submit", {
        entries: [["secret", "whsec_right"]],
      }).expectExact(TrySecretOnRequest);
      s.resolve(
        TrySecretOnRequest,
        TrySecretMessage.CompletedTrySecret({ check: passed() }),
      );
      s.expect(
        HtmlLocator.role("button", {
          name: "Set as stripe's secret and check again",
        }),
      ).toBeAbsent();
    }),
  );

  it.effect("refuses an empty or padded secret without trying it", () =>
    Effect.gen(function* () {
      const story = yield* storyOf(props);
      story.send(
        TrySecretMessage.SubmittedTrySecretForm({
          secret: Redacted.make(" whsec_x"),
          intent: "try",
        }),
      );
      expect(story.pending).toEqual([]);
      expect(story.model.error).toMatch(/starts or ends with a space/);
    }),
  );

  it.effect(
    "sets the secret that passed, then tells the card to check again",
    () =>
      Effect.gen(function* () {
        const story = yield* storyOf(props);
        story
          .send(
            TrySecretMessage.SubmittedTrySecretForm({
              secret: Redacted.make("whsec_right"),
              intent: "set",
            }),
          )
          .expectExact(SetTriedSecret);
        // The secret it replaces stays accepted for a day beside it.
        expect(story.pending[0]?.command.args).toMatchObject({
          environmentId,
          source: "stripe",
          verify: "stripe",
          keepPreviousSeconds: 86_400,
          pushed: false,
        });
        story
          .resolve(SetTriedSecret, TrySecretMessage.SucceededSetTriedSecret())
          .emitted(TrySecretEvents.Saved());
      }),
  );

  it.effect(
    "a secret that no longer passes when set is said, and not set",
    () =>
      Effect.gen(function* () {
        const story = yield* storyOf(props);
        story
          .send(
            TrySecretMessage.SubmittedTrySecretForm({
              secret: Redacted.make("whsec_changed"),
              intent: "set",
            }),
          )
          .expectExact(SetTriedSecret);
        story.resolve(
          SetTriedSecret,
          TrySecretMessage.CompletedTrySecret({ check: failures.NoMatch }),
        );
        expect(story.model.tried?.verified).toBe(false);
        expect(story.current.emitted).toEqual([]);
      }),
  );

  it.effect(
    "before routing is read, a secret that passed is not offered the set, which would check it only with the scheme the request was checked as",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(TrySecretNoDeps, props);
        s.keepPending("routing");
        s.fire(Locator.attr("data-slot", "try-secret"), "submit", {
          entries: [["secret", "whsec_right"]],
        }).expectExact(TrySecretOnRequest);
        s.resolve(
          TrySecretOnRequest,
          TrySecretMessage.CompletedTrySecret({ check: passed() }),
        );
        const set = HtmlLocator.role("button", {
          name: "Set as stripe's secret and check again",
        });
        s.expect(set).toBeAbsent();
        s.loaded("routing", routingWith("stripe"));
        s.expect(set).toExist();

        const story = yield* Story.make(TrySecretNoDeps, props);
        story.keepPending("routing");
        story
          .send(
            TrySecretMessage.SubmittedTrySecretForm({
              secret: Redacted.make("whsec_right"),
              intent: "set",
            }),
          )
          .expectExact(TrySecretOnRequest);
        story.resolve(
          TrySecretOnRequest,
          TrySecretMessage.CompletedTrySecret({ check: passed() }),
        );
      }),
  );

  it.effect("without a held request, the set button's intent only tries", () =>
    Effect.gen(function* () {
      const story = yield* storyOf({
        ...props,
        offerSet: false,
      });
      story
        .send(
          TrySecretMessage.SubmittedTrySecretForm({
            secret: Redacted.make("whsec_right"),
            intent: "set",
          }),
        )
        .expectExact(TrySecretOnRequest);
      story.resolve(
        TrySecretOnRequest,
        TrySecretMessage.CompletedTrySecret({ check: passed() }),
      );
    }),
  );
});

describe("the tester on a request's Verification card", () => {
  const props = {
    route: AppRoute.Request({
      params: { environmentId, requestId: requestId(1) },
    }),
    now: DateTime.makeUnsafe("2026-11-27T12:00:00Z"),
    ingest: "https://in.acme.test/in/k3x9",
    environment: "production",
    local: true,
    freshness: "polling" as const,
    workspaceId: null,
    layout: "page" as const,
  };
  const trialSlot = Locator.attr("data-slot", "trial");

  for (const tag of ["NoSecret", "NoMatch"] as const) {
    it.effect(`held for ${tag}: offered, and a set checks it again`, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        s.loaded("request", checkedRequest(verdict(failures[tag]))).loaded(
          "timeline",
          checkedTimeline(verdict(failures[tag])),
        );
        s.expect(trialSlot).toExist();
        s.childEmit(TrySecret, TrySecretEvents.Saved()).expectExact(
          CheckRequest,
        );
        s.resolve(
          CheckRequest,
          RequestPageMessage.SucceededCheckRequest({
            check: checkedAgain("verified", verdict(passed()), 1),
          }),
        );
        s.expect(Locator.attr("data-slot", "checked-again")).toHaveText(
          /Verified, queued for delivery/,
        );
      }),
    );
  }

  for (const tag of [
    "MissingHeader",
    "MalformedHeader",
    "TimestampOutside",
  ] as const) {
    it.effect(`held for ${tag}: not offered, since no secret helps`, () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, props);
        s.loaded("request", checkedRequest(verdict(failures[tag]))).loaded(
          "timeline",
          checkedTimeline(verdict(failures[tag])),
        );
        s.expect(trialSlot).toBeAbsent();
      }),
    );
  }

  it.effect("verified: nothing to test", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RequestPageNoDeps, props);
      s.loaded("request", checkedRequest(verdict(passed()))).loaded(
        "timeline",
        checkedTimeline(verdict(passed())),
      );
      s.expect(trialSlot).toBeAbsent();
      s.expect(Locator.attr("data-slot", "terminal")).toBeAbsent();
    }),
  );

  it.effect("names the provider it was checked as, and what it checks", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(RequestPageNoDeps, props);
      s.loaded("request", checkedRequest(verdict(failures.NoMatch))).loaded(
        "timeline",
        checkedTimeline(verdict(failures.NoMatch)),
      );
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "verification"),
          Locator.attr("data-slot", "provider"),
        ),
      ).toHaveText(
        /Stripe.*Preset · HMAC signature in stripe-signature · within 5 minutes/,
      );
      s.expect(
        Locator.inside(
          Locator.attr("data-slot", "terminal"),
          HtmlLocator.role("link", { name: "CLI docs" }),
        ),
      ).toHaveAttribute("href", "/docs/cli#verifying-signatures");
    }),
  );

  it.effect(
    "in the panel beside a list, a held request has the same card, its trial and Check again, and its timeline says it was held",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(RequestPageNoDeps, {
          ...props,
          layout: "panel" as const,
        });
        s.loaded("request", checkedRequest(verdict(failures.NoSecret))).loaded(
          "timeline",
          checkedTimeline(verdict(failures.NoSecret)),
        );
        s.expect(Locator.attr("data-slot", "verification")).toExist();
        s.expect(trialSlot).toExist();
        s.expect(Locator.attr("data-slot", "terminal")).toExist();
        // The timeline says it was held, and Deliver skipped, where its
        // lanes would be.
        const list = Locator.attr("data-slot", "timeline-list");
        s.expect(
          Locator.inside(
            list,
            HtmlLocator.role("button", { name: "Verify: Held" }),
          ),
        ).toExist();
        s.expect(
          Locator.inside(list, Locator.attr("data-slot", "nothing-delivered")),
        ).toHaveText(/Skipped/);
        s.expect(
          HtmlLocator.role("button", {
            name: "Replay request to all its destinations",
          }),
        ).toBeAbsent();
        s.childEmit(TrySecret, TrySecretEvents.Saved()).expectExact(
          CheckRequest,
        );
        s.resolve(
          CheckRequest,
          RequestPageMessage.SucceededCheckRequest({
            check: checkedAgain("verified", verdict(passed()), 1),
          }),
        );
      }),
  );
});
