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
    field: Flag.String("field").pipe(
      Flag.withDescription(
        "A path into each JSON body to show after its line, such as data.object.amount. Repeat it for up to three",
      ),
      Flag.atLeast(0),
    ),
    search: Flag.String("search").pipe(
      Flag.withDescription(
        'Show only requests every term matches: path:value for a field of the JSON body, header.name:value for a header, words or "quoted text" anywhere in the body or headers. A call searches the newest 2000 at most, and says the --before that goes on',
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({
    limit,
    before,
    source,
    deliveries,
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
  Command.withDescription(
    "List received requests, newest first, each with its event type and its verdict when its source verifies",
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

const verify = Command.make(
  "verify",
  {
    id: requestIdArgument(
      "The held request to check again, such as req_01...",
    ).pipe(Argument.optional),
    failed: Flag.Boolean("failed").pipe(
      Flag.withDescription(
        "Check every held request again, instead of one, until none is left to check",
      ),
      Flag.withDefault(false),
    ),
    source: Flag.String("source").pipe(
      Flag.withDescription("With --failed: only those from this source"),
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
  Command.withDescription(
    "Check a held request again, or every held one with --failed, with what its source says now: each that passes is delivered, and one whose source no longer holds what fails is released. Run it once the source's secret is right",
  ),
);

export const requests = Command.make("requests").pipe(
  Command.withDescription("Webhooks as they were received"),
  Command.withSubcommands([list, get, deliveries, replay, verify]),
);
