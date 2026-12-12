/** A development session is a local target and a private spool per working
 * directory. Commands can be short-lived, even when started by separate agents.
 * Neither project files nor the last cloud login can change the target. */
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  readdir,
  unlink,
  rm,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { local } from "@durablehooks/kernel/EnvironmentId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import {
  makeSigner,
  type TestRequest,
} from "@durablehooks/signatures/application/TestEvents";
import { Fault } from "@durablehooks/signatures/domain/Fault";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import {
  Clock,
  DateTime,
  Effect,
  Layer,
  Redacted,
  Result,
  Schema,
} from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { here, nearest } from "./DevelopmentProject.ts";
import { problem } from "./CommandResult.ts";
import * as Project from "./ProjectFixtures.ts";

const loopback = Schema.String.check(
  Schema.makeFilter(
    (raw) => {
      if (!URL.canParse(raw)) return false;
      const u = new URL(raw);
      return (
        u.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) &&
        !u.username &&
        !u.password &&
        !u.hash &&
        !u.search
      );
    },
    { expected: "HTTP loopback URL without credentials, query or fragment" },
  ),
);
const Session = Schema.Struct({
  source: SourceName,
  to: loopback,
  preset: Schema.NullOr(Presets.PresetName),
});
export type Session = typeof Session.Type;
export const Id = Schema.String.check(Schema.isPattern(/^dev_[0-9a-f-]{36}$/));
const Attempt = Schema.Struct({
  at: Schema.String,
  status: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  error: Schema.NullOr(Schema.String),
});
export const Summary = Schema.Struct({
  id: Id,
  source: SourceName,
  event: Schema.String,
  attempts: Schema.Array(Attempt),
  ok: Schema.Boolean,
});
export type Summary = typeof Summary.Type;
const RecordSchema = Schema.Struct({
  ...Summary.fields,
  target: Session,
  body: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  fault: Schema.NullOr(Fault),
});
type Entry = typeof RecordSchema.Type;
const folder = Effect.map(nearest, (project) => project.folder);
const io = <A>(
  fn: () => Promise<A>,
  message = "Cannot access the private development directory.",
) => Effect.tryPromise({ try: fn, catch: () => problem(message) });
const readOptional = async (file: string) => {
  try {
    return await readFile(file, "utf8");
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT")
      return undefined;
    throw e;
  }
};
const atomic = async (file: string, value: unknown) => {
  const next = file + "." + randomUUID();
  await writeFile(next, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  await rename(next, file);
};
const keyFile = (dir: string, source: string) => join(dir, source + ".key");
export const current = Effect.gen(function* () {
  const dir = yield* folder;
  const raw = yield* io(() => readOptional(join(dir, "session.json")));
  if (raw === undefined) return undefined;
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Session))(
    raw,
  ).pipe(
    Effect.mapError(() =>
      problem("Invalid development session. Run dh dev again."),
    ),
  );
});
export const stop = Effect.gen(function* () {
  const dir = yield* folder;
  yield* io(() => rm(join(dir, "session.json"), { force: true }));
});
export const required = Effect.gen(function* () {
  const session = yield* current;
  if (!session)
    return yield* problem(
      "Run dh dev [source] --to localhost:3000/webhooks in this directory first.",
    );
  return session;
});
export const status = Effect.gen(function* () {
  const session = yield* required;
  return {
    ...session,
    signingKeyFile:
      session.preset === null ? null : keyFile(yield* folder, session.source),
  };
});
export const prepare = Effect.fn("Development.prepare")(function* (
  source: string,
  to: string,
  as?: string,
) {
  const url = to.includes("://") ? to : "http://" + to;
  const preset = as ?? (Schema.is(Presets.PresetName)(source) ? source : null);
  const session = yield* Schema.decodeUnknownEffect(Session)({
    source,
    to: url,
    preset,
  }).pipe(
    Effect.mapError(() =>
      problem(
        "Choose a valid source and an HTTP loopback address without credentials, query or fragment.",
      ),
    ),
  );
  const { folder: dir } = yield* here;
  const signingKeyFile = preset === null ? null : keyFile(dir, source);
  yield* io(() => mkdir(dir, { recursive: true, mode: 0o700 }));
  if (
    signingKeyFile &&
    (yield* io(() => readOptional(signingKeyFile))) === undefined
  ) {
    const secret = yield* SigningSecret.generate().pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
      Effect.orDie,
    );
    yield* io(() =>
      writeFile(signingKeyFile, Redacted.value(secret), {
        mode: 0o600,
        flag: "wx",
      }),
    );
  }
  yield* io(() => atomic(join(dir, "session.json"), session));
  return { ...session, signingKeyFile };
});
const entries = async (dir: string) => {
  const files = (await readdir(dir)).filter(
    (f) => f.endsWith(".json") && Schema.is(Id)(f.slice(0, -5)),
  );
  return (
    await Promise.all(
      files.map(async (name) => ({
        name,
        mtime: (await stat(join(dir, name))).mtimeMs,
      })),
    )
  ).sort((a, b) => b.mtime - a.mtime);
};
export const inspect = Effect.fn("Development.inspect")(function* (id: string) {
  const dir = yield* folder;
  const session = yield* required;
  if (id !== "latest" && !Schema.is(Id)(id))
    return yield* problem("Use latest or a dev_ delivery ID.");
  const names =
    id === "latest"
      ? (yield* io(() => entries(dir))).map((x) => x.name)
      : [id + ".json"];
  for (const name of names) {
    const text = yield* io(() => readOptional(join(dir, name)));
    if (text === undefined) continue;
    const entry = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(RecordSchema),
    )(text).pipe(
      Effect.mapError(() => problem("Cannot read this development delivery.")),
    );
    if (
      entry.target.source === session.source &&
      entry.target.to === session.to &&
      entry.target.preset === session.preset
    )
      return entry;
  }
  return yield* problem(
    "No matching delivery for this project's current development target.",
  );
});
export const summary = ({
  id,
  source,
  event,
  attempts,
  ok,
}: Entry): Summary => ({ id, source, event, attempts, ok });
const cryptoLayer = Mac.layerWebCrypto.pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);
const refused = (error: unknown) =>
  error instanceof Error &&
  (("code" in error && error.code === "ECONNREFUSED") ||
    (error.cause instanceof Error &&
      "code" in error.cause &&
      error.cause.code === "ECONNREFUSED"));
const attempt = Effect.fn("Development.attempt")(function* (entry: Entry) {
  const { target, source, headers, body, fault } = entry;
  const dir = yield* folder;
  const at = yield* DateTime.now;
  const request = { headers, body: new TextEncoder().encode(body) };
  let outgoing: TestRequest = request;
  if (target.preset) {
    const scheme = Presets.resolve(target.preset);
    const value = yield* io(() => readFile(keyFile(dir, source), "utf8"));
    const secret = yield* Schema.decodeUnknownEffect(
      SigningSecret.SigningSecret,
    )(SigningSecret.make(value)).pipe(
      Effect.mapError(() => problem("Invalid development signing key.")),
    );
    const key = scheme.key(secret, "current");
    if (Result.isFailure(key))
      return yield* problem("Signing key does not match this preset.");
    const sign = yield* makeSigner(() => Effect.succeed([key.success]));
    outgoing = yield* sign({
      environmentId: local,
      source,
      request,
      scheme,
      at,
      fault,
    });
  } else if (fault)
    return yield* problem(
      "Choose a signing preset before injecting a signature fault.",
    );
  const start = yield* Clock.currentTimeMillis;
  const result = yield* Effect.tryPromise({
    try: async (signal) => {
      const url = new URL(target.to);
      const post = (host: string) => {
        url.hostname = host;
        return fetch(url, {
          method: "POST",
          body: Buffer.from(outgoing.body),
          headers: outgoing.headers,
          redirect: "manual",
          signal,
        });
      };
      // Never resolve localhost through DNS. Only retry a refused connection,
      // never a timeout or a reset after the listener may have processed it.
      const response =
        url.hostname === "localhost"
          ? await post("127.0.0.1").catch((error: unknown) => {
              if (!refused(error)) throw error;
              return post("[::1]");
            })
          : await post(url.hostname);
      await response.body?.cancel();
      return { status: response.status, error: null };
    },
    catch: (error) =>
      problem(
        refused(error)
          ? "Connection refused. Start the handler and check the port."
          : "Connection failed. Check the handler address.",
      ),
  }).pipe(
    Effect.timeout("10 seconds"),
    Effect.catch((error) =>
      Effect.succeed({
        status: null,
        error:
          error._tag === "TimeoutError"
            ? "Handler timed out after 10s."
            : error.message,
      }),
    ),
  );
  const durationMs = (yield* Clock.currentTimeMillis) - start;
  const ok =
    result.status !== null && result.status >= 200 && result.status < 300;
  const next = {
    ...entry,
    ok,
    attempts: [
      ...entry.attempts,
      { at: DateTime.formatIso(at), durationMs, ...result },
    ].slice(-50),
  };
  yield* io(async () => {
    await atomic(join(dir, entry.id + ".json"), next);
    for (const stale of (await entries(dir)).slice(100))
      await unlink(join(dir, stale.name));
  });
  return next;
}, Effect.provide(cryptoLayer));

export const replay = Effect.fn("Development.replay")(function* (id: string) {
  return summary(yield* attempt(yield* inspect(id)));
});
export interface Input {
  readonly source: string;
  readonly event?: string | undefined;
  readonly data?: string | undefined;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fault?: Fault | undefined;
  readonly repeat?: number;
  readonly seed?: string | undefined;
}
export const send = Effect.fn("Development.send")(function* (input: Input) {
  const target = yield* required;
  const { source, event } = input;
  if (target.source !== source)
    return yield* problem(
      "Different development source selected. Run dh dev again or use --hosted -e <environment>.",
    );
  const built = event
    ? yield* Project.example(source, event, input.seed)
    : { body: "{}", headers: { "content-type": "application/json" } };
  const body = input.data ?? built.body;
  if (Buffer.byteLength(body) > 5242880)
    return yield* problem("Body exceeds 5 MiB.");
  const headers: Record<string, string> = {
    ...built.headers,
    ...input.headers,
  };
  if (
    Object.keys(headers).some((k) =>
      /^(host|connection|transfer-encoding|content-length|cookie|authorization|proxy-authorization|upgrade)$/i.test(
        k,
      ),
    )
  )
    return yield* problem("Unsupported development header.");
  // Keep the challenge across attempts. Signing supplies a fresh timestamp.
  if (target.preset) {
    for (const required of Presets.resolve(target.preset).requires) {
      if (required.field === undefined && !headers[required.header]?.trim())
        headers[required.header] = "msg_" + randomUUID();
    }
  }
  headers["x-durablehooks-test"] = "true";
  let entry: Entry = {
    target,
    source: target.source,
    id: "dev_" + randomUUID(),
    event: event ?? "custom",
    fault: input.fault ?? null,
    headers,
    body,
    attempts: [],
    ok: false,
  };
  for (let i = 0; i < (input.repeat ?? 1); i++) entry = yield* attempt(entry);
  return summary(entry);
});
export const runScenario = Effect.fn("Development.runScenario")(function* (
  source: string,
  name: string,
) {
  const seed = randomUUID();
  const events = yield* Project.scenario(source, name);
  return yield* Effect.forEach(events, (event) =>
    send({ source, event, seed }),
  );
});
