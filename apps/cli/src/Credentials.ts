/**
 * What `dh` remembers between commands, so plain commands need no flags:
 * one JSON file, readable only by its owner, holding
 *
 * - a session for each API that `dh login` signed in to, with the
 *   environment selected for it, and
 * - which of those APIs is current. Absent, commands go to the local stack.
 *
 * Keeping the session apart from "current" is what lets `dh use local` and
 * then `dh use <environment>` switch back and forth without signing in
 * again. A file written before either of those existed is still read: both
 * are optional.
 *
 * It lives in `$DURABLEHOOKS_CONFIG_DIR`, else `$XDG_CONFIG_HOME/durablehooks`,
 * else `~/.config/durablehooks`. An API key is never stored here: a key is
 * given per command, by flag or environment variable.
 */
import { homedir } from "node:os";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Config, Effect, FileSystem, Option, Path, Schema } from "effect";

const Session = Schema.Struct({
  token: Schema.String,
  email: Schema.String,
  /** The environment plain commands act on with this session. */
  environment: Schema.optionalKey(EnvironmentId),
});
export type Session = typeof Session.Type;

const Stored = Schema.Struct({
  /** The API plain commands go to. Absent: the local stack. */
  current: Schema.optionalKey(Schema.String),
  /** Keyed by the API's base URL. */
  sessions: Schema.Record(Schema.String, Session),
});
export type Stored = typeof Stored.Type;

const StoredJson = Schema.fromJsonString(Stored);
const decode = Schema.decodeUnknownEffect(StoredJson);
const encode = Schema.encodeEffect(StoredJson);

export const empty: Stored = { sessions: {} };

const directory = Effect.gen(function* () {
  const path = yield* Path.Path;
  const explicit = yield* Config.String("DURABLEHOOKS_CONFIG_DIR").pipe(
    Config.option,
  );
  if (Option.isSome(explicit)) {
    return explicit.value;
  }
  const xdg = yield* Config.String("XDG_CONFIG_HOME").pipe(Config.option);
  return path.join(
    Option.getOrElse(xdg, () => path.join(homedir(), ".config")),
    "durablehooks",
  );
}).pipe(Effect.orDie);

const file = Effect.gen(function* () {
  const path = yield* Path.Path;
  return path.join(yield* directory, "credentials.json");
});

/** Everything stored. A file that is missing or unreadable is nothing. */
export const load = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(yield* file).pipe(
    Effect.flatMap(decode),
    Effect.catch(() => Effect.succeed(empty)),
  );
});

const store = Effect.fnUntraced(function* (stored: Stored) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(yield* directory, { recursive: true });
  const target = yield* file;
  yield* fs.writeFileString(target, yield* encode(stored), { mode: 0o600 });
  // `mode` only applies when the file is created.
  yield* fs.chmod(target, 0o600);
}, Effect.orDie);

/** Changes what is stored, and gives the result. */
export const modify = (change: (stored: Stored) => Stored) =>
  Effect.gen(function* () {
    const next = change(yield* load);
    yield* store(next);
    return next;
  });

/** Keeps a session for an API, replacing any it had. */
export const withSession =
  (apiUrl: string, session: Session) =>
  (stored: Stored): Stored => ({
    ...stored,
    sessions: { ...stored.sessions, [apiUrl]: session },
  });

/** Makes an API the one plain commands go to; `undefined` is the local stack. */
export const withCurrent =
  (apiUrl: string | undefined) =>
  ({ current: _, ...rest }: Stored): Stored =>
    apiUrl === undefined ? rest : { ...rest, current: apiUrl };

/** Selects the environment plain commands act on with an API's session. */
export const withEnvironment =
  (apiUrl: string, environment: EnvironmentId) =>
  (stored: Stored): Stored => {
    const session = stored.sessions[apiUrl];
    return session === undefined
      ? stored
      : withSession(apiUrl, { ...session, environment })(stored);
  };

/**
 * Forgets an API's session. If that API was current, plain commands go back
 * to the local stack.
 */
export const withoutSession =
  (apiUrl: string) =>
  (stored: Stored): Stored => {
    const { [apiUrl]: _, ...sessions } = stored.sessions;
    const kept = { ...stored, sessions };
    return stored.current === apiUrl ? withCurrent(undefined)(kept) : kept;
  };
