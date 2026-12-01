/**
 * `dh trigger`: sends a test event from a source, signed by the service
 * with the source's own secret, so the whole path runs (verified,
 * delivered, the app's own check) with nothing set up at the provider
 * (docs/signatures.md). The events are `@durablehooks/fixtures`'; which
 * are offered, and what is said of what was received, is `Trigger.ts`'s.
 *
 * `--fault` makes one that fails its check on purpose. `-d` replaces the
 * body and `-H` adds headers, as `dh send` takes them. Stdout is the
 * result, `--json` the API's answer; where it was sent goes to stderr.
 */
import { SourcesGroup } from "@durablehooks/api/Api";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Fault } from "@durablehooks/signatures/domain/Fault";
import { DateTime, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { SecureRandom } from "effect/crypto";
import * as Body from "../Body.ts";
import {
  actedOnEnvironment,
  answerOf,
  client,
  environment,
  printJson,
  sessionEnded,
  show,
  dh,
} from "../Dh.ts";
import * as Send from "../Send.ts";
import * as Trigger from "../Trigger.ts";

const { endpoints } = SourcesGroup;

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** A body as text, which a test event is sent as. */
const textOf = (bytes: Uint8Array) =>
  Effect.try({
    try: () => utf8.decode(bytes),
    catch: () =>
      new Send.SendUsage({
        message:
          "-d: a test event's body is sent as text, and this is not UTF-8 text.",
      }),
  });

export const trigger = Command.make(
  "trigger",
  {
    source: Argument.String("source").pipe(
      Argument.withDescription(
        "The source to send it from, such as stripe: its secret signs it",
      ),
      Argument.withSchema(SourceName),
    ),
    event: Argument.String("event").pipe(
      Argument.withDescription(
        "The event to send, as the provider names it, such as payment_intent.succeeded. Absent: list them",
      ),
      Argument.optional,
    ),
    list: Flag.Boolean("list").pipe(
      Flag.withDescription("List the events there are for the source"),
      Flag.withDefault(false),
    ),
    as: Flag.String("as").pipe(
      Flag.withDescription(
        `Whose events to send, for a source that does not verify as one of them: ${Fixtures.providers.join(", ")}`,
      ),
      Flag.optional,
    ),
    fault: Flag.Literals("fault", Fault.literals).pipe(
      Flag.withDescription(
        "Make it fail its check on purpose: tampered (the body changed after signing), stale (signed too long ago), unsigned, or wrong-secret",
      ),
      Flag.optional,
    ),
    data: Flag.String("data").pipe(
      Flag.withAlias("d"),
      Flag.withDescription(
        "The body instead of the event's: text, @file to read a file, or - to read standard input",
      ),
      Flag.optional,
    ),
    header: Flag.String("header").pipe(
      Flag.withAlias("H"),
      Flag.withDescription(
        'A header to send besides the event\'s, as "name: value". Repeat it for more',
      ),
      Flag.atLeast(0),
    ),
  },
  Effect.fn(function* ({ source, event, list, as, fault, data, header }) {
    const added = yield* Effect.fromResult(Send.headers(header));
    const environmentId = yield* environment;
    const api = yield* client;
    // The preset the source verifies as, if any: whose events it is
    // offered without `--as`.
    const preset = Option.isSome(as)
      ? Option.none<string>()
      : Option.flatMapNullishOr(
          Option.fromNullishOr(
            (yield* api.sources.list({
              params: { environmentId },
            })).sources.find((each) => each.name === source),
          ),
          (found) => found.verify?.preset?.name,
        );
    const provider = yield* Effect.fromResult(
      Trigger.providerOf({ as, preset }),
    );
    const chosen = yield* Effect.fromResult(
      Trigger.choose({ source, event, list, provider }),
    );
    if (chosen._tag === "List") {
      const root = yield* dh;
      if (root.json) {
        return yield* printJson(
          Schema.Array(Trigger.ListedEvent),
          Trigger.listed(chosen.provider),
        );
      }
      return yield* show(
        Schema.String,
        Trigger.list(
          chosen.provider,
          source,
          Option.isSome(as) ? "as" : "source",
        ),
        (text) => text,
      );
    }

    const built =
      chosen._tag === "Fixture"
        ? yield* Fixtures.build(chosen.fixture).pipe(
            Effect.provide(SecureRandom.layerWebCrypto),
          )
        : {
            headers: { "content-type": "application/json" },
            body: Send.sample(source, yield* DateTime.now),
          };
    const body = Option.isSome(data)
      ? yield* textOf(
          yield* Body.read(
            Send.bodySource(data.value),
            Effect.succeed(built.body),
          ),
        )
      : built.body;
    const received = yield* api.sources.test({
      params: { environmentId, source },
      payload: {
        body,
        headers: { ...built.headers, ...added },
        fault: Option.getOrUndefined(fault),
      },
    });
    yield* actedOnEnvironment(environmentId);
    yield* show(answerOf(endpoints.test), received, (shown) =>
      Trigger.received(shown, source),
    );
    if (Trigger.failed(received)) {
      process.exitCode = 1;
    }
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Send a test event from a source, signed with the source's own secret, as its provider would send it: a real-looking event to see the whole path run, or with --fault, one that fails its check. With no event, list the provider's events, or send a small sample from a source that has none",
  ),
);
