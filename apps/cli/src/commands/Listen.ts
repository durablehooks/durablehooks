/**
 * `dh listen`: connects this machine to the environment through the relay
 * (docs/relay.md) and sends it the deliveries that go `via: "listen"`,
 * until Ctrl-C or until the relay says to stop. The connection is
 * `Listen.ts`; this module says, for a person, what happens on it.
 *
 * Stdout is one line per delivery once it is settled, ending with whether
 * its webhook was verified; with `--json`, the outcome reported, in the
 * relay contract's encoding. Everything else goes to stderr: once it is
 * listening, each destination it sends to, with its signing secret (not
 * under `--json`) and what a delivery from each source that verifies
 * carries (`ListenSigning.ts`).
 */
import * as ListenerId from "@durablehooks/delivery/domain/ListenerId";
import { Outcome } from "@durablehooks/api/Relay";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Console, Deferred, Effect, Option, Redacted, Schema } from "effect";
import { Command, Flag } from "effect/cli";
import { SecureRandom } from "effect/crypto";
import * as DeliveryFormat from "../DeliveryFormat.ts";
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
import * as Listen from "../Listen.ts";
import * as ListenRules from "../ListenRules.ts";
import * as ListenSigning from "../ListenSigning.ts";
import * as MachineName from "../MachineName.ts";
import * as RelayRules from "../RelayRules.ts";
import * as Stopping from "../Stopping.ts";

/** The JSON form of an `Outcome`, as the relay's contract encodes it. */
const encodeOutcome = Schema.encodeSync(Schema.toCodecJson(Outcome));

/**
 * Says, on stderr, when nothing in the environment's routing is sent by
 * `dh listen`: it would listen and never be given anything. Only a hint,
 * so a routing it cannot read says nothing.
 */
const warnIfNothingGoesHere = Effect.fnUntraced(function* (
  api: ApiClient,
  environmentId: EnvironmentId,
) {
  const applied = yield* api.routing
    .get({ params: { environmentId } })
    .pipe(Effect.option);
  if (Option.isNone(applied)) {
    return;
  }
  const destinations = Object.values(applied.value.definition.destinations);
  if (destinations.some((destination) => destination.via === "listen")) {
    return;
  }
  yield* Console.error(
    [
      "No destination in this environment's routing goes via dh listen, so nothing will be sent here.",
      'Give one `via: "listen"` in durablehooks.config.ts, then run `dh apply`:',
      '  app: { url: "http://localhost:3000/webhooks", via: "listen" },',
    ].join("\n"),
  );
});

/**
 * What `dh listen` says of its destinations' signatures once it is
 * listening (`ListenSigning.lines`): each destination it sends to, its
 * signing secret, revealed through the API (or, with `--json`, not), and
 * what a delivery from each verifying source carries. A routing it cannot
 * read says nothing, and a secret it cannot read says how to read it.
 * Read in a fiber of its own once the first connection is up, so
 * listening never waits on any of it.
 */
const signingLines = Effect.fnUntraced(function* (
  api: ApiClient,
  environmentId: EnvironmentId,
  json: boolean,
) {
  const applied = yield* api.routing
    .get({ params: { environmentId } })
    .pipe(Effect.option);
  if (Option.isNone(applied)) {
    return [];
  }
  const definition = applied.value.definition;
  const destinations = ListenSigning.listenedDestinations(definition);
  if (destinations.length === 0) {
    return [];
  }
  const sent = yield* Effect.forEach(destinations, (destination) =>
    json
      ? Effect.succeed<ListenSigning.Sent>({
          ...destination,
          secret: { _tag: "Withheld" },
        })
      : api.secrets
          .revealDestination({
            params: { environmentId, destination: destination.name },
          })
          .pipe(
            Effect.map((revealed): ListenSigning.Sent => ({
              ...destination,
              secret: {
                _tag: "Shown",
                secret: Redacted.value(revealed.secret),
              },
            })),
            Effect.orElseSucceed((): ListenSigning.Sent => ({
              ...destination,
              secret: { _tag: "Unread" },
            })),
          ),
  );
  const overview = yield* api.sources
    .list({ params: { environmentId } })
    .pipe(Effect.option);
  return ListenSigning.lines({
    definition,
    sent,
    overview: Option.getOrUndefined(overview),
  });
});

export const listen = Command.make(
  "listen",
  {
    name: Flag.String("name").pipe(
      Flag.withDescription(
        "What to call this machine (or DURABLEHOOKS_MACHINE). Defaults to the computer's name",
      ),
      Flag.optional,
    ),
    allowHost: Flag.String("allow-host").pipe(
      Flag.withDescription(
        "Also send to this host, not only to this machine (localhost, 127.0.0.0/8, [::1]). Repeat for more than one",
      ),
      Flag.atLeast(0),
    ),
  },
  Effect.fn(function* ({ name, allowHost }) {
    const root = yield* dh;
    const where = yield* target;
    const environmentId = yield* environment;
    const api = yield* client;
    // Once, after the first check has shown the environment is reachable.
    const warnOnce = yield* Effect.cached(
      warnIfNothingGoesHere(api, environmentId),
    );
    // Read once the first connection is up, in a fiber of its own, and
    // printed when it has been read: neither connecting nor a delivery
    // waits on it, however long its calls take.
    const welcomed = yield* Deferred.make<void>();
    yield* Effect.forkChild(
      Deferred.await(welcomed).pipe(
        Effect.andThen(signingLines(api, environmentId, root.json)),
        Effect.flatMap((lines) =>
          Effect.forEach(lines, (line) => Console.error(line), {
            discard: true,
          }),
        ),
      ),
    );
    // The ordinary call made before each connection: it is where a bad
    // credential or an environment that is not the caller's fails.
    const check = api.relay
      .presence({ params: { environmentId } })
      .pipe(Effect.asVoid, sessionEnded, Effect.andThen(warnOnce));
    const machine = yield* MachineName.current(name);
    const listener = yield* ListenerId.generate.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const label = yield* describe(environmentId);

    const report = (event: Listen.Event): Effect.Effect<void> => {
      switch (event._tag) {
        case "Welcomed":
          return event.again
            ? Console.error("Connected again.")
            : Console.error(
                `Listening to ${label}, at ${where.api.url}, as ${machine}. Press Ctrl-C to stop.`,
              ).pipe(
                Effect.andThen(Deferred.succeed(welcomed, undefined)),
                Effect.asVoid,
              );
        case "Lost":
          return Console.error(
            `The connection was lost (${RelayRules.endingText(event.ending)}). Connecting again in ${Math.ceil(event.retryInMillis / 1000)}s.`,
          );
        case "Settled":
          return Console.log(
            root.json
              ? JSON.stringify(encodeOutcome(event.report.outcome))
              : DeliveryFormat.sentLine({
                  deliveryId: event.report.outcome.deliveryId,
                  status: event.status,
                  durationMillis: event.report.outcome.durationMillis,
                  url: event.report.url,
                  outcome: event.report.outcome.outcome,
                  verified: ListenSigning.verifiedWords(event.report.verified),
                }),
          );
        case "Forgotten":
          return Console.error(
            `The environment has no delivery ${event.deliveryId}, so what came of it was not recorded.`,
          );
      }
    };

    const stop = yield* Listen.run(
      {
        apiUrl: where.api.url,
        environmentId,
        token: tokenOf(where.credential),
        listener,
        machine,
        allowHosts: allowHost,
        report,
      },
      check,
    ).pipe(Stopping.untilCtrlC("Stopped listening."));
    yield* exitWith(ListenRules.stopMessage(stop));
  }),
).pipe(
  Command.withDescription(
    "Connect this machine to the environment, and send it the deliveries that go via dh listen, until Ctrl-C",
  ),
);
