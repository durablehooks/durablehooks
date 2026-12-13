/** Worktree fixtures are data only. An unfamiliar source can exercise the same
 * local delivery loop as a bundled provider without importing project code. */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir, mkdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as Fresh from "@durablehooks/fixtures/Fresh";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { DateTime, Effect, Option, Predicate, Schema } from "effect";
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
const Events = Schema.Array(Event).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(30),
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
): Effect.Effect<Record<string, string>, CommandProblem> => {
  const given = sending.headers["x-github-event"]?.trim();
  const value =
    given || !sending.bodyGiven
      ? undefined
      : Option.getOrUndefined(Fixtures.eventOf("github", event))?.value;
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
    readonly active?: Active | undefined;
    readonly sending?: Sending | undefined;
  } = {},
) {
  // Before the project, a file or anything is sent or saved.
  if (!Schema.is(Event)(event)) return yield* badEvent();
  const { seed, active, sending } = options;
  const provider = active
    ? examplesOf(source, active.session.preset)
    : yield* providerFor(source);
  const fixture = Fixtures.find(provider, event);
  if (Option.isSome(fixture)) {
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
    return fixture.value.build(Fresh.make(yield* DateTime.now, bytes));
  }
  const plain = { "content-type": "application/json" };
  const body = sending?.bodyGiven
    ? ""
    : yield* read(
        "fixtures",
        source,
        event,
        active,
        unknownEvent(source, provider, event),
      );
  if (
    !sending?.bodyGiven &&
    Option.isNone(Schema.decodeUnknownOption(json)(body))
  )
    return yield* problem("Project fixtures must contain valid JSON.");
  const headers =
    sending !== undefined && provider === "github"
      ? { ...plain, ...(yield* githubHeaders(source, event, sending)) }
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
export const scenario = Effect.fn("ProjectFixtures.scenario")(function* (
  source: string,
  name: string,
  active?: Active,
) {
  const bundled = builtinScenarios.get(
    (active
      ? examplesOf(source, active.session.preset)
      : yield* providerFor(source)) +
      " " +
      name,
  );
  if (bundled !== undefined) return bundled;
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Events))(
    yield* read("scenarios", source, name, active),
  ).pipe(
    Effect.mapError(() =>
      problem("A scenario is a JSON array of 1–30 event names."),
    ),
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
