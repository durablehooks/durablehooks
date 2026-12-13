/**
 * `dh tail`: follows the environment live until Ctrl-C, printing each
 * request as it arrives (with its verdict when its source verifies, and
 * why a held one was held), each held request checked again and what came
 * of it, each attempt that failed and will be retried,
 * each delivery as it settles or is cancelled, and each issue as it opens and is resolved. The environment tells it each change as it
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
import { Console, Effect, Option, Schema } from "effect";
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
import * as ShownUrl from "../ShownUrl.ts";
import * as Stopping from "../Stopping.ts";
import * as Tail from "../Tail.ts";
import * as TailRules from "../TailRules.ts";

const encodeEvent = Schema.encodeSync(Schema.toCodecJson(TailRules.TailEvent));

/** The line a person reads for an event. */
const lineOf = (event: TailRules.TailEvent): string => {
  switch (event._tag) {
    case "Received":
      return RequestFormat.arrivalLine(event.request);
    case "CheckedAgain":
      return RequestFormat.checkedAgainLine(event);
    case "Retrying":
      return DeliveryFormat.retryLine(event.delivery);
    case "Settled":
      return DeliveryFormat.outcomeLine(event.delivery);
    case "IssueOpened":
      return IssueFormat.openedLine(event);
    case "IssueResolved":
      return IssueFormat.resolvedLine(event);
    case "DeliveryCancelled":
      return DeliveryFormat.cancelledLine(event);
  }
};

/**
 * Reads what a row needs over the API. What it names being gone (the
 * environment was emptied since) prints nothing. An attempt's delivery is
 * read only for where it went, on a row from before that was kept: what
 * the attempt did is the row's.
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
          .get({
            params: { environmentId, deliveryId: show.attempt.deliveryId },
          })
          .pipe(
            Effect.map((detail) =>
              Option.some(TailRules.attempted(show, detail.delivery)),
            ),
            Effect.catchTag("DeliveryNotFound", () =>
              Effect.succeed(Option.none<TailRules.TailEvent>()),
            ),
          );
    }
  };

/** What a row that could not be read was about, for the line that says so. */
const subjectOf = (show: TailRules.Show): RequestId | DeliveryId =>
  show._tag === "Request" ? show.requestId : show.attempt.deliveryId;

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
              ? Console.error("Reconnected.")
              : Effect.void
            : Console.error(
                `Watching ${label} at ${ShownUrl.shown(where.api.url)}. Ctrl-C to stop.`,
              );
          lostSince = false;
          return said;
        }
        case "Missed":
          return Console.error(TailRules.missedMessage);
        case "Lost":
          lostSince = true;
          return Console.error(
            RelayRules.lostLine(event.ending, event.retryInMillis),
          );
        case "Show":
          return Console.log(
            root.json
              ? // One event per line, so a script can read them as they come.
                JSON.stringify(encodeEvent(event.event))
              : lineOf(event.event),
          );
        case "Unread":
          return Console.error(
            `Skipped ${subjectOf(event.show)}: the API did not answer.`,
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
  Command.withShortDescription("Stream activity live"),
  Command.withDescription(
    "Stream requests, deliveries and issues as they happen, until Ctrl-C",
  ),
);
