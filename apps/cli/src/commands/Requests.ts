/**
 * `dh requests`: webhooks as the environment received them. `list` pages
 * through them newest first, each with its event type when it says one
 * and its verdict when it was checked (narrowed by one with
 * `--verification`), and the values at the paths `--field` names, and
 * with `--search` only those a search of their bodies and headers matches
 * (`SearchQuery.ts`, read here first, as the API reads it); `get` shows one with its check
 * step by step, its headers and body, `deliveries` what the routing made
 * of one, and `replay` sends one again to where routing sends its source
 * now. A held request is not replayed (`RequestHeld`, said in
 * `Failures.ts`): `verify` checks it again, or every held one, with what
 * its source says now, and delivers each that passes (`CheckAgain.ts`).
 */
import { RequestsGroup } from "@durablehooks/api/Api";
import * as RequestFields from "@durablehooks/api/RequestFields";
import * as RequestSearch from "@durablehooks/api/RequestSearch";
import { RequestOrigin } from "@durablehooks/delivery/domain/RequestOrigin";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import type { RequestCheck } from "@durablehooks/api/CheckAgain";
import { Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import * as CheckAgain from "../CheckAgain.ts";
import * as DeliveryFormat from "../DeliveryFormat.ts";
import {
  actedOnEnvironment,
  answerOf,
  client,
  dh,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as NextCommand from "../NextCommand.ts";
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
      Flag.withDescription("Filter by source"),
      Flag.optional,
    ),
    origin: Flag.Literals("origin", RequestOrigin.literals).pipe(
      Flag.withDescription("Filter by sender, outgoing or test"),
      Flag.optional,
    ),
    deliveries: Flag.Literals("deliveries", DeliveriesFilter.literals).pipe(
      Flag.withDescription("Filter by delivery state"),
      Flag.optional,
    ),
    verification: Flag.Literals(
      "verification",
      VerificationFilter.literals,
    ).pipe(
      Flag.withDescription("Filter by verdict (none: not checked)"),
      Flag.optional,
    ),
    since: Paging.since,
    field: Flag.String("field").pipe(
      Flag.withDescription(
        "JSON body path to show, such as data.object.amount (up to 3)",
      ),
      Flag.atLeast(0),
    ),
    search: Flag.String("search").pipe(
      Flag.withDescription(
        'Search bodies and headers: path:value, header.name:value, words or "quoted text" (newest 2000 per call)',
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({
    limit,
    before,
    source,
    deliveries,
    origin,
    verification,
    since,
    field,
    search,
  }) {
    // Refused here as the API would refuse them, before anything is asked.
    const fields = yield* Effect.fromResult(
      RequestFields.read(field.join(",")),
    );
    const terms = yield* Effect.fromResult(
      RequestSearch.read(Option.getOrUndefined(search)),
    );
    const environmentId = yield* environment;
    const api = yield* client;
    const page = yield* api.requests.list({
      params: { environmentId },
      query: {
        limit,
        before: Option.getOrUndefined(before),
        source: Option.getOrUndefined(source),
        deliveries: Option.getOrUndefined(deliveries),
        origin: Option.getOrUndefined(origin),
        verification: Option.getOrUndefined(verification),
        since: yield* Paging.sinceTime(since),
        fields: fields?.join(","),
        q: terms === undefined ? undefined : Option.getOrUndefined(search),
      },
    });
    yield* show(answerOf(endpoints.list), page, (shown) =>
      terms === undefined
        ? Paging.lines(shown, RequestFormat.listLine, "No requests yet.")
        : RequestFormat.searchLines(
            shown,
            RequestFormat.listLine,
            Option.isSome(before),
          ),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription("List requests, newest first"),
  Command.withAlias("ls"),
);

const get = Command.make(
  "get",
  { id: requestIdArgument("Request ID (req_...)") },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const request = yield* api.requests.get({
      params: { environmentId, requestId: id },
    });
    yield* show(answerOf(endpoints.get), request, RequestFormat.detail);
  }, sessionEnded),
).pipe(Command.withDescription("Show a request: its check, headers and body"));

const deliveries = Command.make(
  "deliveries",
  { id: requestIdArgument("Request ID (req_...)") },
  Effect.fn(function* ({ id }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const owed = yield* api.requests.deliveries({
      params: { environmentId, requestId: id },
    });
    yield* show(answerOf(endpoints.deliveries), owed, (all) =>
      all.length === 0
        ? "No deliveries (not routed)."
        : all.map(DeliveryFormat.detail).join("\n\n"),
    );
  }, sessionEnded),
).pipe(Command.withDescription("Show a request's deliveries and attempts"));

const replay = Command.make(
  "replay",
  {
    id: requestIdArgument("Request ID (req_...)"),
    destination: Flag.String("destination").pipe(
      Flag.withDescription("Replay only to this destination"),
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
    const next = NextCommand.forEnvironment(environmentId, yield* dh);
    yield* show(answerOf(endpoints.replay), replayed, (all) =>
      Replay.requestReplayed(all, destination, next.requestDeliveries(id)),
    );
  }, sessionEnded),
).pipe(
  Command.withShortDescription("Replay a request"),
  Command.withDescription(
    "Replay a request to every destination routing sends its source to now",
  ),
);

const verify = Command.make(
  "verify",
  {
    id: requestIdArgument("Held request ID (req_...)").pipe(Argument.optional),
    failed: Flag.Boolean("failed").pipe(
      Flag.withDescription("Check every held request again"),
      Flag.withDefault(false),
    ),
    source: Flag.String("source").pipe(
      Flag.withDescription("With --failed: only this source"),
      Flag.optional,
    ),
  },
  Effect.fn(function* (input) {
    const chosen = yield* Effect.fromResult(CheckAgain.choose(input));
    const environmentId = yield* environment;
    const api = yield* client;

    if (chosen._tag === "One") {
      const check = yield* api.requests.verify({
        params: { environmentId, requestId: chosen.id },
      });
      yield* actedOnEnvironment(environmentId);
      yield* show(answerOf(endpoints.verify), check, CheckAgain.one);
      if (CheckAgain.anyHeld([check])) {
        process.exitCode = 1;
      }
      return;
    }

    // A batch at a time, until the API says none is left. Each batch
    // starts below the last one's oldest, so it ends, even while some
    // stay held.
    const checked: Array<RequestCheck> = [];
    let before: RequestId | undefined;
    do {
      const batch = yield* api.requests.verifyHeld({
        params: { environmentId },
        payload: { source: Option.getOrUndefined(chosen.source), before },
      });
      checked.push(...batch.checked);
      before = batch.next ?? undefined;
    } while (before !== undefined);
    yield* actedOnEnvironment(environmentId);
    // Every batch, as one: what a single call would have answered had
    // there been no limit.
    yield* show(
      answerOf(endpoints.verifyHeld),
      { checked, next: null },
      (all) => CheckAgain.summary(all.checked, chosen.source),
    );
    if (CheckAgain.anyHeld(checked)) {
      process.exitCode = 1;
    }
  }, sessionEnded),
).pipe(
  Command.withShortDescription("Check held requests again"),
  Command.withDescription(
    "Check a held request again, or every one with --failed, with the source's secret now. Each that passes is delivered",
  ),
);

export const requests = Command.make("requests").pipe(
  Command.withDescription("Inspect, replay and check requests"),
  Command.withSubcommands([list, get, deliveries, replay, verify]),
);
