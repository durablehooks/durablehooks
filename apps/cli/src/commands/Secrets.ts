/**
 * `dh secrets`: the environment's secrets. A source's is a provider's
 * secret, set here and never shown again but by its last four characters;
 * a destination's is ours, made the first time it is asked for, and can be
 * revealed and rolled.
 *
 * A secret is never an argument (`SecretInput.ts`): `set` and `roll` ask
 * for it without echo, read it from standard input with `-`, or from the
 * variable `--from-env` names. `reveal` and `roll --destination` print the
 * destination's secret alone on stdout, so `$(dh secrets reveal
 * --destination app)` is it; what changed is said on stderr. With
 * `--json`, stdout is the API's answer exactly. What is printed is decided
 * in `Secrets.ts`.
 *
 * `set`, `roll` of a source and `list` read the routing in force first, to
 * say what routing says of each source: the prompt in a preset's own
 * words, what a source now verifies with once set, what to add to the
 * config file for a source routing does not verify (on stderr), and in
 * `list` how each source verifies.
 */
import { SecretsGroup } from "@durablehooks/api/Api";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Console, DateTime, Effect, Option, Redacted } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import {
  actedOnEnvironment,
  answerOf,
  type ApiClient,
  client,
  dh,
  environment,
  sessionEnded,
  show,
} from "../Dh.ts";
import * as SecretInput from "../SecretInput.ts";
import * as Secrets from "../Secrets.ts";
import * as SourcesFormat from "../SourcesFormat.ts";

const { endpoints } = SecretsGroup;

const sourceArgument = Argument.String("source").pipe(
  Argument.withDescription("The source, as routing names it, such as stripe"),
  Argument.withSchema(SourceName),
);

/** Where `-` may be given, to read the secret from standard input. */
const dashArgument = Argument.String("-").pipe(
  Argument.withDescription(
    "- to read the secret from standard input. Never the secret itself",
  ),
  Argument.optional,
);

const fromEnvFlag = Flag.String("from-env").pipe(
  Flag.withDescription("The environment variable that holds the secret"),
  Flag.optional,
);

const keepFlag = Flag.String("keep").pipe(
  Flag.withDescription(
    "Keep the old secret accepted this long beside the new one, such as 24h or 7d (7d at most). Without it, the new one is the only one: every older secret, one an earlier --keep kept included, stops being accepted",
  ),
  Flag.optional,
);

const destinationFlag = Flag.String("destination").pipe(
  Flag.withDescription("The destination, as routing names it"),
  Flag.withSchema(DestinationName),
);

/** Every source the routing in force verifies, read as the service does. */
const verifiesNow = (api: ApiClient, environmentId: EnvironmentId) =>
  Effect.map(api.routing.get({ params: { environmentId } }), (applied) =>
    SourcesFormat.verifiesIn(applied.definition),
  );

/** Sets a source's secret, read as `SecretInput` reads one. */
const setSource = Effect.fnUntraced(function* (input: {
  readonly source: SourceName;
  readonly dash: Option.Option<string>;
  readonly fromEnv: Option.Option<string>;
  readonly keep: Option.Option<string>;
}) {
  const keepPreviousSeconds = yield* Effect.fromResult(
    Secrets.keepSeconds(input.keep),
  );
  // Refused before anything is asked of the API.
  yield* Effect.fromResult(Secrets.secretFrom(input));
  const environmentId = yield* environment;
  const api = yield* client;
  // What routing says of the source decides how it is asked for and
  // what is said once it is set.
  const verify = (yield* verifiesNow(api, environmentId)).get(input.source);
  const from = yield* Effect.fromResult(
    Secrets.secretFrom({ ...input, verify }),
  );
  const secret = yield* SecretInput.read(from, {
    unset: Secrets.unsetVariable,
    none: Secrets.noSecret,
  });
  const summary = yield* api.secrets.setSource({
    params: { environmentId, source: input.source },
    payload: { secret, keepPreviousSeconds },
  });
  yield* actedOnEnvironment(environmentId);
  if (verify === undefined) {
    yield* Console.error(Secrets.notVerified(input.source));
  }
  yield* show(answerOf(endpoints.setSource), summary, (shown) =>
    Secrets.setLine(shown, verify),
  );
});

const set = Command.make(
  "set",
  {
    source: sourceArgument,
    dash: dashArgument,
    fromEnv: fromEnvFlag,
    keep: keepFlag,
  },
  Effect.fn(function* (input) {
    yield* setSource(input);
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Set a source's secret, asked for without echo. With --keep, the old one stays accepted that long; without it, the new one is the only one accepted",
  ),
);

const roll = Command.make(
  "roll",
  {
    source: sourceArgument.pipe(Argument.optional),
    dash: dashArgument,
    fromEnv: fromEnvFlag,
    keep: keepFlag,
    destination: destinationFlag.pipe(Flag.optional),
  },
  Effect.fn(function* (input) {
    const target = yield* Effect.fromResult(Secrets.rollTarget(input));
    if (target._tag === "Source") {
      return yield* setSource({
        ...input,
        source: SourceName.make(target.name),
      });
    }
    const keepPreviousSeconds = yield* Effect.fromResult(
      Secrets.keepSeconds(input.keep),
    );
    const environmentId = yield* environment;
    const api = yield* client;
    const rolled = yield* api.secrets.rollDestination({
      params: {
        environmentId,
        destination: DestinationName.make(target.name),
      },
      payload: { keepPreviousSeconds },
    });
    yield* actedOnEnvironment(environmentId);
    if (!(yield* dh).json) {
      yield* Console.error(
        Secrets.rolledDestination(
          target.name,
          keepPreviousSeconds,
          yield* DateTime.now,
        ),
      );
    }
    yield* show(answerOf(endpoints.rollDestination), rolled, (answer) =>
      Redacted.value(answer.secret),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Roll a source's secret (asked for as set asks), or with --destination make a destination's new one and print it. --keep keeps the old one that long; without it, the new one is the only one accepted",
  ),
);

const remove = Command.make(
  "remove",
  { source: sourceArgument },
  Effect.fn(function* ({ source }) {
    const environmentId = yield* environment;
    const api = yield* client;
    yield* api.secrets.removeSource({ params: { environmentId, source } });
    yield* actedOnEnvironment(environmentId);
    // The API answers nothing, so `--json` prints nothing.
    if (!(yield* dh).json) {
      yield* Console.log(Secrets.removedLine(source));
    }
  }, sessionEnded),
).pipe(
  Command.withDescription("Remove a source's secret, and any previous one"),
  Command.withAlias("rm"),
);

const list = Command.make(
  "list",
  {},
  Effect.fn(function* () {
    const environmentId = yield* environment;
    const api = yield* client;
    const all = yield* api.secrets.list({ params: { environmentId } });
    // How each source verifies is said only to a person: `--json` is the
    // API's answer, and needs no routing.
    const verifies = (yield* dh).json
      ? new Map()
      : yield* verifiesNow(api, environmentId);
    yield* show(answerOf(endpoints.list), all, (shown) =>
      Secrets.listLines(shown, verifies),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "List the environment's secrets by their last four characters, and how routing says each source verifies",
  ),
  Command.withAlias("ls"),
);

const reveal = Command.make(
  "reveal",
  { destination: destinationFlag },
  Effect.fn(function* ({ destination }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const revealed = yield* api.secrets.revealDestination({
      params: { environmentId, destination },
    });
    yield* show(answerOf(endpoints.revealDestination), revealed, (answer) =>
      Redacted.value(answer.secret),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Print a destination's signing secret, alone, made the first time it is asked for",
  ),
);

export const secrets = Command.make("secrets").pipe(
  Command.withDescription(
    "A source's secret, which its webhooks are checked with, and a destination's, which its deliveries are signed with",
  ),
  Command.withSubcommands([set, roll, remove, list, reveal]),
);
