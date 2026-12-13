/**
 * `dh listen`: connects this machine to the environment through the relay
 * (docs/relay.md) and sends it the deliveries that go `via: "listen"`,
 * until Ctrl-C or until the relay says to stop. The connection is
 * `Listen.ts`; this module says, for a person, what happens on it.
 *
 * Stdout is one line per delivery once it is settled, ending with whether
 * its webhook was verified; with `--json`, the outcome reported, in the
 * relay contract's encoding. Everything else goes to stderr: once it is
 * listening, each destination it sends to, with the command that reads its
 * signing secret (the secret itself only with `--show-secrets`, never with
 * `--json`) and what a delivery from each source that verifies carries
 * (`ListenSigning.ts`); and after a delivery that failed, that nothing
 * will retry it and the replay to run once it is fixed. A delivery that
 * succeeded says nothing more.
 *
 * Every suggested command names the environment and the API this listener
 * resolved to, however it was chosen (`-e`, `dh use`, `dh use local`, the
 * hosted default), so running it later in another terminal reaches the
 * same place. No address is printed with its user, password, query or
 * fragment (`ShownUrl.ts`), on either stream or in `--json`: a destination
 * or an API can carry a token there, and listener output is shared.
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
import { problem } from "../CommandResult.ts";
import { exitWith } from "../Failures.ts";
import * as Listen from "../Listen.ts";
import * as ListenRules from "../ListenRules.ts";
import * as ListenSigning from "../ListenSigning.ts";
import * as MachineName from "../MachineName.ts";
import * as NextCommand from "../NextCommand.ts";
import * as RelayRules from "../RelayRules.ts";
import * as ShownUrl from "../ShownUrl.ts";
import * as Stopping from "../Stopping.ts";

/** The JSON form of an `Outcome`, as the relay's contract encodes it. */
const encodeOutcome = Schema.encodeSync(Schema.toCodecJson(Outcome));

/** Keep the relay's claim correlation out of the public CLI output. */
const outcomeLine = ({ deliveryId, durationMillis, outcome }: Outcome) =>
  JSON.stringify(
    encodeOutcome(new Outcome({ deliveryId, durationMillis, outcome })),
  );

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
  yield* Console.error(ListenSigning.noListenedDestination);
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
  show: boolean,
  target: ListenSigning.Target,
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
    !show
      ? Effect.succeed<ListenSigning.Sent>({
          ...destination,
          secret: { _tag: "Hidden" },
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
    target,
  });
});

export const listen = Command.make(
  "listen",
  {
    name: Flag.String("name").pipe(
      Flag.withDescription(
        "Machine name (default: the computer's) [$DURABLEHOOKS_MACHINE]",
      ),
      Flag.optional,
    ),
    allowHost: Flag.String("allow-host").pipe(
      Flag.withDescription(
        "Also send to this host, not only this machine (repeatable)",
      ),
      Flag.atLeast(0),
    ),
    showSecrets: Flag.Boolean("show-secrets").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Print each destination's signing secret on stderr. Hidden by default; read one alone with dh secrets reveal --destination <name>",
      ),
    ),
  },
  Effect.fn(function* ({ name, allowHost, showSecrets }) {
    const root = yield* dh;
    if (root.json && showSecrets)
      return yield* problem(
        "--json never prints signing secrets. Read one with dh secrets reveal --destination <name>.",
      );
    const where = yield* target;
    const environmentId = yield* environment;
    const api = yield* client;
    // Where a suggested command goes: this environment and the API it
    // resolved to, named outright, so a later `dh use` elsewhere does not
    // move it; never a credential (`NextCommand.forApi`).
    const next = NextCommand.forApi(environmentId, where.api);
    const here: ListenSigning.Target = {
      environment: environmentId,
      flags: next.target,
    };
    // What is only said, never needed: the hint that nothing is sent
    // here, then the destinations' signing. Read once the first connection
    // is up, in a fiber of its own, and printed when it has been read:
    // neither connecting nor a delivery waits on it, however long its
    // calls take.
    const welcomed = yield* Deferred.make<void>();
    yield* Effect.forkChild(
      Deferred.await(welcomed).pipe(
        Effect.andThen(warnIfNothingGoesHere(api, environmentId)),
        Effect.andThen(signingLines(api, environmentId, showSecrets, here)),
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
      .pipe(Effect.asVoid, sessionEnded);
    const machine = yield* MachineName.current(name);
    const listener = yield* ListenerId.generate.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const label = yield* describe(environmentId);

    const report = (event: Listen.Event): Effect.Effect<void> => {
      switch (event._tag) {
        case "Welcomed":
          return event.again
            ? Console.error("Reconnected.")
            : Console.error(
                `Listening to ${label} at ${ShownUrl.shown(where.api.url)} as ${machine}. Ctrl-C to stop.`,
              ).pipe(
                Effect.andThen(Deferred.succeed(welcomed, undefined)),
                Effect.asVoid,
              );
        case "Lost":
          return Console.error(
            ShownUrl.scrubbed(
              RelayRules.lostLine(event.ending, event.retryInMillis),
            ),
          );
        case "Settled":
          return Console.log(
            root.json
              ? outcomeLine(event.report.outcome)
              : DeliveryFormat.sentLine({
                  deliveryId: event.report.outcome.deliveryId,
                  status: event.status,
                  durationMillis: event.report.outcome.durationMillis,
                  url: ShownUrl.shown(event.report.url),
                  outcome: event.report.outcome.outcome,
                  verified: ListenSigning.verifiedWords(event.report.verified),
                }),
          ).pipe(
            Effect.andThen(
              event.status === "failed"
                ? Console.error(
                    ListenRules.failedNext(
                      next.deliveryReplay(event.report.outcome.deliveryId),
                    ),
                  )
                : Effect.void,
            ),
          );
        case "Ignored":
          return Console.error(
            `Skipped late result for ${event.deliveryId}. Its claim is no longer current.`,
          );
        case "Forgotten":
          return Console.error(
            `Not recorded: no delivery ${event.deliveryId} in this environment.`,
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
  Command.withShortDescription("Deliver to this machine"),
  Command.withDescription(
    'Send the environment\'s via: "listen" deliveries from this machine, until Ctrl-C',
  ),
);
