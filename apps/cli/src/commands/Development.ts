/** Account-free development commands. Worktree-local operations never resolve
 * a hosted API target, even when the user has a production login. */
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { bind, nearest, selectCommand } from "../DevelopmentProject.ts";
import * as Dev from "../Development.ts";
import { problem } from "../CommandResult.ts";
import * as LocalAnswer from "../LocalAnswer.ts";
import * as LocalDiagnosis from "../LocalDiagnosis.ts";
import * as Project from "../ProjectFixtures.ts";
import {
  show,
  client,
  dh,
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
// Each thing once, for people who hear every line: the hint and sent header
// names only when the result failed, and one next command.
// With the answer already shown below, the next command is the plain one.
const describe = (r: Dev.Summary, answered = false) => {
  const last = r.attempts.at(-1);
  const next = answered
    ? r.next
    : LocalDiagnosis.forTerminal(r.next, {
        id: r.id,
        fault: r.fault ?? null,
        ok: r.ok,
        attempts: r.attempts,
      });
  return [
    r.source + " · " + r.event + " · " + r.id,
    ...(r.fault === undefined
      ? []
      : ["Fault       " + r.fault + " · expects 400, 401 or 403"]),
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
    ...(r.note === undefined ? [] : [r.note]),
    ...(r.hint === undefined ? [] : [r.hint]),
    ...(!r.ok && last?.sentHeaders !== undefined
      ? ["Sent headers: " + last.sentHeaders.join(", ")]
      : []),
    ...(next === undefined ? [] : ["Next: " + next]),
  ].join("\n");
};
/** `--response`: a developer's request to read one local answer. */
export const responseFlag = Flag.Boolean("response").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Show the start of the local handler's answer on this terminal. Never saved or included in --json.",
  ),
);
/** The answer goes only to a person at a terminal: never into --json,
 * a pipe or a file an agent or a log collects. */
export const answerAllowed = Effect.gen(function* () {
  if ((yield* dh).json)
    return yield* problem(
      "--response prints to a terminal only. Omit --json to read the answer.",
    );
  if (!process.stdout.isTTY)
    return yield* problem(
      "--response prints to a terminal only. Run it in your own terminal, not through a pipe or an agent.",
    );
});
export const report = Effect.fn("Development.report")(function* (
  run: Dev.Run,
  to: string,
) {
  const r = run.summary;
  yield* Console.error("Local simulation → " + new URL(to).href);
  yield* show(Dev.Summary, r, (shown) =>
    describe(shown, run.answer !== undefined),
  );
  if (run.answer !== undefined)
    yield* Console.log(
      LocalAnswer.describe(r.attempts.at(-1)?.status ?? null, run.answer),
    );
  if (!r.ok) process.exitCode = 1;
});
// Name each key's variable after its scheme, or after the source when two
// selected targets would otherwise suggest the same variable.
const variableOf = (scheme: Dev.Described) =>
  scheme.preset === "stripe"
    ? "STRIPE_WEBHOOK_SECRET"
    : "DURABLEHOOKS_SIGNING_SECRET";
const variable = (target: Dev.Described, all: ReadonlyArray<Dev.Described>) => {
  const name = variableOf(target);
  if (
    !all.some(
      (other) =>
        other.source !== target.source &&
        other.signingKeyFile !== null &&
        variableOf(other) === name,
    )
  )
    return name;
  const own = target.source.toUpperCase().replaceAll("-", "_");
  return (/^[0-9]/.test(own) ? "DH_" : "") + own + "_WEBHOOK_SECRET";
};
const quoted = (file: string) => "'" + file.replaceAll("'", "'\\''") + "'";
const signingLines = (
  t: Dev.Described,
  all: ReadonlyArray<Dev.Described>,
): ReadonlyArray<string> => {
  if (t.signingKeyFile === null) return ["Unsigned local requests"];
  const again = selectCommand({
    source: t.source,
    to: t.to,
    preset: t.preset,
  });
  switch (t.signingKey) {
    case "missing":
      return ["Signing key missing. Run " + again + " to create it."];
    case "invalid":
      return [
        "Signing key at " +
          t.signingKeyFile +
          " is damaged. Move it aside, then run " +
          again +
          ".",
      ];
    default:
      return [
        "Development signing key file: " + t.signingKeyFile,
        "export " +
          variable(t, all) +
          '="$(cat < ' +
          quoted(t.signingKeyFile) +
          ')"',
      ];
  }
};
const block = (t: Dev.Described, all: ReadonlyArray<Dev.Described>) => [
  (t.signingKey === "missing" || t.signingKey === "invalid"
    ? "Needs attention · "
    : "Ready · ") +
    t.source +
    " → " +
    t.to,
  ...signingLines(t, all),
];
const tryLine = Effect.fn("Development.tryLine")(function* (source: string) {
  const first = (yield* Project.list(source))[0];
  return (
    "Try: dh trigger --dev " +
    source +
    " " +
    (first?.event ?? `--data '{"hello":"world"}'`)
  );
});
const Selected = Schema.Struct({
  source: SourceName,
  to: Schema.String,
  preset: Schema.NullOr(PresetName),
  signingKeyFile: Schema.NullOr(Schema.String),
});
// One target keeps the shape scripts already read; every listing also has
// targets, the same for one as for several.
const Status = Schema.Struct({
  source: Schema.optionalKey(SourceName),
  to: Schema.optionalKey(Schema.String),
  preset: Schema.optionalKey(Schema.NullOr(PresetName)),
  signingKeyFile: Schema.optionalKey(Schema.NullOr(Schema.String)),
  targets: Schema.Array(Dev.Described),
});
const selected = ({ source, to, preset, signingKeyFile }: Dev.Described) => ({
  source,
  to,
  preset,
  signingKeyFile,
});
export const dev = Command.make(
  "dev",
  {
    source: source.pipe(Argument.optional),
    to: Flag.String("to").pipe(
      Flag.withDescription(
        "Loopback handler for this source, such as localhost:3000/hook",
      ),
      Flag.optional,
    ),
    stop: Flag.Boolean("stop").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Deselect this project's local targets, or only the named source's, retaining history and keys",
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
      if (Option.isSome(to) || Option.isSome(as))
        return yield* problem(
          "Use dh dev --stop for every target, or dh dev <source> --stop for one.",
        );
      yield* target;
      const { remaining } = yield* Dev.stop(Option.getOrUndefined(source));
      return yield* show(
        Schema.Struct({
          stopped: Schema.Boolean,
          remaining: Schema.Array(Schema.String),
        }),
        { stopped: true, remaining },
        () =>
          Option.isSome(source)
            ? "Stopped " +
              source.value +
              "." +
              (remaining.length
                ? " Still selected: " + remaining.join(", ") + "."
                : "")
            : "Local simulation stopped. Use dh dev to check for an enclosing session.",
      );
    }
    if (Option.isNone(to)) {
      if (Option.isSome(source) || Option.isSome(as))
        return yield* problem(
          "Choose a loopback address with --to localhost:3000/webhooks.",
        );
      const { targets } = yield* Dev.status;
      yield* target;
      const [first] = targets;
      const tried = first ? [yield* tryLine(first.source)] : [];
      yield* show(
        Status,
        {
          ...(targets.length === 1 && first ? selected(first) : {}),
          targets,
        },
        () =>
          [
            ...targets.flatMap((t) => block(t, targets)),
            ...tried,
            ...(targets.length > 1
              ? ["Stop one: dh dev <source> --stop    Stop all: dh dev --stop"]
              : []),
            "Use dh login and dh connect for a public endpoint.",
          ].join("\n"),
      );
      if (
        targets.some(
          (t) => t.signingKey === "missing" || t.signingKey === "invalid",
        )
      )
        process.exitCode = 1;
      return;
    }
    const prepared = yield* Dev.prepare(
      Option.getOrElse(source, () => "custom"),
      to.value,
      Option.getOrUndefined(as),
    );
    yield* target;
    const all = [prepared.target, ...prepared.others];
    const tried = yield* tryLine(prepared.target.source);
    yield* show(Selected, selected(prepared.target), () =>
      [
        ...block(prepared.target, all),
        ...(prepared.replaced
          ? [
              "Replaced " +
                prepared.replaced.source +
                " → " +
                new URL(prepared.replaced.to).href +
                ". Its earlier deliveries do not replay to the new target.",
            ]
          : []),
        ...prepared.others.map(
          (t) => "Also selected · " + t.source + " → " + t.to,
        ),
        tried,
        "Use dh login and dh connect for a public endpoint.",
      ].join("\n"),
    );
  }),
).pipe(
  Command.withDescription(
    "Show the local handlers or select one for a source with --to. No account required.",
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
    yield* show(Dev.Summary, Dev.summary(entry), (r) => describe(r));
  }),
).pipe(Command.withDescription("Show a local delivery's attempts"));
export const replay = Command.make(
  "replay",
  { delivery, response: responseFlag },
  Effect.fn(function* ({ delivery, response }) {
    if (response) yield* answerAllowed;
    const project = yield* Dev.required;
    const run = yield* Dev.replayShowing(delivery, project, response);
    const { session } = yield* bind(project, run.summary.source);
    yield* report(run, session.to);
  }),
).pipe(
  Command.withDescription("Resend a local delivery to its original handler"),
);
export const scenario = Command.make(
  "scenario",
  { source, name },
  Effect.fn(function* ({ source, name }) {
    const project = yield* Dev.required;
    const { session } = yield* bind(project, source);
    const { results: rows, error } = yield* Dev.runScenario(
      source,
      name,
      project,
    );
    yield* Console.error("Local simulation → " + new URL(session.to).href);
    yield* show(Schema.Array(Dev.Summary), rows, (results) =>
      results.map((r) => describe(r)).join("\n\n"),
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
