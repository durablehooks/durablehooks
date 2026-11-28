/**
 * `dh tail`: watches the environment until Ctrl-C, printing each request as
 * it arrives, each attempt that failed and will be retried, and each
 * delivery as it settles. It asks the list endpoints
 * again every `--interval`; what is new each time is decided in `Tail.ts`.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { maxPageSize } from "@durablehooks/delivery/application/PageSize";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Console, DateTime, Duration, Effect, Option, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import {
  client,
  describe,
  dh,
  environment,
  sessionEnded,
  target,
} from "../Dh.ts";
import * as RequestFormat from "../RequestFormat.ts";
import * as Stopping from "../Stopping.ts";
import * as Tail from "../Tail.ts";

/** How often tail looks, in milliseconds: no more than ten times a second. */
const Interval = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(100, {
    message: "Expected at least 100 milliseconds",
  }),
);

const encodeEvent = Schema.encodeSync(Schema.toCodecJson(Tail.TailEvent));

/** The line a person reads for an event, as of `now`. */
const lineOf = (event: Tail.TailEvent, now: DateTime.Utc): string => {
  switch (event._tag) {
    case "Received":
      return RequestFormat.arrivalLine(event.request);
    case "Retrying":
      return DeliveryFormat.retryLine(event.delivery, now);
    case "Settled":
      return DeliveryFormat.outcomeLine(event.delivery);
  }
};

const printEvent = Effect.fnUntraced(function* (
  event: Tail.TailEvent,
  json: boolean,
) {
  yield* Console.log(
    json
      ? // One event per line, so a script can read them as they come.
        JSON.stringify(encodeEvent(event))
      : lineOf(event, yield* DateTime.now),
  );
});

export const tail = Command.make(
  "tail",
  {
    interval: Flag.Int("interval").pipe(
      Flag.withDescription(
        "How often to look for what is new, in milliseconds (at least 100)",
      ),
      Flag.withSchema(Interval),
      Flag.withDefault(1000),
    ),
  },
  Effect.fn(
    function* ({ interval }) {
      const root = yield* dh;
      const environmentId = yield* environment;
      const api = yield* client;
      const params = { environmentId };
      const pause = Duration.millis(interval);

      const requestsSince = (mark: string | null) =>
        Tail.newerThan(
          (before: RequestId | undefined) =>
            api.requests.list({
              params,
              query: { limit: maxPageSize, before },
            }),
          mark,
        );
      const deliveriesSince = (mark: string | null) =>
        Tail.newerThan(
          (before: DeliveryId | undefined) =>
            api.deliveries.list({
              params,
              query: { limit: maxPageSize, before },
            }),
          mark,
        );
      const followed = (deliveryId: DeliveryId) =>
        api.deliveries.get({ params: { ...params, deliveryId } }).pipe(
          Effect.map((detail): Option.Option<Delivery> =>
            Option.some(detail.delivery),
          ),
          Effect.catchTag("DeliveryNotFound", () =>
            Effect.succeed(Option.none<Delivery>()),
          ),
        );

      const [firstRequests, firstDeliveries] = yield* Effect.all([
        api.requests.list({ params, query: { limit: 1 } }),
        api.deliveries.list({ params, query: { limit: 1 } }),
      ]);
      let seen = Tail.start(firstRequests.items, firstDeliveries.items);
      const { api: where } = yield* target;
      yield* Console.error(
        `Watching ${yield* describe(environmentId)}, at ${where.url}: each request as it arrives (-->), each delivery as it settles and each attempt that will be retried (<--). Press Ctrl-C to stop.`,
      );

      while (true) {
        yield* Effect.sleep(pause);
        const following = Tail.toFollow(seen);
        // Deliveries before requests: a delivery is stored in the same
        // transaction as its request, so every delivery found here has its
        // request in the look that follows, and is never shown before it.
        const [deliveries, asked] = yield* Effect.all(
          [
            deliveriesSince(following.seen.lastDelivery),
            Effect.forEach(following.ask, followed, {
              concurrency: Tail.followPerLook,
            }),
          ],
          { concurrency: "unbounded" },
        );
        const requests = yield* requestsSince(following.seen.lastRequest);
        const observed = Tail.observe(following.seen, requests, [
          ...deliveries,
          ...asked.flatMap(Option.toArray),
        ]);
        seen = observed.seen;
        for (const event of observed.events) {
          yield* printEvent(event, root.json);
        }
      }
    },
    sessionEnded,
    Stopping.untilCtrlC("Stopped watching."),
  ),
).pipe(
  Command.withDescription(
    "Watch the environment: each request as it arrives, each attempt that failed and will be retried, and each delivery as it settles, until Ctrl-C",
  ),
);
