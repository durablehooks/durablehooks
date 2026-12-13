/** Worktree fixtures are data only. An unfamiliar source can exercise the same
 * local delivery loop as a bundled provider without importing project code. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir, mkdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as Fresh from "@durablehooks/fixtures/Fresh";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { DateTime, Effect, Option, Predicate, Result, Schema } from "effect";
import * as PrivateFile from "./PrivateFile.ts";
import { nearest, current, type Active } from "./DevelopmentProject.ts";
import { CommandProblem, problem } from "./CommandResult.ts";
// An event's name is a label a person or an agent chose. It is saved in
// history and printed, so it is checked before anything reads a project,
// a file or the network. Provider topics such as orders/paid are external
// identifiers, so it takes a slash; only project filenames need the
// narrower grammar (`Name`), enforced again at the I/O boundary.
export const Event = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,149}$/, {
    message:
      "An event name is letters, digits and . _ - / : up to 150 characters, starting with a letter or digit, such as workflow_job.completed",
  }),
);
/** Refused before anything is read, sent or saved. */
export const badEvent = () =>
  problem(
    "An event name is letters, digits and . _ - / : up to 150 characters, such as workflow_job.completed.",
  );
export const Listed = Schema.Array(
  Schema.Struct({ event: Event, description: Schema.String }),
);
export const Name = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,149}$/),
);
export const Copies = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 20 }),
);
export const json = Schema.fromJsonString(Schema.Json);
// A GitHub handler can check our Standard Webhooks delivery signature
// while exercising a GitHub payload. Other aliases keep their preset’s
// bundled examples. Only a selected source inherits them; files and
// scenarios still belong to the project's own source name.
const examplesOf = (source: string, preset: string | null | undefined) =>
  preset === "standard-webhooks" && Fixtures.providers.includes(source)
    ? source
    : (preset ?? source);
const providerFor = (source: string) =>
  Effect.map(current, (project) => {
    const target = project?.targets.find((t) => t.source === source);
    return target === undefined ? source : examplesOf(source, target.preset);
  });
const projectHome = Effect.map(nearest, ({ root }) =>
  join(root, ".durablehooks"),
);
const read = Effect.fn("ProjectFixtures.read")(function* (
  folder: string,
  source: string,
  name: string,
  active?: Active,
  missing?: string,
) {
  if (!Schema.is(SourceName)(source) || !Schema.is(Name)(name))
    return yield* problem("Invalid source or fixture name.");
  const home = active ? join(active.root, ".durablehooks") : yield* projectHome;
  return yield* Effect.tryPromise({
    try: async () => {
      const file = join(home, folder, source, name + ".json");
      const info = await stat(file);
      if (
        !info.isFile() ||
        info.size > 5242880 ||
        (await realpath(file)) !== file
      )
        throw new Error();
      const body = await readFile(file, "utf8");
      if (Buffer.byteLength(body) > 5242880) throw new Error();
      return body;
    },
    catch: (error) =>
      missing !== undefined &&
      Predicate.hasProperty(error, "code") &&
      error.code === "ENOENT"
        ? problem(missing)
        : problem(
            "Cannot read " +
              folder +
              "/" +
              source +
              "/" +
              name +
              ".json (must be a regular project file up to 5 MiB).",
          ),
  });
});
// Said when an event is neither bundled nor a project file: whether the
// name was mistyped (the bundled ones), and how to send another. GitHub
// names its events in a header that a project file does not keep: a body
// given with -d under a name GitHub could send is sent with that header,
// and a file needs it passed with -H.
const unknownEvent = (source: string, provider: string, event: string) => {
  const bundled = Fixtures.forProvider(provider).map((f) => f.event);
  const said =
    "No " +
    source +
    " event " +
    event +
    "." +
    (bundled.length > 0 ? " Built in: " + bundled.join(", ") + "." : "");
  const file = ".durablehooks/fixtures/" + source + "/";
  if (provider === "github")
    return Option.match(Fixtures.eventOf(provider, event), {
      onSome: ({ name, value }) =>
        said +
        " For another, pass its JSON body with -d @event.json: it is sent with " +
        name +
        ": " +
        value +
        " and a new x-github-delivery. A file saved as " +
        file +
        event +
        ".json also needs -H '" +
        name +
        ": " +
        value +
        "'.",
      onNone: () =>
        said +
        " Name another as GitHub does, such as workflow_job.completed, and pass its JSON body with -d @event.json, or save it in " +
        file +
        " and add -H 'x-github-event: <event>'.",
    });
  const header = Option.match(Fixtures.eventHeader(provider, event), {
    onNone: () =>
      Option.match(Fixtures.eventHeaderName(provider), {
        onNone: () => "",
        onSome: (name) => ", and add -H '" + name + ": <event>'",
      }),
    onSome: (h) => ", and add -H '" + h + "'",
  });
  return (
    said +
    " For another, save its JSON body as " +
    file +
    event +
    ".json in the project, or pass it with -d @event.json" +
    header +
    "."
  );
};
/** How a send says what it carries, when the event is not bundled. */
export interface Sending {
  readonly githubEvent?: string | undefined;
  /** `-d` (or an agent's `data`) supplies the body. */
  readonly bodyGiven: boolean;
  /** `-H`, by lower-cased name. */
  readonly headers: Readonly<Record<string, string>>;
}
// GitHub names an event in `x-github-event` and each delivery in
// `x-github-delivery`; a handler (Octokit's among them) refuses one
// without them. An unbundled event is sent with both: the event as -H
// gives it, else from a name GitHub could send when the body is given
// with it, never from a project file's name, which a person chose and
// which may be a masked capture's. The delivery is new for each send and
// saved with it, so --repeat and a replay send the same one, as GitHub's
// own redelivery does. A header given with -H wins.
const githubHeaders = (
  source: string,
  event: string,
  sending: Sending,
  via: "mcp" | "scenario" | undefined,
): Effect.Effect<Record<string, string>, CommandProblem> => {
  if (sending.githubEvent !== undefined)
    return Effect.succeed({
      "x-github-event": sending.githubEvent,
      "x-github-delivery": randomUUID(),
    });
  const given = sending.headers["x-github-event"]?.trim();
  const value =
    given || !sending.bodyGiven
      ? undefined
      : Option.getOrUndefined(Fixtures.eventOf("github", event))?.value;
  if (!given && value === undefined && via === "mcp")
    return Effect.fail(
      problem(
        sending.bodyGiven
          ? "Use a GitHub event such as workflow_job.completed with data."
          : "GitHub requires an event. dh does not guess it from the file's name. Pass githubEvent (for example workflow_run) alongside event in trigger_event.",
      ),
    );
  if (!given && value === undefined)
    return Effect.fail(
      problem(
        sending.bodyGiven
          ? event +
              " is not a GitHub event name, so dh cannot set x-github-event. Name it as GitHub does, such as workflow_job.completed, or add -H 'x-github-event: <event>'."
          : "GitHub names the event in x-github-event, which a project fixture does not keep, and dh does not guess it from the file's name. Add -H 'x-github-event: <event>', such as workflow_job, or name the event and give the file as the body: dh trigger --dev " +
              source +
              " workflow_job.completed -d @.durablehooks/fixtures/" +
              source +
              "/" +
              event +
              ".json",
      ),
    );
  return Effect.succeed({
    ...(value === undefined ? {} : { "x-github-event": value }),
    ...(sending.headers["x-github-delivery"]?.trim()
      ? {}
      : { "x-github-delivery": randomUUID() }),
  });
};
export const list = Effect.fn("ProjectFixtures.list")(function* (
  source: string,
) {
  if (!Schema.is(SourceName)(source)) return yield* problem("Invalid source.");
  const dir = join(yield* projectHome, "fixtures", source);
  const files = yield* Effect.tryPromise({
    try: async () =>
      (await realpath(dir)) === dir
        ? (await readdir(dir, { withFileTypes: true }))
            .filter((f) => f.isFile())
            .map((f) => f.name)
        : [],
    catch: () => problem("Cannot read fixtures."),
  }).pipe(Effect.orElseSucceed(() => [] as string[]));
  const builtin = Fixtures.forProvider(yield* providerFor(source)).map(
    ({ event, description }) => ({ event, description }),
  );
  return [
    ...builtin,
    ...files
      .filter((f) => f.endsWith(".json"))
      .map((f) => f.slice(0, -5))
      .filter((n) => Schema.is(Name)(n) && !builtin.some((b) => b.event === n))
      .sort()
      .map((event) => ({ event, description: "Project fixture" })),
  ];
});
// A file that is there, whatever else is wrong with it: a project file
// named as a built-in event or scenario would otherwise be passed over
// without a word.
const present = (file: string) =>
  Effect.promise(() =>
    stat(file).then(
      () => true,
      () => false,
    ),
  );
const shadowed = (source: string, event: string, active?: Active) =>
  Schema.is(SourceName)(source) && Schema.is(Name)(event)
    ? Effect.flatMap(
        active
          ? Effect.succeed(join(active.root, ".durablehooks"))
          : projectHome.pipe(Effect.orElseSucceed(() => undefined)),
        (home) =>
          home === undefined
            ? Effect.succeed(false)
            : present(join(home, "fixtures", source, event + ".json")),
      )
    : Effect.succeed(false);
/**
 * An event's body and headers: a bundled fixture built now, or a project
 * file. `sending` is given when it is about to be sent rather than shown:
 * then a body given with it stands in for a file, and an unbundled
 * GitHub event gets the headers GitHub names it in (`githubHeaders`).
 */
export const example = Effect.fn("ProjectFixtures.example")(function* (
  source: string,
  event: string,
  options: {
    readonly seed?: string | undefined;
    /** When a bundled example is built, so a scenario's steps tell one
     * history whatever the clock does between them. Now by default. */
    readonly at?: DateTime.Utc | undefined;
    readonly active?: Active | undefined;
    readonly sending?: Sending | undefined;
    readonly via?: "mcp" | "scenario" | undefined;
  } = {},
) {
  // Before the project, a file or anything is sent or saved.
  if (!Schema.is(Event)(event)) return yield* badEvent();
  const { seed, active, sending } = options;
  const provider = active
    ? examplesOf(source, active.session.preset)
    : yield* providerFor(source);
  const fixture = Fixtures.find(provider, event);
  if (
    sending?.githubEvent !== undefined &&
    (provider !== "github" || Option.isSome(fixture))
  )
    return yield* problem(
      "githubEvent is only for GitHub project fixtures. Built-in events already carry their own headers.",
    );
  if (Option.isSome(fixture)) {
    // A project file of the same name would be passed over without a word:
    // events are bundled over time (GitHub's workflow_run.completed among
    // them), and a project may have had its own file by that name first.
    if (yield* shadowed(source, event, active))
      return yield* problem(
        ".durablehooks/fixtures/" +
          source +
          "/" +
          event +
          ".json has a built-in event's name, and the built-in one would be sent instead. Rename the file, then use the new name.",
      );
    const bytes =
      seed === undefined
        ? randomBytes(1024)
        : Buffer.concat(
            Array.from({ length: 32 }, (_, i) =>
              createHash("sha256")
                .update(JSON.stringify([source, seed, i]))
                .digest(),
            ),
          );
    return fixture.value.build(
      Fresh.make(options.at ?? (yield* DateTime.now), bytes),
    );
  }
  const plain = { "content-type": "application/json" };
  const body = sending?.bodyGiven
    ? ""
    : yield* read(
        "fixtures",
        source,
        event,
        active,
        options.via === "scenario"
          ? "Missing project fixture " +
              event +
              ". Check the scenario step and fixture file."
          : options.via === "mcp"
            ? "Unknown event. Use list_events for this source or pass a custom body as data to trigger_event."
            : unknownEvent(source, provider, event),
      );
  if (
    !sending?.bodyGiven &&
    Option.isNone(Schema.decodeUnknownOption(json)(body))
  )
    return yield* problem("Project fixtures must contain valid JSON.");
  const headers =
    sending !== undefined && provider === "github"
      ? {
          ...plain,
          ...(yield* githubHeaders(source, event, sending, options.via)),
        }
      : plain;
  return { body, headers };
});
// Sequences of bundled events sharing one seed, so they name the same
// resources: a subscription through its life, a CI run failing and then
// passing on its rerun.
const builtinScenarios: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  [
    "polar subscription-lifecycle",
    [
      "subscription.created",
      "subscription.active",
      "subscription.cycled",
      "subscription.canceled",
      "subscription.revoked",
    ],
  ],
  [
    "github ci-rerun",
    ["workflow_run.completed", "workflow_run.completed.rerun"],
  ],
]);
/**
 * GitHub's name for an event as `x-github-event` carries it, such as
 * `workflow_job`: lower case and underscores, without the action, which
 * GitHub puts in the body.
 */
export const GitHubEvent = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z_]{0,63}$/),
);
// A project fixture in a GitHub scenario, with the event GitHub would name
// it in. A file keeps only the body, and its name is never taken as the
// event (`githubHeaders`), so the step says it. Exactly these two keys: a
// misspelt one must not send the fixture without its event.
const FixtureStep = Schema.Struct({ fixture: Name, githubEvent: GitHubEvent });
const decodeFixtureStep = Schema.decodeUnknownOption(FixtureStep, {
  onExcessProperty: "error",
});
/** One step of a scenario, ready to send: an event by name, and for a
 * GitHub project fixture the `x-github-event` its step gives. */
export interface Step {
  readonly event: string;
  readonly githubEvent?: string | undefined;
}
const fixtureStep = (fixture: string, githubEvent: string) =>
  JSON.stringify({ fixture, githubEvent });
// A step ready to send, or what is wrong with it. Every step is checked
// before any is sent, so a bad last step sends none of the others.
const checkStep = (
  provider: string,
  step: unknown,
): Result.Result<Step, string> => {
  if (typeof step === "string") {
    if (!Schema.is(Event)(step))
      return Result.fail(
        "an event name is letters, digits and . _ - / : up to 150 characters.",
      );
    if (provider === "github" && Option.isNone(Fixtures.find(provider, step)))
      return Result.fail(
        step +
          " is not a built-in GitHub event, and GitHub names its event in x-github-event, which a project fixture does not keep and dh does not take from its name. Write the step as " +
          fixtureStep(step, "<event>") +
          ", such as " +
          fixtureStep(step, "workflow_job") +
          ".",
      );
    return Result.succeed({ event: step });
  }
  return Option.match(decodeFixtureStep(step), {
    onNone: () =>
      Result.fail(
        "a step is an event name, or " +
          fixtureStep("<project fixture>", "<event>") +
          " with nothing else, for a GitHub project fixture: the file's name, and GitHub's event in lower case, such as workflow_job.",
      ),
    onSome: ({ fixture, githubEvent }) =>
      provider !== "github"
        ? Result.fail(
            "githubEvent is only for a GitHub source. Name the fixture alone: " +
              JSON.stringify(fixture) +
              ".",
          )
        : Option.isSome(Fixtures.find(provider, fixture))
          ? Result.fail(
              fixture +
                " is a built-in event and carries its own x-github-event. Name it alone: " +
                JSON.stringify(fixture) +
                ".",
            )
          : Result.succeed({ event: fixture, githubEvent }),
  });
};
const ScenarioFile = Schema.Array(Schema.Unknown).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(30),
);
const decodeScenarioFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(ScenarioFile),
);
/**
 * A scenario's steps, every one checked before the first is sent: a
 * built-in sequence, or the project's own file, a JSON array of 1 to 30
 * steps. A step is an event name, bundled or a project fixture, or for a
 * GitHub source a project fixture with its event, `{"fixture":
 * "custom-job-qa", "githubEvent": "workflow_job"}`.
 */
export const scenario = Effect.fn("ProjectFixtures.scenario")(function* (
  source: string,
  name: string,
  active?: Active,
) {
  const provider = active
    ? examplesOf(source, active.session.preset)
    : yield* providerFor(source);
  const file = ".durablehooks/scenarios/" + source + "/" + name + ".json";
  const bundled = builtinScenarios.get(provider + " " + name);
  if (bundled !== undefined) {
    const home =
      active && Schema.is(Name)(name) && Schema.is(SourceName)(source)
        ? join(active.root, ".durablehooks")
        : undefined;
    if (
      home !== undefined &&
      (yield* present(join(home, "scenarios", source, name + ".json")))
    )
      return yield* problem(
        file +
          " has a built-in scenario's name, and the built-in one would run instead. Rename the file, then run dh scenario " +
          source +
          " <new name>.",
      );
    return bundled.map((event): Step => ({ event }));
  }
  const steps = yield* Effect.flatMap(
    read("scenarios", source, name, active),
    (raw) =>
      Option.match(decodeScenarioFile(raw), {
        onNone: () =>
          Effect.fail(
            problem(
              "A scenario is a JSON array of 1–30 steps: event names, or " +
                fixtureStep("<project fixture>", "<event>") +
                " for a GitHub project fixture.",
            ),
          ),
        onSome: Effect.succeed,
      }),
  );
  const checked = steps.map((step) => checkStep(provider, step));
  const problems = checked.flatMap((each, i) =>
    Result.isFailure(each)
      ? ["Step " + (i + 1) + " of " + file + ": " + each.failure]
      : [],
  );
  if (problems.length > 0)
    return yield* problem(problems.join("\n") + "\nNothing was sent.");
  return checked.flatMap((each) =>
    Result.isSuccess(each) ? [each.success] : [],
  );
});
/** What a masked string reads as. A body that still has one was never
 * restored, so a handler's 2xx to it shows only that it was received. */
export const placeholder = "[redacted]";
// A body up to 5 MiB can nest deeper than the call stack, so the walk keeps
// its own stack.
const holds = (root: unknown): boolean => {
  const pending = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === placeholder) return true;
    if (typeof value === "object" && value !== null)
      for (const inner of Object.values(value)) pending.push(inner);
  }
  return false;
};
/** Whether a JSON body still has a masked string value, compared after
 * decoding, so an escaped spelling such as `"\u005bredacted]"` counts.
 * Only a `\u` escape can spell its characters, so a body with neither is
 * not decoded. Masked numbers read 0, which a real body can too, so only
 * strings are told apart. */
export const hasPlaceholders = (body: string): boolean =>
  (body.includes(placeholder) || body.includes("\\u")) &&
  Option.match(Schema.decodeUnknownOption(json)(body), {
    onNone: () => false,
    onSome: holds,
  });
/** Export is explicit. Never export headers or credentials. Mask all string and
 * numeric values by default because even unremarkable keys can carry PII. */
export const save = Effect.fn("ProjectFixtures.save")(function* (
  source: string,
  name: string,
  body: string,
  reviewed: boolean,
) {
  if (!Schema.is(SourceName)(source) || !Schema.is(Name)(name))
    return yield* problem("Choose a new project fixture name.");
  // A built-in event wins over a project file of the same name, and a
  // source can be selected with any preset's events later (`dh dev --as`).
  if (Fixtures.fixtures.some((fixture) => fixture.event === name))
    return yield* problem(
      "A built-in event has this name and would be sent instead. Choose another --name.",
    );
  const data = yield* Schema.decodeUnknownEffect(json)(body).pipe(
    Effect.mapError(() =>
      problem("Only JSON bodies can be saved as fixtures."),
    ),
  );
  const home = yield* projectHome;
  const file = join(home, "fixtures", source, name + ".json");
  const content = JSON.stringify(
    data,
    reviewed
      ? undefined
      : (_key: string, value: unknown) =>
          typeof value === "string"
            ? placeholder
            : typeof value === "number"
              ? 0
              : value,
  );
  if (Buffer.byteLength(content) + 1 > 5242880)
    return yield* problem("Saved fixture would exceed 5 MiB.");
  yield* Effect.tryPromise({
    try: async () => {
      const dir = join(home, "fixtures", source);
      for (const segment of [home, join(home, "fixtures"), dir]) {
        await mkdir(segment, { recursive: true, mode: 0o700 });
        if ((await realpath(segment)) !== segment) throw new Error();
      }
      await PrivateFile.create(file, content + "\n");
    },
    catch: () =>
      problem(
        "Cannot save fixture. Choose an unused name in a writable project directory.",
      ),
  });
  return { file, masked: !reviewed, placeholders: hasPlaceholders(content) };
});
