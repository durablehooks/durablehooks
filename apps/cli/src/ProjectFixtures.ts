/** Worktree fixtures are data only. An unfamiliar source can exercise the same
 * local delivery loop as a bundled provider without importing project code. */
import { createHash, randomBytes } from "node:crypto";
import {
  readFile,
  readdir,
  mkdir,
  writeFile,
  realpath,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import * as Fixtures from "@durablehooks/fixtures/Fixtures";
import * as Fresh from "@durablehooks/fixtures/Fresh";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { DateTime, Effect, Option, Schema } from "effect";
import { nearest, current } from "./DevelopmentProject.ts";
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
// Only the active source inherits its signing preset's bundled examples.
// Files and scenarios still belong to the project's own source name.
const providerFor = (source: string) =>
  Effect.map(current, (session) =>
    session?.source === source ? (session.preset ?? source) : source,
  );
const projectHome = Effect.map(nearest, ({ root }) =>
  join(root, ".durablehooks"),
);
const read = Effect.fn("ProjectFixtures.read")(function* (
  folder: string,
  source: string,
  name: string,
) {
  if (!Schema.is(SourceName)(source) || !Schema.is(Name)(name))
    return yield* problem("Invalid source or fixture name.");
  const home = yield* projectHome;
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
    catch: () =>
      problem(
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
export const list = Effect.fn("ProjectFixtures.list")(function* (
  source: string,
) {
  if (!Schema.is(SourceName)(source)) return yield* problem("Invalid source.");
  const dir = join(yield* projectHome, "fixtures", source);
  const files = yield* Effect.tryPromise({
    try: async () => ((await realpath(dir)) === dir ? readdir(dir) : []),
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
) {
  const fixture = Fixtures.find(yield* providerFor(source), event);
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
  const body = yield* read("fixtures", source, event);
  if (Option.isNone(Schema.decodeUnknownOption(json)(body)))
    return yield* problem("Project fixtures must contain valid JSON.");
  return { body, headers: { "content-type": "application/json" } };
});
export const scenario = Effect.fn("ProjectFixtures.scenario")(function* (
  source: string,
  name: string,
) {
  if (
    (yield* providerFor(source)) === "polar" &&
    name === "subscription-lifecycle"
  )
    return [
      "subscription.created",
      "subscription.active",
      "subscription.cycled",
      "subscription.canceled",
      "subscription.revoked",
    ];
  return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Events))(
    yield* read("scenarios", source, name),
  ).pipe(
    Effect.mapError(() =>
      problem("A scenario is a JSON array of 1–30 event names."),
    ),
  );
});
/** Export is explicit. Never export headers or credentials. Mask all string and
 * numeric values by default because even unremarkable keys can carry PII. */
export const save = Effect.fn("ProjectFixtures.save")(function* (
  source: string,
  name: string,
  body: string,
  reviewed: boolean,
) {
  if (
    !Schema.is(SourceName)(source) ||
    !Schema.is(Name)(name) ||
    Option.isSome(Fixtures.find(yield* providerFor(source), name))
  )
    return yield* problem("Choose a new project fixture name.");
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
            ? "[redacted]"
            : typeof value === "number"
              ? 0
              : value,
    2,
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
      await writeFile(file, content + "\n", { flag: "wx", mode: 0o600 });
    },
    catch: () =>
      problem(
        "Cannot save fixture. Choose an unused name in a writable project directory.",
      ),
  });
  return { file, masked: !reviewed };
});
