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
 *
 * A file that is there and cannot be read (damaged, or written by a newer
 * `dh` in a shape this one does not know) is read as nothing stored, so
 * commands still work, signed out. But it is never written over: `modify`
 * refuses, so signing in with an old `dh` cannot destroy a newer one's
 * sessions, and the person is told where the file is.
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

/** The file is there, and what it holds cannot be read. */
export class CredentialsUnreadable extends Schema.TaggedError<CredentialsUnreadable>()(
  "CredentialsUnreadable",
  { path: Schema.String, message: Schema.String },
) {}

/** What the file holds: nothing when there is no file. */
const read = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* file;
  const unreadable = new CredentialsUnreadable({
    path,
    message: `${path} could not be read, so it was left as it is. A newer dh may have written it, or it is damaged: update dh, or move the file away and sign in again.`,
  });
  const text = yield* fs.readFileString(path).pipe(
    Effect.map(Option.some),
    Effect.catchTag("PlatformError", (error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(Option.none<string>())
        : Effect.fail(unreadable),
    ),
  );
  if (Option.isNone(text)) {
    return empty;
  }
  return yield* decode(text.value).pipe(Effect.mapError(() => unreadable));
});

/** Everything stored. A file that is missing or unreadable is nothing. */
export const load = read.pipe(
  Effect.catchTag("CredentialsUnreadable", () => Effect.succeed(empty)),
);

const store = Effect.fnUntraced(function* (stored: Stored) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(yield* directory, { recursive: true });
  const target = yield* file;
  yield* fs.writeFileString(target, yield* encode(stored), { mode: 0o600 });
  // `mode` only applies when the file is created.
  yield* fs.chmod(target, 0o600);
}, Effect.orDie);

/**
 * Changes what is stored, and gives the result. Fails, writing nothing,
 * when the file is there and cannot be read.
 */
export const modify = (change: (stored: Stored) => Stored) =>
  Effect.gen(function* () {
    const next = change(yield* read);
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
