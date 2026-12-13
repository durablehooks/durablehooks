/** Worktree fixtures are data only. An unfamiliar source can exercise the same
 * local delivery loop as a bundled provider without importing project code. */
import { createHash, randomBytes } from "node:crypto";
import { readFile, readdir, mkdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as Fresh from "@durablehooks/fixtures/Fresh";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { DateTime, Effect, Option, Predicate, Schema } from "effect";
import * as PrivateFile from "./PrivateFile.ts";
import { nearest, current, type Active } from "./DevelopmentProject.ts";
import { problem } from "./CommandResult.ts";
// Provider topics such as orders/paid are external identifiers. Only project
// filenames need the narrower grammar, enforced again at the I/O boundary.
export const Event = Schema.NonEmptyString;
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
// name was mistyped (the bundled ones), and how to write one, with the
// header a provider names its events in, which a file does not carry.
const unknownEvent = (source: string, provider: string, event: string) => {
  const bundled = Fixtures.forProvider(provider).map((f) => f.event);
  const header = Option.match(Fixtures.eventHeader(provider, event), {
    onNone: () => "",
    onSome: (h) => ", and add -H '" + h + "'",
  });
  return (
    "No " +
    source +
    " event " +
    event +
    "." +
    (bundled.length > 0 ? " Built in: " + bundled.join(", ") + "." : "") +
    " For another, save its JSON body as .durablehooks/fixtures/" +
    source +
    "/" +
    event +
    ".json in the project, or pass it with -d @event.json" +
    header +
    "."
  );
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
export const example = Effect.fn("ProjectFixtures.example")(function* (
  source: string,
  event: string,
  seed?: string,
  active?: Active,
  // `-d` supplies the body: an event with no file of its own is only a name.
  bodyGiven = false,
) {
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
  if (bodyGiven)
    return { body: "", headers: { "content-type": "application/json" } };
  const body = yield* read(
    "fixtures",
    source,
    event,
    active,
    unknownEvent(source, provider, event),
  );
  if (Option.isNone(Schema.decodeUnknownOption(json)(body)))
    return yield* problem("Project fixtures must contain valid JSON.");
  return { body, headers: { "content-type": "application/json" } };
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
