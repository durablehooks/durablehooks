/**
 * `dh tail`: follows the environment live until Ctrl-C, printing each
 * request as it arrives (with its verdict when its source verifies, and
 * why a held one was held), each held request checked again and what came
 * of it, each attempt that failed and will be retried,
 * each delivery as it settles, and each issue as it opens and is resolved. The environment tells it each change as it
 * is made, over a watcher's socket (`Tail.ts`); what each change prints is
 * decided in `TailRules.ts`, and this module says it, for a person.
 *
 * Stdout is one line per event; with `--json`, one `TailEvent` per line,
 * each part in the API's encoding. What it says about the connection goes
 * to stderr.
 */
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Console, DateTime, Effect, Option, Schema } from "effect";
import { Command } from "effect/cli";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import * as IssueFormat from "../IssueFormat.ts";
import {
  type ApiClient,
  client,
  describe,
  dh,
  environment,
  sessionEnded,
  target,
  tokenOf,
} from "../Dh.ts";
import { exitWith } from "../Failures.ts";
import * as RelayRules from "../RelayRules.ts";
import * as RequestFormat from "../RequestFormat.ts";
import * as Stopping from "../Stopping.ts";
import * as Tail from "../Tail.ts";
import * as TailRules from "../TailRules.ts";

const encodeEvent = Schema.encodeSync(Schema.toCodecJson(TailRules.TailEvent));

/** The line a person reads for an event, as of `now`. */
const lineOf = (event: TailRules.TailEvent, now: DateTime.Utc): string => {
  switch (event._tag) {
    case "Received":
      return RequestFormat.arrivalLine(event.request);
    case "CheckedAgain":
      return RequestFormat.checkedAgainLine(event);
    case "Retrying":
      return DeliveryFormat.retryLine(event.delivery, now);
    case "Settled":
      return DeliveryFormat.outcomeLine(event.delivery);
    case "IssueOpened":
      return IssueFormat.openedLine(event);
    case "IssueResolved":
      return IssueFormat.resolvedLine(event);
  }
};

/**
 * Reads what a row needs over the API. What it names being gone (the
 * environment was emptied since) prints nothing.
 */
const reader =
  (api: ApiClient, environmentId: EnvironmentId) => (show: TailRules.Show) => {
    switch (show._tag) {
      case "Request":
        return api.requests
          .get({ params: { environmentId, requestId: show.requestId } })
          .pipe(
            Effect.map((request) => Option.some(TailRules.received(request))),
            Effect.catchTag("RequestNotFound", () =>
              Effect.succeed(Option.none<TailRules.TailEvent>()),
            ),
          );
      case "Attempt":
        return api.deliveries
          .get({ params: { environmentId, deliveryId: show.deliveryId } })
          .pipe(
            Effect.map((detail) => TailRules.attempted(show, detail.delivery)),
            Effect.catchTag("DeliveryNotFound", () =>
              Effect.succeed(Option.none<TailRules.TailEvent>()),
            ),
          );
    }
  };

/** What a row that could not be read was about, for the line that says so. */
const subjectOf = (show: TailRules.Show): RequestId | DeliveryId =>
  show._tag === "Request" ? show.requestId : show.deliveryId;

export const tail = Command.make(
  "tail",
  {},
  Effect.fn(function* () {
    const root = yield* dh;
    const where = yield* target;
    const environmentId = yield* environment;
    const api = yield* client;
    // The ordinary call made before each connection: it is where a bad
    // credential or an environment that is not the caller's fails.
    const check = api.relay
      .presence({ params: { environmentId } })
      .pipe(Effect.asVoid, sessionEnded);
    const label = yield* describe(environmentId);
    let lostSince = false;

    const report = (event: Tail.Event): Effect.Effect<void> => {
      switch (event._tag) {
        case "Watching": {
          const said = event.again
            ? lostSince
              ? Console.error("Connected again.")
              : Effect.void
            : Console.error(
                `Watching ${label}, at ${where.api.url}: each request as it arrives (-->), each delivery as it settles and each attempt that will be retried (<--), and each issue as it opens (!!) and is resolved (ok). Press Ctrl-C to stop.`,
              );
          lostSince = false;
          return said;
        }
        case "Missed":
          return Console.error(TailRules.missedMessage);
        case "Lost":
          lostSince = true;
          return Console.error(
            `The connection was lost (${RelayRules.endingText(event.ending)}). Connecting again in ${Math.ceil(event.retryInMillis / 1000)}s.`,
          );
        case "Show":
          return Effect.flatMap(DateTime.now, (now) =>
            Console.log(
              root.json
                ? // One event per line, so a script can read them as they come.
                  JSON.stringify(encodeEvent(event.event))
                : lineOf(event.event, now),
            ),
          );
        case "Unread":
          return Console.error(
            `The API did not answer for ${subjectOf(event.show)}, so it is not shown.`,
          );
        case "Behind":
          return Console.error(TailRules.behindMessage);
      }
    };

    const stop = yield* Tail.run(
      {
        apiUrl: where.api.url,
        environmentId,
        token: tokenOf(where.credential),
        read: reader(api, environmentId),
        report,
      },
      check,
    ).pipe(sessionEnded, Stopping.untilCtrlC("Stopped watching."));
    yield* exitWith(TailRules.stopMessage(stop));
  }),
).pipe(
  Command.withDescription(
    "Watch the environment live: each request as it arrives, with its verdict when its source verifies, each attempt that failed and will be retried, each delivery as it settles, and each issue as it opens and is resolved, until Ctrl-C",
  ),
);
