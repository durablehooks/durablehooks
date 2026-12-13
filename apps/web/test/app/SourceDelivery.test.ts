/** A valid provider signature is separate from the response at each app.
 * In particular the successful receiver of a fan-out must not be replayed
 * to recover a different one. A response is from one past attempt: when
 * routing has since pointed its destination elsewhere, the row says it
 * went to a previous URL, without ever showing either URL. */
import { expect } from "bun:test";
import { Timeline, TimelineRequest } from "@durablehooks/api/Timeline";
import { it } from "@durablehooks/testing/it";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene } from "@effect/ui/testing";
import { Effect } from "effect";
import { Failure } from "../../src/app/services/Failure.ts";
import { SetupReplay } from "../../src/app/pages/setup/SetupReplay.ts";
import { SourceDeliveryNoDeps } from "../../src/app/pages/sources/SourceDelivery.ts";
import { retrying } from "./timelines.ts";
import { requestId, routing } from "./fixtures.ts";

const timeline = retrying();
const { request } = timeline;
const props = {
  environmentId: request.environmentId,
  requestId: request.id,
  source: "stripe",
  destinations: ["api-prod", "billing", "new-app"],
};
/** Routing where each destination still points where it was sent. */
const unchanged = routing({
  destinations: {
    "api-prod": { url: "https://api.acme.io/webhooks/stripe" },
    billing: { url: "https://billing.acme.io/hooks" },
    "new-app": { url: "https://new.acme.io/in" },
  },
  connections: [
    { source: "stripe", destination: "api-prod" },
    { source: "stripe", destination: "billing" },
    { source: "stripe", destination: "new-app" },
  ],
});
/** `dh apply` kept the names and changed where api-prod and billing go. */
const moved = routing({
  destinations: {
    "api-prod": {
      url: "https://deploy:hunter2@api.acme.io/new?token=tok_live_9",
    },
    billing: { url: "https://billing.acme.io/hooks/v2" },
    "new-app": { url: "https://new.acme.io/in" },
  },
  connections: [
    { source: "stripe", destination: "api-prod" },
    { source: "stripe", destination: "billing" },
    { source: "stripe", destination: "new-app" },
  ],
});
const failed = new Timeline({
  ...timeline,
  lanes: timeline.lanes.map((lane) =>
    lane.destination === "billing"
      ? { ...lane, status: "failed" as const }
      : lane,
  ),
});

it.effect(
  "shows app acceptance, pending work and a newly added destination separately",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SourceDeliveryNoDeps, props);
      s.loaded("timeline", timeline).loaded("routing", unchanged);
      s.expect(Locator.attr("data-destination", "api-prod")).toHaveText(
        "api-prodDelivered · 200",
      );
      s.expect(Locator.attr("data-destination", "api-prod")).toHaveAttribute(
        "data-sent-to",
        "current",
      );
      s.expect(Locator.attr("data-destination", "billing")).toHaveText(
        /Retrying/,
      );
      s.expect(Locator.attr("data-destination", "new-app")).toHaveText(
        /No delivery/,
      );
      s.expect(Locator.attr("data-destination", "kai-laptop")).toBeAbsent();
      expect(Scene.children(s.view, SetupReplay)).toHaveLength(0);
      s.loaded("timeline", failed);
      const replays = Scene.children(s.view, SetupReplay);
      expect(replays).toHaveLength(1);
      expect(replays[0]?.props).toMatchObject({
        environmentId: props.environmentId,
        requestId: request.id,
        destination: "billing",
        deliveryId: failed.lanes.find((lane) => lane.destination === "billing")
          ?.deliveryId,
      });
      s.expect(Locator.attr("data-destination", "billing")).toHaveText(
        /Failed.*500/,
      );
    }),
);

it.effect(
  "a mismatched or synthetic timeline cannot supply a replay control",
  () =>
    Effect.gen(function* () {
      for (const data of [
        { test: true },
        { id: requestId(5) },
        { source: "another" },
      ]) {
        const s = yield* HtmlScene.make(SourceDeliveryNoDeps, props);
        s.loaded(
          "timeline",
          new Timeline({
            ...failed,
            request: new TimelineRequest({ ...request, ...data }),
          }),
        ).loaded("routing", unchanged);
        expect(Scene.children(s.view, SetupReplay)).toHaveLength(0);
        s.expect(Locator.attr("data-destination", "api-prod")).toBeAbsent();
      }
    }),
);

it.effect(
  "a response sent before routing moved its destination is said to be from a previous URL",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SourceDeliveryNoDeps, props);
      s.loaded("timeline", failed).loaded("routing", moved);
      const row = (destination: string) =>
        Locator.attr("data-destination", destination);
      s.expect(row("api-prod")).toHaveText(
        "api-prodDelivered · 200 · sent to a previous URL",
      );
      s.expect(row("api-prod")).toHaveAttribute("data-sent-to", "previous");
      s.expect(row("billing")).toHaveText(
        /Failed.*500 · sent to a previous URL/,
      );
      s.expect(row("new-app")).toHaveText(/No delivery/);
      // Neither URL is shown, nor any part of one: its credentials, path
      // or query.
      for (const part of [
        "acme.io",
        "hunter2",
        "deploy:",
        "tok_live_9",
        "/new",
        "/webhooks/stripe",
        "/hooks",
      ]) {
        s.expect(Locator.text(part)).toBeAbsent();
      }
    }),
);

it.effect(
  "a pending delivery goes where routing points next, so it is not marked",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SourceDeliveryNoDeps, props);
      s.loaded("timeline", timeline).loaded("routing", moved);
      s.expect(Locator.attr("data-destination", "billing")).toHaveText(
        "billingRetrying · attempt 3 next",
      );
      s.expect(Locator.attr("data-destination", "billing")).toHaveAttribute(
        "data-sent-to",
        false,
      );
    }),
);

it.effect(
  "when where it was sent cannot be compared, the response is said to be from then",
  () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SourceDeliveryNoDeps, props);
      // Routing could not be read.
      s.loaded("timeline", timeline).loadFailed(
        "routing",
        new Failure({
          reason: "unreachable",
          message: "Durablehooks could not be reached. Try again.",
        }),
      );
      s.expect(Locator.attr("data-destination", "api-prod")).toHaveText(
        "api-prodDelivered · 200 · URL may have changed since",
      );
      s.expect(Locator.attr("data-destination", "api-prod")).toHaveAttribute(
        "data-sent-to",
        "unknown",
      );
      // An attempt from before where it went was kept.
      const unkept = new Timeline({
        ...timeline,
        lanes: timeline.lanes.map((lane) => ({
          ...lane,
          steps: lane.steps.map((step) =>
            step._tag === "Attempt" ? { ...step, url: null } : step,
          ),
        })),
      });
      const t = yield* HtmlScene.make(SourceDeliveryNoDeps, props);
      t.loaded("timeline", unkept).loaded("routing", unchanged);
      t.expect(Locator.attr("data-destination", "api-prod")).toHaveText(
        "api-prodDelivered · 200 · URL may have changed since",
      );
    }),
);
