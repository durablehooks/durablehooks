/** A valid provider signature is separate from the response at each app.
 * In particular the successful receiver of a fan-out must not be replayed
 * to recover a different one. */
import { expect } from "bun:test";
import { Timeline, TimelineRequest } from "@durablehooks/api/Timeline";
import { it } from "@durablehooks/testing/it";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene } from "@effect/ui/testing";
import { Effect } from "effect";
import { SetupReplay } from "../../src/app/pages/setup/SetupReplay.ts";
import { SourceDeliveryNoDeps } from "../../src/app/pages/sources/SourceDelivery.ts";
import { retrying } from "./timelines.ts";
import { requestId } from "./fixtures.ts";

const timeline = retrying();
const { request } = timeline;
const props = {
  environmentId: request.environmentId,
  requestId: request.id,
  source: "stripe",
  destinations: ["api-prod", "billing", "new-app"],
};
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
      s.loaded("timeline", timeline);
      s.expect(Locator.attr("data-destination", "api-prod")).toHaveText(
        /Delivered.*200/,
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
        );
        expect(Scene.children(s.view, SetupReplay)).toHaveLength(0);
        s.expect(Locator.attr("data-destination", "api-prod")).toBeAbsent();
      }
    }),
);
