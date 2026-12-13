/** Account-free development commands. Worktree-local operations never resolve
 * a hosted API target, even when the user has a production login. */
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { Console, Effect, Option, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import * as CaptureHint from "../CaptureHint.ts";
import {
  bind,
  current,
  nearest,
  selectCommand,
} from "../DevelopmentProject.ts";
import * as Dev from "../Development.ts";
import { problem } from "../CommandResult.ts";
import * as LocalAnswer from "../LocalAnswer.ts";
import * as NextCommand from "../NextCommand.ts";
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
// names only when the result failed, and one next command
// (`LocalDiagnosis.ts`), the same one --json and the agent tools give.
const describe = (r: Dev.Summary) => {
  const last = r.attempts.at(-1);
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
    ...(r.warning === undefined ? [] : [r.warning]),
    ...(!r.ok && last?.sentHeaders !== undefined
      ? ["Sent headers: " + last.sentHeaders.join(", ")]
      : []),
    ...(r.next === undefined ? [] : ["Next: " + r.next]),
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
  yield* show(Dev.Summary, r, describe);
  if (run.answer !== undefined)
    yield* Console.log(
      LocalAnswer.describe(r.attempts.at(-1)?.status ?? null, run.answer),
    );
  if (!r.ok) process.exitCode = 1;
});
// Assign names in selection order so adding a handler never rewrites an
// export someone already pasted. Two sources can share a preset or even
// normalize to the same shell name (e.g. corp-sales and corp_sales).
const variableNames = (targets: ReadonlyArray<Dev.Described>) => {
  const used = new Set<string>();
  const names = new Map<string, string>();
  for (const target of targets) {
    if (target.signingKeyFile === null) continue;
    let name =
      target.preset === "stripe"
        ? "STRIPE_WEBHOOK_SECRET"
        : "DURABLEHOOKS_SIGNING_SECRET";
    if (used.has(name)) {
      const own = target.source.toUpperCase().replaceAll("-", "_");
      const base = (/^[0-9]/.test(own) ? "DH_" : "") + own;
      name = base + "_WEBHOOK_SECRET";
      for (let i = 2; used.has(name); i++)
        name = base + "_" + i + "_WEBHOOK_SECRET";
    }
    used.add(name);
    names.set(target.source, name);
  }
  return names;
};
const quoted = (file: string) => "'" + file.replaceAll("'", "'\\''") + "'";
const signingLines = (
  t: Dev.Described,
  name: string | undefined,
): ReadonlyArray<string> => {
  if (t.signingKeyFile === null || name === undefined)
    return ["Unsigned local requests"];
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
        "export " + name + '="$(cat < ' + quoted(t.signingKeyFile) + ')"',
      ];
  }
};
const block = (t: Dev.Described, names: ReadonlyMap<string, string>) => [
  (t.signingKey === "missing" || t.signingKey === "invalid"
    ? "Needs attention · "
    : "Ready · ") +
    t.source +
    " → " +
    t.to,
  ...signingLines(t, names.get(t.source)),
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
      const variables = variableNames(targets);
      const tried = first ? [yield* tryLine(first.source)] : [];
      yield* show(
        Status,
        {
          ...(targets.length === 1 && first ? selected(first) : {}),
          targets,
        },
        () =>
          [
            ...targets.flatMap((t) => block(t, variables)),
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
    const variables = variableNames(prepared.targets);
    const tried = yield* tryLine(prepared.target.source);
    yield* show(Selected, selected(prepared.target), () =>
      [
        ...block(prepared.target, variables),
        ...(prepared.replaced
          ? [
              "Replaced " +
                prepared.replaced.source +
                " → " +
                new URL(prepared.replaced.to).href +
                ". Its earlier deliveries do not replay to the new target.",
            ]
          : []),
        ...prepared.targets
          .filter((t) => t.source !== prepared.target.source)
          .map((t) => "Also selected · " + t.source + " → " + t.to),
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
const savedLine = (r: { file: string; masked: boolean }) =>
  "Saved " +
  r.file +
  (r.masked
    ? " (values masked, review keys and replace placeholders before use)"
    : "");
const saved = (result: { file: string; masked: boolean }) =>
  show(
    Schema.Struct({ file: Schema.String, masked: Schema.Boolean }),
    { file: result.file, masked: result.masked },
    savedLine,
  );
// What a capture says beside the file: how the original was checked and
// what to restore before a local 2xx means anything (`CaptureHint.ts`).
const Captured = Schema.Struct({
  file: Schema.String,
  masked: Schema.Boolean,
  source: Schema.String,
  verification: Schema.NullOr(CaptureHint.Status),
  checkedAs: Schema.NullOr(CaptureHint.Known),
  placeholders: Schema.Boolean,
  hints: Schema.Array(Schema.String),
});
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
    // The local target only sharpens the hint: a damaged session never
    // stops a capture that is already saved.
    const project = yield* current.pipe(Effect.orElseSucceed(() => undefined));
    const source = request.source;
    const hint = CaptureHint.make({
      source,
      name,
      requestId,
      target: NextCommand.forEnvironment(environmentId, yield* dh).target,
      verification: request.verification,
      local: project?.targets.find((t) => t.source === source),
      placeholders: result.placeholders,
    });
    yield* show(
      Captured,
      {
        file: result.file,
        masked: result.masked,
        source,
        verification: hint.verification,
        checkedAs: hint.checkedAs,
        placeholders: result.placeholders,
        hints: [
          ...hint.hints,
          "After reviewing synthetic values: dh fixtures test " +
            source +
            " " +
            name,
        ],
      },
      (r) => [savedLine(r), ...r.hints].join("\n"),
    );
  }, sessionEnded),
).pipe(
  Command.withDescription(
    "Save a masked JSON fixture from a managed request and say how to reproduce it locally. Never includes headers.",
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
const regression = Command.make(
  "test",
  { source, name },
  Effect.fn(function* ({ source, name }) {
    const project = yield* Dev.required;
    const active = yield* bind(project, source);
    const data = yield* Project.regression(active, name);
    yield* report(
      yield* Dev.sendShowing({ source, data }, project, false),
      active.session.to,
    );
  }),
).pipe(
  Command.withDescription(
    "Run a reviewed JSON fixture against dh dev only. Fail unless the handler accepts it.",
  ),
);
export const fixtures = Command.make("fixtures").pipe(
  Command.withDescription("Manage this project's test data"),
  Command.withSubcommands([save, capture, regression]),
);
