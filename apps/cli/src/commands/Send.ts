/**
 * `dh send`: posts a webhook to the environment's ingest address, as a
 * provider would, and says what became of it. It posts to ingest, not the
 * API, at the origin the API says ingest is served at, so there is no
 * address of ingest's to give. What to send, from the flags, is decided in
 * `Send.ts`; this module makes the request and reads the answer.
 *
 * Ingest answers only that a webhook was held, so the request is read back
 * through the API to say its verdict: why one was held (exiting 1, as any
 * refusal does), that one was verified, or that one failed and was
 * delivered anyway. A read that fails leaves it unsaid, and for a held one
 * says how to read it.
 */
import type { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Console, DateTime, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
} from "effect/http";
import * as Body from "../Body.ts";
import {
  type ApiClient,
  client,
  dh,
  environmentOf,
  sessionEnded,
  show,
  target,
} from "../Dh.ts";
import * as Ingest from "../Ingest.ts";
import * as Send from "../Send.ts";
import * as Unavailable from "../Unavailable.ts";
import * as VerdictFormat from "../VerdictFormat.ts";

const decodeAccepted = Schema.decodeUnknownEffect(Send.Accepted);
const decodeRefused = Schema.decodeUnknownOption(Send.Refused);
const decodeHeld = Schema.decodeUnknownOption(Send.Held);

/**
 * A request's verdict, read back through the API: `None` when it could
 * not be read (no access to read requests, say), which leaves it unsaid.
 */
const verdictOf = (
  api: ApiClient,
  environmentId: EnvironmentId,
  requestId: RequestId,
) =>
  api.requests.get({ params: { environmentId, requestId } }).pipe(
    Effect.map((request) => Option.fromNullishOr(request.verification)),
    Effect.orElseSucceed(() => Option.none()),
  );

export const send = Command.make(
  "send",
  {
    source: Argument.String("source").pipe(
      Argument.withDescription(
        "The source to send as, such as stripe: the last part of the ingest address",
      ),
      Argument.withSchema(SourceName),
    ),
    data: Flag.String("data").pipe(
      Flag.withAlias("d"),
      Flag.withDescription(
        "The body: text, @file to read a file, or - to read standard input. A small JSON test event when absent",
      ),
      Flag.optional,
    ),
    header: Flag.String("header").pipe(
      Flag.withAlias("H"),
      Flag.withDescription(
        'A header to send, as "name: value". Repeat it for more. The body is sent as application/json unless one sets content-type',
      ),
      Flag.atLeast(0),
    ),
  },
  Effect.fn(function* ({ source, data, header }) {
    const where = yield* target;
    const environmentId = yield* environmentOf(where);
    const headers = yield* Effect.fromResult(Send.headers(header));
    const body = yield* Body.read(
      Send.bodySource(Option.getOrUndefined(data)),
      Effect.map(DateTime.now, (now) => Send.sample(source, now)),
    );
    const api = yield* client;
    const origin = yield* Ingest.originOf(api);
    const address = yield* Ingest.addressOf(
      api,
      environmentId,
      where.api.local,
    );
    const url = `${origin}/in/${address}/${source}`;

    const { "content-type": _, ...rest } = headers;
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders(rest),
      HttpClientRequest.bodyUint8Array(body, Send.contentTypeOf(headers)),
    );
    const http = yield* HttpClient.HttpClient;
    // Ingest answers 503 only when it did not store the request, so sending
    // it again cannot store it twice.
    const response = yield* Unavailable.whileUnavailable(
      http.execute(request),
    ).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        error.reason._tag === "TransportError"
          ? Effect.fail<
              HttpClientError.HttpClientError | Send.IngestUnreachable
            >(
              new Send.IngestUnreachable({
                message: `Nothing answered at ${origin}, where ${where.api.url} says ingest is served.${
                  where.api.local
                    ? "\nStart the local stack with `bun run dev`."
                    : ""
                }`,
              }),
            )
          : Effect.fail<
              HttpClientError.HttpClientError | Send.IngestUnreachable
            >(error),
      ),
    );
    yield* Console.error(`Sent to ${url}.`);
    const answer = yield* response.json.pipe(
      Effect.catch(() => Effect.succeed(undefined)),
    );
    const held = response.status === 401 ? decodeHeld(answer) : Option.none();
    if (Option.isSome(held)) {
      const { id, error } = held.value;
      const verdict = yield* verdictOf(api, environmentId, id);
      return yield* new Send.IngestRefused({
        message: Option.match(verdict, {
          onNone: () => VerdictFormat.heldUnread(id, error),
          onSome: (verification) =>
            VerdictFormat.heldAtIngest(id, verification),
        }),
      });
    }
    if (response.status !== 200) {
      const said = Option.match(decodeRefused(answer), {
        onNone: () => "",
        onSome: (refused) => `: ${refused.error}`,
      });
      return yield* new Send.IngestRefused({
        message: `Ingest answered ${response.status}${said}. The request was not stored.`,
      });
    }
    const accepted = yield* decodeAccepted(answer).pipe(Effect.orDie);
    // Only a person is told the verdict: `--json` is ingest's answer.
    const verdict = (yield* dh).json
      ? Option.none()
      : yield* verdictOf(api, environmentId, accepted.id);
    yield* show(Send.Accepted, accepted, (shown) =>
      Send.accepted(shown, source, Option.getOrNull(verdict)),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Send a webhook to the environment, as a provider would, and say what became of it: its verdict when its source verifies, and why it was held",
  ),
);
