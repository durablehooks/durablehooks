/** A development session is a set of local targets, one per source, and a
 * private spool per project directory. Commands can be short-lived, even when
 * started by separate agents. Neither project files nor the last cloud login
 * can change a target, and a delivery only replays to the target it went to. */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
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
import * as FaultOutcome from "./FaultOutcome.ts";
import * as HistoryLock from "./HistoryLock.ts";
import * as LocalAnswer from "./LocalAnswer.ts";
import * as LocalDiagnosis from "./LocalDiagnosis.ts";
import * as PrivateFile from "./PrivateFile.ts";
import {
  bind,
  current,
  address,
  nearest,
  parse,
  selectCommand,
  Session,
  stored,
  type Project,
} from "./DevelopmentProject.ts";
import { problem } from "./CommandResult.ts";
import * as Fixtures from "./ProjectFixtures.ts";

export const Id = Schema.String.check(Schema.isPattern(/^dev_[0-9a-f-]{36}$/));
const Attempt = Schema.Struct({
  at: Schema.String,
  status: Schema.NullOr(Schema.Number),
  durationMs: Schema.Number,
  error: Schema.NullOr(Schema.String),
  /** Names of the headers sent, never their values. Older entries lack it. */
  sentHeaders: Schema.optionalKey(Schema.Array(Schema.String)),
});
const Unconfirmed = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  at: Schema.String,
});
const Stored = {
  id: Id,
  source: SourceName,
  event: Schema.String,
  attempts: Schema.Array(Attempt),
  unconfirmed: Schema.optionalKey(Schema.Array(Unconfirmed)),
  ok: Schema.Boolean,
};
/** A result as commands and tools show it. `ok` means every attempt in the
 * run got what the test asked for: a 2xx, or with `fault` a rejection
 * (`FaultOutcome.ts`). A saved `ok` counts only when the latest attempt
 * agrees, since dh 0.0.3 saved any 2xx as a pass, even with a fault.
 * `note` says what a faulted result proves, `hint` what an unfaulted status
 * most likely means or the next test to add, `warning` that the body still
 * has a masked fixture's placeholders and `next` the one command to run
 * next (`LocalDiagnosis.ts`). None of them reads the handler's answer. */
export const Summary = Schema.Struct({
  ...Stored,
  fault: Schema.optionalKey(Fault),
  note: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  warning: Schema.optionalKey(Schema.String),
  next: Schema.optionalKey(Schema.String),
});
export type Summary = typeof Summary.Type;
const RecordSchema = Schema.Struct({
  ...Stored,
  target: Session,
  body: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
  fault: Schema.NullOr(Fault),
});
type Entry = typeof RecordSchema.Type;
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
const keyFile = (dir: string, source: string) => join(dir, source + ".key");
const sessionFile = (dir: string) => join(dir, "session.json");
// Session edits read, change and replace the file under the history lock,
// so two dh dev commands started together both keep their target.
const locked = <A, E, R>(dir: string, body: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    HistoryLock.acquire(dir),
    () => body,
    (release) => release,
  );
const sourcesOf = (targets: ReadonlyArray<Session>) =>
  targets.map((t) => t.source);
/** Deselect one source's target, or every target. History and keys stay.
 * Stopping everything never reads the session, so a damaged one clears. */
export const stop = Effect.fn("Development.stop")(function* (source?: string) {
  const { folder: dir, root, raw } = yield* nearest;
  const file = sessionFile(dir);
  if (source === undefined) {
    const remove = io(() => rm(file, { force: true }));
    if (raw !== undefined)
      yield* locked(dir, remove).pipe(Effect.catch(() => remove));
    return { root, remaining: [] as ReadonlyArray<string> };
  }
  if (raw === undefined)
    return yield* problem("No local targets here. Nothing to stop.");
  return yield* locked(
    dir,
    Effect.gen(function* () {
      const text = yield* io(() => readOptional(file));
      const targets = text === undefined ? [] : yield* parse(text, root);
      if (!targets.some((t) => t.source === source))
        return yield* problem(
          "No local target for " +
            source +
            "." +
            (targets.length
              ? " Local targets: " + sourcesOf(targets).join(", ") + "."
              : ""),
        );
      const remaining = targets.filter((t) => t.source !== source);
      yield* io(() =>
        remaining.length
          ? PrivateFile.replaceJson(file, stored(remaining))
          : rm(file, { force: true }),
      );
      return { root, remaining: sourcesOf(remaining) };
    }),
  );
});
export const required = Effect.gen(function* () {
  const session = yield* current;
  if (!session)
    return yield* problem(
      "Run dh dev [source] --to localhost:3000/webhooks in this directory first.",
    );
  return session;
});
// Development keys are generated by us, even for providers that would
// otherwise accept a truncated key as an arbitrary non-empty token.
const generated = Schema.String.check(
  Schema.isPattern(/^whsec_[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/),
);
const readKey = Effect.fn("Development.readKey")(function* (file: string) {
  const raw = yield* io(
    () => readFile(file, "utf8"),
    "Cannot read the development signing key at " +
      file +
      ". Run dh dev for this source again to create it.",
  );
  if (!Schema.is(generated)(raw))
    return yield* problem(
      "The development signing key at " +
        file +
        " is damaged. Move it aside and run dh dev for this source again.",
    );
  return SigningSecret.make(raw);
});
/** Whether a target's handler can be given its key: never the key itself. */
export const KeyState = Schema.Literals([
  "none",
  "ready",
  "missing",
  "invalid",
]);
export type KeyState = typeof KeyState.Type;
export const Described = Schema.Struct({
  source: SourceName,
  to: Schema.String,
  preset: Schema.NullOr(Presets.PresetName),
  signingKeyFile: Schema.NullOr(Schema.String),
  signingKey: KeyState,
});
export type Described = typeof Described.Type;
const describeTarget = Effect.fn("Development.describeTarget")(function* (
  dir: string,
  target: Session,
) {
  const file = target.preset === null ? null : keyFile(dir, target.source);
  const signingKey: KeyState =
    file === null
      ? "none"
      : yield* io(() => readOptional(file)).pipe(
          Effect.map((raw) =>
            raw === undefined
              ? "missing"
              : Schema.is(generated)(raw)
                ? "ready"
                : "invalid",
          ),
          Effect.orElseSucceed((): KeyState => "invalid"),
        );
  return {
    source: target.source,
    to: new URL(target.to).href,
    preset: target.preset,
    signingKeyFile: file,
    signingKey,
  } satisfies Described;
});
export const status = Effect.gen(function* () {
  const project = yield* required;
  const targets = yield* Effect.forEach(project.targets, (target) =>
    describeTarget(project.folder, target),
  );
  return { root: project.root, targets };
});
export const prepare = Effect.fn("Development.prepare")(function* (
  source: string,
  to: string,
  as?: string,
) {
  const url = to.includes("://") ? to : "http://" + to;
  const preset = as ?? (Schema.is(Presets.PresetName)(source) ? source : null);
  const decoded = yield* Schema.decodeUnknownEffect(Session)({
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
  const session = { ...decoded, to: new URL(decoded.to).href };
  // Join the enclosing project, so a subdirectory adds a target to it
  // instead of starting a session that hides the project's others.
  const { folder: dir, root } = yield* nearest;
  yield* io(() => mkdir(dir, { recursive: true, mode: 0o700 }));
  if (preset !== null) yield* signingKey(dir, source);
  const file = sessionFile(dir);
  const { targets, previous } = yield* locked(
    dir,
    Effect.gen(function* () {
      const text = yield* io(() => readOptional(file));
      const existing = text === undefined ? [] : yield* parse(text, root);
      const previous = existing.find((t) => t.source === source);
      const targets = previous
        ? existing.map((t) => (t.source === source ? session : t))
        : [...existing, session];
      yield* io(() => PrivateFile.replaceJson(file, stored(targets)));
      return { targets, previous };
    }),
  );
  const target = yield* describeTarget(dir, session);
  return {
    root,
    target,
    // Preserve selection order when suggesting environment variables.
    targets: yield* Effect.forEach(targets, (t) =>
      t.source === source ? Effect.succeed(target) : describeTarget(dir, t),
    ),
    replaced:
      previous !== undefined && !same(previous, session) ? previous : undefined,
  };
});
const same = (a: Session, b: Session) =>
  a.source === b.source &&
  new URL(a.to).href === new URL(b.to).href &&
  a.preset === b.preset;
/** The source's development key in this history folder, made the first time.
 * Concurrent commands agree on one key because only one create can succeed. */
export const signingKey = Effect.fn("Development.signingKey")(function* (
  dir: string,
  source: string,
) {
  const file = keyFile(dir, source);
  if ((yield* io(() => readOptional(file))) === undefined) {
    const secret = yield* SigningSecret.generate().pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
      Effect.orDie,
    );
    yield* io(async () => {
      try {
        await PrivateFile.create(file, Redacted.value(secret));
      } catch (error) {
        if (!PrivateFile.hasCode(error, "EEXIST")) throw error;
      }
    });
  }
  return yield* readKey(file);
});
const entries = async (dir: string) => {
  const files = (await readdir(dir)).filter(
    (f) => f.endsWith(".json") && Schema.is(Id)(f.slice(0, -5)),
  );
  return (
    await Promise.all(
      files.map(async (name) => {
        try {
          return { name, mtime: (await stat(join(dir, name))).mtimeMs };
        } catch (error) {
          if (PrivateFile.hasCode(error, "ENOENT")) return undefined;
          throw error;
        }
      }),
    )
  )
    .filter((item) => item !== undefined)
    .sort((a, b) => b.mtime - a.mtime);
};
const signing = (target: Session) =>
  target.preset === null ? "unsigned" : "signed as " + target.preset;
// Name both targets, so the person can see what changed and select the
// original again. Loopback addresses carry no credentials or query.
const moved = (id: string, sent: Session, project: Project) => {
  const now = project.targets.find((t) => t.source === sent.source);
  return problem(
    id +
      " went to " +
      sent.source +
      " at " +
      address(sent.to) +
      ", " +
      signing(sent) +
      ". " +
      (now
        ? sent.source +
          " now goes to " +
          address(now.to) +
          ", " +
          signing(now) +
          "."
        : sent.source + " is no longer selected.") +
      " A replay only goes to the original handler. Select it again with " +
      selectCommand(sent) +
      ", or trigger a new event.",
  );
};
export const inspect = Effect.fn("Development.inspect")(function* (
  id: string,
  project?: Project,
) {
  const active = project ?? (yield* required);
  const dir = active.folder;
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
    if (entry.id + ".json" !== name) continue;
    if (active.targets.some((t) => same(t, entry.target))) return entry;
    if (id !== "latest") return yield* moved(id, entry.target, active);
  }
  return yield* problem(
    id === "latest"
      ? "No delivery yet for this project's local targets (" +
          sourcesOf(active.targets).join(", ") +
          ")."
      : "No local delivery " + id + " in this project.",
  );
});
/** `plain` says the send was a named event with no body, header or seed of
 * its own, and `scenario` the command that runs the scenario it was a step
 * of (`LocalDiagnosis.Facts`). History records neither. */
export const summary = (
  {
    id,
    source,
    event,
    attempts,
    unconfirmed,
    ok: saved,
    fault,
    target,
    body,
  }: Entry,
  plain = false,
  scenario?: string,
): Summary => {
  const latest = attempts.at(-1);
  const ok =
    saved && latest !== undefined && FaultOutcome.passed(fault, latest.status);
  const note = FaultOutcome.note({
    fault,
    preset: target.preset,
    attempts,
    ok,
  });
  const { hint, warning, next } = LocalDiagnosis.diagnose({
    id,
    source,
    event,
    to: target.to,
    preset: target.preset,
    fault,
    ok,
    placeholders: Fixtures.hasPlaceholders(body),
    plain,
    ...(scenario === undefined ? {} : { scenario }),
    attempts,
  });
  return {
    id,
    source,
    event,
    attempts,
    unconfirmed: unconfirmed ?? [],
    ok,
    ...(fault === null ? {} : { fault }),
    ...(note === undefined ? {} : { note }),
    ...(hint === undefined ? {} : { hint }),
    ...(warning === undefined ? {} : { warning }),
    ...(next === undefined ? {} : { next }),
  };
};
const cryptoLayer = Mac.layerWebCrypto.pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);
const refused = (error: unknown) =>
  error instanceof Error &&
  (("code" in error && error.code === "ECONNREFUSED") ||
    (error.cause instanceof Error &&
      "code" in error.cause &&
      error.cause.code === "ECONNREFUSED"));
// Save intent before sending. A crash or a failed final write leaves an
// explicit unknown outcome. Only the sender holding this attempt ID can
// resolve it, even if another replay starts and finishes in the meantime.
const record = Effect.fn("Development.record")(function* (
  project: Project,
  target: Entry | string,
  marker: typeof Unconfirmed.Type,
  completed?: { readonly result: typeof Attempt.Type; readonly ok: boolean },
) {
  const id = typeof target === "string" ? target : target.id;
  const path = join(project.folder, id + ".json");
  const failure = completed
    ? "Handler contacted but its result could not be saved. Check the handler before retrying " +
      id +
      "."
    : "Cannot record the attempt. No request was sent.";
  return yield* Effect.acquireUseRelease(
    HistoryLock.acquire(project.folder).pipe(
      Effect.mapError(() => problem(failure)),
    ),
    () =>
      Effect.gen(function* () {
        const latest =
          typeof target === "string"
            ? yield* inspect(target, project).pipe(
                Effect.mapError(() => problem(failure)),
              )
            : target;
        const pending = latest.unconfirmed ?? [];
        const updated = {
          ...latest,
          ok: completed?.ok ?? false,
          unconfirmed: completed
            ? pending.filter((item) => item.id !== marker.id)
            : [...pending, marker].slice(-50),
          attempts: completed
            ? [...latest.attempts, completed.result].slice(-50)
            : latest.attempts,
        };
        yield* io(() => PrivateFile.replaceJson(path, updated), failure);
        if (completed) return updated;
        // Select and prune under the same lock so a refresh cannot race
        // deletion. Retention failures do not change a saved HTTP result.
        yield* io(async () => {
          const others = (await entries(project.folder)).filter(
            (file) => file.name !== id + ".json",
          );
          if (others.length < 100) return;
          const pinned = await HistoryLock.pinned(project.folder);
          let excess = others.length - 99;
          for (const stale of others.reverse()) {
            if (pinned.has(stale.name)) continue;
            await rm(join(project.folder, stale.name), { force: true });
            if (--excess === 0) break;
          }
        }).pipe(Effect.ignore);
        return updated;
      }),
    (release) => release,
  ).pipe(Effect.uninterruptible);
});
const attempt = Effect.fn("Development.attempt")(function* (
  project: Project,
  entry: Entry,
  fresh: boolean,
  previousOk: boolean,
  showAnswer: boolean,
) {
  const { target, source, headers, body, fault } = entry;
  const dir = project.folder;
  yield* HistoryLock.retryCleanup(dir);
  const at = yield* DateTime.now;
  const request = { headers, body: new TextEncoder().encode(body) };
  let outgoing: TestRequest = request;
  // What an echoed answer must not show: the key and every value sent.
  const secrets: Array<string> = [];
  if (target.preset) {
    const scheme = Presets.resolve(target.preset);
    const secret = yield* readKey(keyFile(dir, source));
    if (showAnswer) {
      const value = Redacted.value(secret);
      secrets.push(value, value.replace(/^whsec_/, ""));
    }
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
  const marker = { id: randomUUID(), at: DateTime.formatIso(at) };
  yield* record(project, fresh ? entry : entry.id, marker);
  const start = yield* Clock.currentTimeMillis;
  const result = yield* Effect.tryPromise({
    try: async (signal) => {
      const url = new URL(target.to);
      const post = (host: string) => {
        url.hostname = host;
        // A one-use direct HTTP agent ignores ambient proxy configuration
        // on both Node and Bun, and never follows redirects.
        return new Promise<IncomingMessage>((resolve, reject) => {
          const req = httpRequest(
            url,
            { method: "POST", headers: outgoing.headers, agent: false, signal },
            resolve,
          );
          req.on("error", reject);
          req.end(Buffer.from(outgoing.body));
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
      return { status: response.statusCode ?? 0, error: null, response };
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
        response: undefined,
      }),
    ),
  );
  const durationMs = (yield* Clock.currentTimeMillis) - start;
  // The status is settled before the body is touched, so showing the
  // answer never changes the result. Only an explicit request reads it,
  // from this same response, within its own bounds.
  const { response } = result;
  let raw: LocalAnswer.Raw | undefined;
  if (response !== undefined) {
    if (showAnswer)
      raw = yield* Effect.promise(() => LocalAnswer.read(response));
    else response.destroy();
  }
  const ok = FaultOutcome.passed(fault, result.status);
  const sentHeaders = [
    ...new Set(Object.keys(outgoing.headers).map((k) => k.toLowerCase())),
  ].sort();
  const updated = yield* record(project, entry.id, marker, {
    result: {
      at: marker.at,
      status: result.status,
      durationMs,
      error: result.error,
      sentHeaders,
    },
    ok: previousOk && ok,
  });
  if (raw === undefined) return { entry: updated, answer: undefined };
  secrets.push(...Object.values(outgoing.headers));
  return { entry: updated, answer: LocalAnswer.show(raw, secrets) };
}, Effect.provide(cryptoLayer));

// Protect the history from lookup through the last write. Release the
// project lock while waiting for HTTP so other commands can still run.
const runPinned = Effect.fn("Development.runPinned")(function* (
  project: Project,
  initial: Entry | string,
  count: number,
  showAnswer: boolean,
  plain: boolean = false,
  scenario?: string,
) {
  const reserve = Effect.acquireUseRelease(
    HistoryLock.acquire(project.folder),
    () =>
      Effect.gen(function* () {
        const entry =
          typeof initial === "string"
            ? yield* inspect(initial, project)
            : initial;
        const unpin = yield* HistoryLock.pin(project.folder, entry.id);
        return { entry, unpin };
      }),
    (unlock) => unlock,
  );
  return yield* Effect.acquireUseRelease(
    reserve,
    ({ entry }) =>
      Effect.gen(function* () {
        let current = entry;
        let answer: LocalAnswer.Answer | undefined;
        for (let i = 0; i < count; i++) {
          const done: {
            readonly entry: Entry;
            readonly answer: LocalAnswer.Answer | undefined;
          } = yield* attempt(
            project,
            current,
            i === 0 && typeof initial !== "string",
            i === 0 || current.ok,
            showAnswer && i === count - 1,
          );
          current = done.entry;
          answer = done.answer;
        }
        return { summary: summary(current, plain, scenario), answer };
      }),
    ({ unpin }) => unpin,
  );
});

/** A result, and the handler's answer to its last attempt only when the
 * caller asked to show it. Agent tools take `summary` alone. */
export interface Run {
  readonly summary: Summary;
  readonly answer: LocalAnswer.Answer | undefined;
}
export const replayShowing = Effect.fn("Development.replayShowing")(function* (
  id: string,
  active: Project | undefined,
  showAnswer: boolean,
) {
  const project = active ?? (yield* required);
  return yield* runPinned(project, id, 1, showAnswer);
});
export const replay = (id: string, active?: Project) =>
  Effect.map(replayShowing(id, active, false), (run) => run.summary);
export interface Input {
  readonly via?: "mcp" | "scenario";
  readonly githubEvent?: string | undefined;
  readonly source: string;
  readonly event?: string | undefined;
  readonly data?: string | undefined;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fault?: Fault | undefined;
  readonly repeat?: number;
  readonly seed?: string | undefined;
  /** When bundled examples are built: one time for a scenario's steps. */
  readonly at?: DateTime.Utc | undefined;
}
const prepareEntry = Effect.fn("Development.prepareEntry")(function* (
  project: Project,
  input: Input,
) {
  const { source, event } = input;
  const bound = yield* bind(project, source);
  const target = bound.session;
  if (input.githubEvent !== undefined && (!event || input.data !== undefined))
    return yield* problem(
      "Use githubEvent with a GitHub project fixture named by event, without data.",
    );
  const built = event
    ? yield* Fixtures.example(source, event, {
        seed: input.seed,
        at: input.at,
        active: bound,
        via: input.via,
        sending: {
          bodyGiven: input.data !== undefined,
          githubEvent: input.githubEvent,
          headers: input.headers ?? {},
        },
      })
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
  // A scenario shares the resource seed. Each step is a new delivery,
  // even for repeated events. Pin the ID here so replays keep it.
  if (input.via === "scenario" && headers["x-github-event"])
    headers["x-github-delivery"] = randomUUID();
  // Keep the challenge across attempts. Signing supplies a fresh timestamp.
  if (target.preset) {
    for (const required of Presets.resolve(target.preset).requires) {
      if (required.field === undefined && !headers[required.header]?.trim())
        headers[required.header] = "msg_" + randomUUID();
    }
  }
  headers["x-durablehooks-test"] = "true";
  const entry: Entry = {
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
  return entry;
});
export const sendShowing = Effect.fn("Development.sendShowing")(function* (
  input: Input,
  active: Project | undefined,
  showAnswer: boolean,
) {
  // A label is saved and printed: refused before the project is read.
  if (input.event !== undefined && !Schema.is(Fixtures.Event)(input.event))
    return yield* Fixtures.badEvent();
  const project = active ?? (yield* required);
  const entry = yield* prepareEntry(project, input);
  const count = input.repeat ?? 1;
  const plain =
    input.event !== undefined &&
    input.data === undefined &&
    input.seed === undefined &&
    input.githubEvent === undefined &&
    Object.keys(input.headers ?? {}).length === 0;
  return yield* runPinned(project, entry, count, showAnswer, plain);
});
export const send = (input: Input, active?: Project) =>
  Effect.map(sendShowing(input, active, false), (run) => run.summary);
/**
 * Runs a scenario's steps in order at the source's handler. Every step is
 * checked and built before the first is sent (`ProjectFixtures.scenario`),
 * from one seed and one build time, so the steps name the same resources
 * and tell one history even across a second's boundary. A send that
 * cannot start ends the run with the results so far.
 */
export const runScenario = Effect.fn("Development.runScenario")(function* (
  source: string,
  name: string,
  active?: Project,
) {
  const project = active ?? (yield* required);
  const bound = yield* bind(project, source);
  const seed = randomUUID();
  const at = yield* DateTime.now;
  const steps = yield* Fixtures.scenario(source, name, bound);
  const pending = yield* Effect.forEach(steps, (step) =>
    prepareEntry(project, {
      source,
      event: step.event,
      seed,
      at,
      via: "scenario",
      githubEvent: step.githubEvent,
    }),
  );
  const again = "dh scenario " + source + " " + name;
  const results: Summary[] = [];
  for (const entry of pending) {
    const completed = yield* Effect.result(
      runPinned(project, entry, 1, false, false, again),
    );
    if (Result.isFailure(completed))
      return { results, error: completed.failure.message };
    results.push(completed.success.summary);
  }
  return { results, error: undefined };
});
