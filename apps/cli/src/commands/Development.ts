/** Account-free development commands. Worktree-local operations never resolve
 * a hosted API target, even when the user has a production login. */
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { nearest } from "../DevelopmentProject.ts";
import * as Dev from "../Development.ts";
import { problem } from "../CommandResult.ts";
import * as Project from "../ProjectFixtures.ts";
import {
  show,
  client,
  environment,
  actedOnEnvironment,
  sessionEnded,
} from "../Dh.ts";

const source = Argument.String("source").pipe(Argument.withSchema(SourceName));
const name = Argument.String("name").pipe(Argument.withSchema(Project.Name));
const delivery = Argument.String("delivery").pipe(
  Argument.withDescription("Local dev_ ID or latest"),
);
const target = Effect.flatMap(nearest, ({ root }) =>
  Console.error("Local simulation in " + root),
);
const describe = (r: Dev.Summary) =>
  [
    r.source + " · " + r.event + " · " + r.id,
    ...r.attempts.map(
      (a, i) =>
        "Attempt " +
        (i + 1) +
        "   " +
        (a.status ?? a.error) +
        "   " +
        a.durationMs +
        "ms",
    ),
    ...(r.unconfirmed ?? []).map(
      (a) => a.at + "   Outcome unknown. Check the handler before replaying.",
    ),
    "Inspect: dh inspect " + r.id + "    Replay: dh replay " + r.id,
  ].join("\n");
export const report = Effect.fn("Development.report")(function* (
  r: Dev.Summary,
  to: string,
) {
  yield* Console.error("Local simulation → " + new URL(to).href);
  yield* show(Dev.Summary, r, describe);
  if (!r.ok) process.exitCode = 1;
});
export const dev = Command.make(
  "dev",
  {
    source: source.pipe(Argument.optional),
    to: Flag.String("to").pipe(
      Flag.withDescription("Loopback handler such as localhost:3000/hook"),
      Flag.optional,
    ),
    stop: Flag.Boolean("stop").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Deselect this project's local target, retaining history and keys",
      ),
    ),
    as: Flag.Literals("as", PresetName.literals).pipe(
      Flag.withDescription(
        "Use this signing preset and its built-in examples for your source",
      ),
      Flag.optional,
    ),
  },
  Effect.fn(function* ({ source, to, as, stop }) {
    if (stop) {
      if (Option.isSome(source) || Option.isSome(to) || Option.isSome(as))
        return yield* problem("Use dh dev --stop by itself.");
      yield* target;
      yield* Dev.stop;
      return yield* show(
        Schema.Struct({ stopped: Schema.Boolean }),
        { stopped: true },
        () =>
          "Local simulation stopped. Use dh dev to check for an enclosing session.",
      );
    }
    if (Option.isNone(to) && (Option.isSome(source) || Option.isSome(as)))
      return yield* problem(
        "Choose a loopback address with --to localhost:3000/webhooks.",
      );
    const session = Option.isNone(to)
      ? yield* Dev.status
      : yield* Dev.prepare(
          Option.getOrElse(source, () => "custom"),
          to.value,
          Option.getOrUndefined(as),
        );
    yield* target;
    const first = (yield* Project.list(session.source))[0];
    yield* show(
      Schema.Struct({
        source: SourceName,
        to: Schema.String,
        preset: Schema.NullOr(PresetName),
        signingKeyFile: Schema.NullOr(Schema.String),
      }),
      session,
      (s) =>
        [
          "Ready · " + s.source + " → " + s.to,
          ...(s.signingKeyFile
            ? [
                "Development signing key file: " + s.signingKeyFile,
                "export " +
                  (s.preset === "stripe"
                    ? "STRIPE_WEBHOOK_SECRET"
                    : "DURABLEHOOKS_SIGNING_SECRET") +
                  '="$(cat < ' +
                  "'" +
                  s.signingKeyFile.replaceAll("'", "'\\''") +
                  "'" +
                  ')"',
              ]
            : ["Unsigned local requests"]),
          "Try: dh trigger --dev " +
            s.source +
            " " +
            (first?.event ?? `--data '{"hello":"world"}'`),
          "Use dh login and dh connect for a public endpoint.",
        ].join("\n"),
    );
  }),
).pipe(
  Command.withDescription(
    "Show the current local handler or select one with --to. No account required.",
  ),
);
export const events = Command.make(
  "events",
  { source },
  Effect.fn(function* ({ source }) {
    const list = yield* Project.list(source);
    yield* show(
      Project.Listed,
      list,
      (rows) =>
        rows.map((r) => r.event + "  " + r.description).join("\n") ||
        "No fixtures. Add JSON files under .durablehooks/fixtures/" +
          source +
          "/",
    );
  }),
).pipe(Command.withDescription("List bundled and project test events offline"));
export const example = Command.make(
  "example",
  {
    source,
    name: Argument.String("event").pipe(Argument.withSchema(Project.Event)),
  },
  Effect.fn(function* ({ source, name }) {
    const built = yield* Project.example(source, name);
    yield* show(
      Schema.Json,
      yield* Schema.decodeUnknownEffect(Project.json)(built.body),
      (b) => JSON.stringify(b, null, 2),
    );
  }),
).pipe(Command.withDescription("Print an example payload without sending it"));
export const inspect = Command.make(
  "inspect",
  {
    delivery,
    body: Flag.Boolean("body").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Include the original local body. It can contain sensitive data.",
      ),
    ),
  },
  Effect.fn(function* ({ delivery, body }) {
    const entry = yield* Dev.inspect(delivery);
    if (body)
      return yield* show(
        Schema.Struct({ ...Dev.Summary.fields, body: Schema.String }),
        { ...Dev.summary(entry), body: entry.body },
        (r) => describe(r) + "\n" + r.body,
      );
    yield* show(Dev.Summary, Dev.summary(entry), describe);
  }),
).pipe(Command.withDescription("Show a local delivery's attempts"));
export const replay = Command.make(
  "replay",
  { delivery },
  Effect.fn(function* ({ delivery }) {
    const active = yield* Dev.required;
    yield* report(yield* Dev.replay(delivery, active), active.session.to);
  }),
).pipe(
  Command.withDescription("Resend a local delivery to its original handler"),
);
export const scenario = Command.make(
  "scenario",
  { source, name },
  Effect.fn(function* ({ source, name }) {
    const active = yield* Dev.required;
    const { results: rows, error } = yield* Dev.runScenario(
      source,
      name,
      active,
    );
    yield* Console.error(
      "Local simulation → " + new URL(active.session.to).href,
    );
    yield* show(Schema.Array(Dev.Summary), rows, (results) =>
      results.map(describe).join("\n\n"),
    );
    if (error !== undefined) return yield* problem(error);
    if (rows.some((r) => !r.ok)) process.exitCode = 1;
  }),
).pipe(
  Command.withDescription(
    "Send a sequence of local events sharing resource identities",
  ),
);
const fixtureName = Flag.String("name").pipe(Flag.withSchema(Project.Name));
const saved = (result: { file: string; masked: boolean }) =>
  show(
    Schema.Struct({ file: Schema.String, masked: Schema.Boolean }),
    result,
    (r) =>
      "Saved " +
      r.file +
      (r.masked
        ? " (values masked, review keys and replace placeholders before use)"
        : ""),
  );
const capture = Command.make(
  "capture",
  {
    requestId: Argument.String("request").pipe(Argument.withSchema(RequestId)),
    name: fixtureName,
  },
  Effect.fn(function* ({ requestId, name }) {
    const environmentId = yield* environment;
    const api = yield* client;
    const request = yield* api.requests.get({
      params: { environmentId, requestId },
    });
    if (!request.source) return yield* problem("This request has no source.");
    const body = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(request.body),
      catch: () => problem("Only UTF-8 JSON bodies can be captured."),
    });
    const result = yield* Project.save(request.source, name, body, false);
    yield* actedOnEnvironment(environmentId);
    yield* saved(result);
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Save a masked JSON fixture from a managed request. Never includes headers.",
  ),
);
const save = Command.make(
  "save",
  {
    delivery,
    name: fixtureName,
    reviewed: Flag.Boolean("reviewed").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Keep body values after reviewing the payload for sensitive data",
      ),
    ),
  },
  Effect.fn(function* ({ delivery, name, reviewed }) {
    const entry = yield* Dev.inspect(delivery);
    const result = yield* Project.save(
      entry.source,
      name,
      entry.body,
      reviewed,
    );
    yield* target;
    yield* saved(result);
  }),
).pipe(
  Command.withDescription(
    "Save a local JSON payload with values masked by default",
  ),
);
export const fixtures = Command.make("fixtures").pipe(
  Command.withDescription("Manage this project's test data"),
  Command.withSubcommands([save, capture]),
);
