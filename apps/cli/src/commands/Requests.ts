/**
 * `dh requests`: webhooks as the environment received them. `list` pages
 * through them newest first, each with its verdict when it was checked
 * (narrowed by one with `--verification`), `get` shows one with its check
 * step by step, its headers and body, `deliveries` what the routing made
 * of one, and `replay` sends one again to where routing sends its source
 * now. A held request is not replayed (`RequestHeld`, said in
 * `Failures.ts`).
 */
import { RequestsGroup } from "@durablehooks/api/Api";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import {
  actedOnEnvironment,
  answerOf,
  client,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as Paging from "../Paging.ts";
import * as Replay from "../Replay.ts";
import * as RequestFormat from "../RequestFormat.ts";

const { endpoints } = RequestsGroup;

const requestIdArgument = (description: string) =>
  Argument.String("request-id").pipe(
    Argument.withDescription(description),
    Argument.withSchema(RequestId),
  );

const list = Command.make(
  "list",
  {
    limit: Paging.limit,
    before: Paging.before("requests", RequestId),
    source: Flag.String("source").pipe(
      Flag.withDescription("Show only requests from this source"),
      Flag.optional,
    ),
    deliveries: Flag.Literals("deliveries", DeliveriesFilter.literals).pipe(
      Flag.withDescription(
        "Show only requests with a delivery that failed, or one still pending, or with none",
      ),
      Flag.optional,
    ),
    verification: Flag.Literals(
      "verification",
      VerificationFilter.literals,
    ).pipe(
      Flag.withDescription(
        "Show only requests verified, failed verification (held or delivered anyway), or not checked (none)",
      ),
      Flag.optional,
    ),
    since: Paging.since,
  },
  Effect.fn(function* ({
    limit,
    before,
    source,
    deliveries,
    verification,
    since,
  }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const page = yield* api.requests.list({
      params: { environmentId },
      query: {
        limit,
        before: Option.getOrUndefined(before),
        source: Option.getOrUndefined(source),
        deliveries: Option.getOrUndefined(deliveries),
        verification: Option.getOrUndefined(verification),
        since: yield* Paging.sinceTime(since),
      },
    });
    yield* show(answerOf(endpoints.list), page, (shown) =>
      Paging.lines(shown, RequestFormat.summaryLine, "No requests yet."),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "List received requests, newest first, each with its verdict when its source verifies",
  ),
  Command.withAlias("ls"),
);

const get = Command.make(
  "get",
  { id: requestIdArgument("The request to show, such as req_01...") },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const request = yield* api.requests.get({
      params: { environmentId, requestId: id },
    });
    yield* show(answerOf(endpoints.get), request, RequestFormat.detail);
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Show one request with its check step by step, its headers and body",
  ),
);

const deliveries = Command.make(
  "deliveries",
  { id: requestIdArgument("The request, such as req_01...") },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const owed = yield* api.requests.deliveries({
      params: { environmentId, requestId: id },
    });
    yield* show(answerOf(endpoints.deliveries), owed, (all) =>
      all.length === 0
        ? "No deliveries: no connection sent this request anywhere."
        : all.map(DeliveryFormat.detail).join("\n\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Show every delivery a request was given, with their attempts",
  ),
);

const replay = Command.make(
  "replay",
  {
    id: requestIdArgument("The request to replay, such as req_01..."),
    destination: Flag.String("destination").pipe(
      Flag.withDescription(
        "Replay it only to this destination, of those routing sends its source to",
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({ id, destination }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const replayed = yield* api.requests.replay({
      params: { environmentId, requestId: id },
      payload: { destination: Option.getOrUndefined(destination) },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.replay), replayed, (all) =>
      Replay.requestReplayed(all, destination),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Replay a request to where routing sends its source now: each delivery is attempted again, and one is created for a destination it has none for",
  ),
);

export const requests = Command.make("requests").pipe(
  Command.withDescription("Webhooks as they were received"),
  Command.withSubcommands([list, get, deliveries, replay]),
);
