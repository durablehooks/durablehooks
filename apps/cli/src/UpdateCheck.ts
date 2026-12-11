/**
 * Tells a person, once a day at most, that a newer `dh` is on npm: one
 * line on stderr, before the command's own output, from what npm said the
 * last time it was asked. `UpdateRules.ts` decides when; this module reads
 * and keeps `update-check.json` beside the credentials (`Credentials.ts`),
 * and asks the registry.
 *
 * It never fails, delays or changes a command. The file is read before the
 * command starts (a small read, its failure taken as nothing kept), and npm
 * is asked in a fiber of its own, bounded to a few seconds, which the
 * command's end interrupts: a command that ends first ends (the runtime
 * would otherwise wait for the request before exiting), and the next asks
 * again. Only writing the answer is never cut short, so the file is whole.
 * Whatever goes wrong is silent.
 * A 404, which is what npm answers while nothing is published, is an
 * answer with no version: nothing is said, and npm is not asked again that
 * day.
 *
 * The registry is `npm_config_registry`, as npm reads it, else npm's own,
 * so a mirror is honoured and the tests ask a stand-in. Nothing of the
 * person is sent: a GET of the package's public metadata.
 */
import {
  Clock,
  Config,
  Console,
  Duration,
  Effect,
  FileSystem,
  Option,
  Path,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Credentials from "./Credentials.ts";
import * as UpdateRules from "./UpdateRules.ts";
import * as Version from "./Version.ts";

/** The package `dh` is published as. */
export const packageName = "durablehooks";

type AskServices = FileSystem.FileSystem | Path.Path | HttpClient.HttpClient;

const StateJson = Schema.fromJsonString(UpdateRules.State);
const Latest = Schema.Struct({ version: Schema.String });

const file = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* Credentials.directory, "update-check.json");
});

const readState = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(yield* file);
  return yield* Schema.decodeUnknownEffect(StateJson)(text);
}).pipe(Effect.option);

/** Writes the whole file at once, never cut short. */
const writeState = (state: UpdateRules.State) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const target = yield* file;
    yield* fs.makeDirectory(yield* Credentials.directory, { recursive: true });
    const written = `${target}.next`;
    yield* fs.writeFileString(
      written,
      yield* Schema.encodeEffect(StateJson)(state),
    );
    yield* fs.rename(written, target);
  }).pipe(Effect.uninterruptible);

const registry = Config.String("npm_config_registry").pipe(
  Config.withDefault("https://registry.npmjs.org"),
  Config.map((url) => url.replace(/\/+$/, "")),
);

/**
 * The newest version npm has: `None` when it has none (404). Fails on
 * anything else, which is then not kept.
 */
const latest = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.get(`${yield* registry}/${packageName}/latest`).pipe(
      HttpClientRequest.acceptJson,
    ),
  );
  if (response.status === 404) {
    return Option.none<string>();
  }
  if (response.status !== 200) {
    return yield* Effect.fail("unexpected status");
  }
  const body = yield* Schema.decodeUnknownEffect(Latest)(yield* response.json);
  return Option.some(body.version);
});

/** Asks npm, and keeps its answer beside what was kept. */
const ask = Effect.fnUntraced(function* (
  kept: Option.Option<UpdateRules.State>,
) {
  const found = yield* latest.pipe(Effect.timeout(Duration.seconds(3)));
  yield* writeState({
    ...Option.match(kept, {
      onNone: () => ({}),
      onSome: ({ toldAt }) => (toldAt === undefined ? {} : { toldAt }),
    }),
    checkedAt: yield* Clock.currentTimeMillis,
    latest: Option.getOrNull(found),
  });
});

/** What the check comes to before a command: the line to say, and the asking to do. */
export interface Prepared {
  readonly line: Option.Option<string>;
  readonly asking: Option.Option<Effect.Effect<void, never, AskServices>>;
}

const nothing: Prepared = { line: Option.none(), asking: Option.none() };

/**
 * The line to say, if a newer version is known and not said today (and
 * kept as said), and the asking to do, if npm was not asked today. Never
 * fails.
 */
export const prepare = (circumstances: UpdateRules.Circumstances) =>
  Effect.gen(function* () {
    if (!UpdateRules.mayCheck(circumstances)) {
      return nothing;
    }
    const current = circumstances.released ?? Version.version;
    const now = yield* Clock.currentTimeMillis;
    const read = yield* readState;
    const line = UpdateRules.notice(read, current, now);
    const kept = Option.isSome(line)
      ? Option.map(read, (state) => ({ ...state, toldAt: now }))
      : read;
    if (Option.isSome(line) && Option.isSome(kept)) {
      yield* writeState(kept.value).pipe(Effect.ignore);
    }
    return {
      line,
      asking: UpdateRules.checkDue(kept, now)
        ? Option.some(ask(kept).pipe(Effect.ignore))
        : Option.none(),
    } satisfies Prepared;
  }).pipe(Effect.catch(() => Effect.succeed(nothing)));

/** The circumstances of this process: its version, its environment, its stderr. */
const circumstances = Config.all({
  ci: Config.String("CI").pipe(Config.option),
  optedOut: Config.String("DURABLEHOOKS_NO_UPDATE_CHECK").pipe(Config.option),
}).pipe(
  Config.map(({ ci, optedOut }): UpdateRules.Circumstances => ({
    released: Version.released,
    ci: Option.getOrUndefined(ci),
    optedOut: Option.getOrUndefined(optedOut),
    stderrIsTerminal: process.stderr.isTTY === true,
  })),
);

/**
 * Runs a command with the check beside it: the notice first, if there is
 * one, and npm asked while the command runs, for no longer than it runs.
 */
export const alongside = <A, E, R>(command: Effect.Effect<A, E, R>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const prepared = yield* circumstances.pipe(
        Effect.flatMap(prepare),
        Effect.catch(() => Effect.succeed(nothing)),
      );
      if (Option.isSome(prepared.line)) {
        yield* Console.error(prepared.line.value);
      }
      if (Option.isSome(prepared.asking)) {
        yield* Effect.forkScoped(prepared.asking.value);
      }
      return yield* command;
    }),
  );
