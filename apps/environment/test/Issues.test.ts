/**
 * Issues (docs/definition.md, "Issues"), as the object keeps them: a
 * destination's failures of one kind grouped as they are recorded, counted
 * by attempt and by delivery, resolved by the next delivery to it that
 * succeeds, and acknowledged and resolved by hand, by `anyone` with
 * sign-in off, as the API labels them. On the harness
 * (`support/ObjectHarness.ts`), each delivery tried on the schedule's own
 * waits until it fails.
 */
import { expect } from "bun:test";
import * as RetrySchedule from "@durablehooks/delivery/domain/RetrySchedule";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { it } from "@durablehooks/testing/it";
import { Effect } from "effect";
import * as Destinations from "./support/Destinations.ts";
import * as ObjectHarness from "./support/ObjectHarness.ts";
import { routingTo, urlOf } from "./support/Routes.ts";

/** How many times a destination that never succeeds is tried. */
const attemptsUntilFailed = RetrySchedule.defaultWaits.length + 1;

/** A page as the API asks for one when told no size. */
const limit = 50;

it.effect(
  "a failing destination opens an issue, its failures count in it, and a success resolves it",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(
        routingTo({ app: urlOf("app"), fine: urlOf("fine") }),
      );
      h.destinations.answer(
        urlOf("app"),
        Destinations.status(500, { body: "still broken" }),
      );
      h.destinations.answer(urlOf("fine"), Destinations.ok);
      const issuesOf = (state?: "open" | "resolved" | "live") =>
        h.client.listIssues(state === undefined ? { limit } : { limit, state });

      // Two webhooks, each tried until it fails.
      const first = yield* h.receive("/stripe");
      const second = yield* h.receive("/stripe");
      const failing = [first, second].map(
        (received) => received.deliveries[0]!,
      );
      for (const deliveryId of [...first.deliveries, ...second.deliveries]) {
        yield* h.settled(deliveryId);
      }

      const opened = yield* issuesOf("open");
      expect(opened.items).toHaveLength(1);
      const [issue] = opened.items;
      expect(issue).toMatchObject({
        destination: "app",
        kind: "500",
        state: "open",
        attemptsFailed: attemptsUntilFailed * 2,
        deliveriesAffected: 2,
        acknowledged: null,
        resolved: null,
        last: { failure: { _tag: "Responded", status: 500 } },
      });
      expect(failing).toContain(issue!.last.deliveryId);
      expect(opened.live).toEqual({ count: 1, more: false });

      // It answers again: the next delivery that succeeds resolves it.
      h.destinations.answer(
        urlOf("app"),
        Destinations.status(200, { body: "fixed" }),
      );
      yield* h.client.replayDelivery(failing[0]!, "anyone");
      yield* h.settled(failing[0]!);

      const resolved = yield* h.client.getIssue(issue!.id);
      expect(resolved.state).toBe("resolved");
      expect(resolved.resolved).toMatchObject({
        _tag: "Delivered",
        deliveryId: failing[0],
      });
      expect((yield* issuesOf("live")).items).toEqual([]);
      expect(
        (yield* issuesOf("resolved")).items.map((each) => each.id),
      ).toEqual([issue!.id]);
    }),
);

it.effect(
  "an issue is acknowledged and resolved by hand, and one that is not there is not found",
  () =>
    Effect.gen(function* () {
      const h = yield* ObjectHarness.make();
      yield* h.client.applyRouting(routingTo({ app: urlOf("app") }));
      h.destinations.answer(
        urlOf("app"),
        Destinations.status(500, { body: "not today" }),
      );
      const received = yield* h.receive("/stripe");
      yield* h.settled(received.deliveries[0]!);
      const [issue] = (yield* h.client.listIssues({ limit })).items;
      if (issue === undefined) throw new Error("no issue was opened");
      const issueId = issue.id;

      const acknowledged = yield* h.client.acknowledgeIssue(issueId, "anyone");
      const resolved = yield* h.client.resolveIssue(issueId, "anyone");
      // Past that, each answers it as it is.
      const again = yield* h.client.acknowledgeIssue(issueId, "anyone");
      const missing = yield* h.client
        .getIssue(IssueId.make("iss_01JDK3V8Q2Z5X7W9B4N6M0R1TC"))
        .pipe(Effect.flip);

      expect(acknowledged.state).toBe("acknowledged");
      expect(acknowledged.acknowledged?.by).toBe("anyone");
      expect(resolved.state).toBe("resolved");
      expect(resolved.resolved).toMatchObject({ _tag: "ByHand", by: "anyone" });
      expect(resolved.acknowledged?.by).toBe("anyone");
      expect(again).toEqual(resolved);
      expect(missing).toMatchObject({ _tag: "IssueNotFound" });
      expect(
        (yield* h.client.listIssues({ limit, state: "live" })).live,
      ).toEqual({ count: 0, more: false });
    }),
);
