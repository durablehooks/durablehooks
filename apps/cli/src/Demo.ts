/**
 * `dh demo`: the local loop of docs/definition.md ("Local development"),
 * run end to end before a person has a handler of their own. A handler on a
 * random loopback port plays their app: it verifies Polar's signature, is
 * down for the first delivery (503), and once restored sends one
 * notification per webhook ID, ignoring a duplicate and refusing a tampered
 * body. The deliveries are `Development.ts`'s own sends and replays, signed
 * with a fresh development key, so the demo shows exactly what `dh trigger`
 * and `dh replay` do against their handler.
 *
 * Nothing of the person's is read or written: no credentials, project
 * fixtures, `dh dev` session or config directory, and `main.ts` runs it
 * without the update check (`requested`). Its key and history live in a
 * directory of its own under the system's temporary directory, which, like
 * the handler, is scoped: removed whether the demo passes, fails or is
 * interrupted. Each run has its own directory and port, so runs can go
 * side by side, and everything stays on loopback, so it runs offline.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { join } from "node:path";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { SigningSecret } from "@durablehooks/signatures/domain/SigningSecret";
import { DateTime, Effect, Layer, Option, Result, Schema } from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { problem } from "./CommandResult.ts";
import * as Dev from "./Development.ts";
import { Session } from "./DevelopmentProject.ts";

export const source = "polar";
export const event = "subscription.active";

/** What the demo handler did with a request it answered. */
export const Handled = Schema.Literals([
  "unavailable",
  "notified",
  "duplicate",
  "rejected",
]);
export type Handled = typeof Handled.Type;

export const Step = Schema.Struct({
  says: Schema.String,
  delivery: Dev.Id,
  status: Schema.NullOr(Schema.Number),
  handled: Schema.NullOr(Handled),
});
export type Step = typeof Step.Type;

export const Report = Schema.Struct({
  ok: Schema.Boolean,
  source: Schema.String,
  event: Schema.String,
  handler: Schema.String,
  steps: Schema.Array(Step),
  notifications: Schema.Array(Schema.String),
  next: Schema.Array(Schema.String),
});
export type Report = typeof Report.Type;

/** What to run next, against the person's own handler and for their agent:
 * select it, send the event, then check that it refuses a bad signature.
 * No replay: the person's handler may accept the event, and replaying a
 * pass runs its side effects again. A failed send names its own replay. */
export const next: ReadonlyArray<string> = [
  "dh dev polar --to localhost:3000/webhooks",
  "dh trigger polar subscription.active --dev",
  "dh trigger polar subscription.active --dev --fault tampered",
  "dh mcp --dev",
];

/** The command that installs dh, for a person who ran the demo with npx
 * and so has no dh on their PATH afterwards. */
export const install = "npm install -g durablehooks";

/**
 * Whether npx (or `npm exec`) ran this process. npm says so in the
 * environment it gives the command, and npx keeps the package it fetched
 * in a `_npx` folder of its cache.
 */
export const fromNpx = (
  env: Readonly<Record<string, string | undefined>>,
  script: string | undefined,
): boolean =>
  env["npm_command"] === "exec" ||
  env["npm_lifecycle_event"] === "npx" ||
  (script !== undefined && /[\\/]_npx[\\/]/.test(script));

// The Boolean flag primitive accepts a separate literal or no value.
// Its literal schemas are internal to Effect.
const booleanValue = Schema.is(
  Schema.Literals([
    "true",
    "yes",
    "on",
    "1",
    "y",
    "false",
    "no",
    "off",
    "0",
    "n",
  ]),
);
const sharedValueFlags = new Set([
  "--api-url",
  "--environment",
  "-e",
  "--api-key",
]);

/**
 * Whether these arguments run `dh demo`: the first word that is neither a
 * flag nor a shared flag's value. `main.ts` asks before the command is
 * parsed, to leave out the update check, which reads the config directory
 * and asks npm.
 */
export const requested = (argv: ReadonlyArray<string>): boolean =>
  argv[commandAt(argv)] === "demo";

/**
 * Where the command's name is in these arguments: the first word that is
 * neither a flag nor a shared flag's value, or -1 when there is none.
 */
export const commandAt = (argv: ReadonlyArray<string>): number => {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (sharedValueFlags.has(arg)) i++;
    else if (
      (arg === "--local" || arg === "--json") &&
      booleanValue(argv[i + 1])
    )
      i++;
    else if (!arg.startsWith("-")) return i;
  }
  return -1;
};

const io = <A>(fn: () => Promise<A>, message: string) =>
  Effect.tryPromise({ try: fn, catch: () => problem(message) });

/** A private directory of the demo's own, removed with its scope. */
export const workspace = (parent: string) =>
  Effect.acquireRelease(
    io(
      () => mkdtemp(join(parent, "dh-demo-")),
      "Cannot create a temporary directory for the demo.",
    ),
    (dir) =>
      Effect.tryPromise(() => rm(dir, { recursive: true, force: true })).pipe(
        Effect.ignore,
      ),
  );

const Notifies = Schema.Struct({
  data: Schema.Struct({
    customer: Schema.Struct({ name: Schema.String }),
    product: Schema.Struct({ name: Schema.String }),
  }),
});
const notifies = Schema.decodeUnknownOption(Schema.fromJsonString(Notifies));

const bodyOf = (request: IncomingMessage) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    // The fixture is small. Bound the listener even if another local
    // process sends an unrelated request while the demo is running.
    let bytes = 0;
    request.on("data", (chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > 64 * 1024) request.destroy(new Error("Demo body too large"));
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });

/**
 * The person's app as the demo plays it, on a random loopback port until
 * its scope closes. `restore` brings it up; until then it answers 503.
 */
export const handler = Effect.fn("Demo.handler")(
  function* (secret: SigningSecret) {
    const scheme = Presets.resolve(source);
    const key = scheme.key(secret, "current");
    if (Result.isFailure(key))
      return yield* problem("The demo's key does not suit Polar.");
    const run = Effect.runPromiseWith(yield* Effect.context<Mac.Mac>());
    const state = {
      up: false,
      seen: new Set<string>(),
      notifications: [] as Array<string>,
      handled: [] as Array<Handled>,
    };
    const decide = async (request: IncomingMessage): Promise<Handled> => {
      const body = await bodyOf(request);
      if (!state.up) return "unavailable";
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers))
        if (typeof value === "string") headers[name] = value;
      const check = await run(
        DateTime.now.pipe(
          Effect.flatMap((now) =>
            scheme.verify({ headers, body }, [key.success], now),
          ),
        ),
      );
      if (check.verdict._tag !== "Verified") return "rejected";
      const id = headers["webhook-id"] ?? "";
      if (state.seen.has(id)) return "duplicate";
      state.seen.add(id);
      state.notifications.push(
        Option.match(notifies(new TextDecoder().decode(body)), {
          onNone: () => "Polar event received",
          onSome: ({ data }) =>
            data.customer.name + " is now on " + data.product.name,
        }),
      );
      return "notified";
    };
    const status = {
      unavailable: 503,
      notified: 204,
      duplicate: 204,
      rejected: 401,
    };
    const server = createServer((request, response) => {
      if (request.method !== "POST" || request.url !== "/webhooks") {
        response.writeHead(404).end();
        return;
      }
      decide(request).then(
        (handled) => {
          state.handled.push(handled);
          response.writeHead(status[handled]).end();
        },
        () => response.writeHead(500).end(),
      );
    });
    const port = yield* Effect.acquireRelease(
      Effect.callback<number, ReturnType<typeof problem>>((resume) => {
        server.once("error", () =>
          resume(Effect.fail(problem("Cannot start the demo handler."))),
        );
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          resume(
            typeof address === "object" && address !== null
              ? Effect.succeed(address.port)
              : Effect.fail(problem("Cannot start the demo handler.")),
          );
        });
      }),
      () =>
        Effect.callback<void>((resume) => {
          server.close(() => resume(Effect.void));
          server.closeAllConnections();
        }),
    );
    return {
      url: "http://127.0.0.1:" + port + "/webhooks",
      restore: Effect.sync(() => {
        state.up = true;
      }),
      /** What it did with the latest request, and every notification so far. */
      latest: Effect.sync(() => state.handled.at(-1) ?? null),
      notifications: Effect.sync(() => [...state.notifications]),
    };
  },
  Effect.provide(
    Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
  ),
);

/** The whole demo, in a directory under `parent`, gone when it ends. */
export const run = Effect.fn("Demo.run")(function* (parent: string) {
  const dir = yield* workspace(parent);
  const app = yield* handler(yield* Dev.signingKey(dir, source));
  const session = yield* Schema.decodeUnknownEffect(Session)({
    source,
    to: app.url,
    preset: source,
  }).pipe(Effect.orDie);
  const project = { folder: dir, root: dir, targets: [session] };
  const steps: Array<Step> = [];
  const take = Effect.fn("Demo.take")(function* (
    says: string,
    summary: Dev.Summary,
  ) {
    steps.push({
      says,
      delivery: summary.id,
      status: summary.attempts.at(-1)?.status ?? null,
      handled: yield* app.latest,
    });
  });
  const first = yield* Dev.send({ source, event }, project);
  yield* take("App unavailable. Saved the signed event.", first);
  yield* app.restore;
  yield* take(
    "App back online. Replayed the event and sent one notification.",
    yield* Dev.replay(first.id, project),
  );
  yield* take(
    "Replayed again. The app ignored the duplicate.",
    yield* Dev.replay(first.id, project),
  );
  yield* take(
    "Changed the body. The app rejected the signature.",
    yield* Dev.send({ source, event, fault: "tampered" }, project),
  );
  const notifications = yield* app.notifications;
  const expected = [
    [503, "unavailable"],
    [204, "notified"],
    [204, "duplicate"],
    [401, "rejected"],
  ];
  const ok =
    steps.length === expected.length &&
    notifications.length === 1 &&
    steps.every(
      (step, i) =>
        step.status === expected[i]?.[0] && step.handled === expected[i]?.[1],
    );
  return {
    ok,
    source,
    event,
    handler: app.url,
    steps,
    notifications,
    next,
  } satisfies Report;
}, Effect.scoped);
