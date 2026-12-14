/**
 * Routing, applied whole, connected one destination at a time, and read
 * back on SQLite in memory: versions, what was added outside a file, a
 * file refused for leaving it out, the change log, and a write that lost
 * to another made again on top of it rather than over it.
 */
import { describe, expect } from "bun:test";
import {
  type ConnectInput,
  Routing,
} from "@durablehooks/routing/application/Routing";
import { RoutingRepository } from "@durablehooks/routing/application/RoutingRepository";
import { Added } from "@durablehooks/routing/domain/Added";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import {
  DestinationUrl,
  RoutingDefinition,
} from "@durablehooks/routing/domain/RoutingDefinition";
import { RoutingApplied } from "@durablehooks/routing/domain/RoutingEvent";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Option, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import * as BunDatabase from "../src/BunDatabase.ts";
import { Database } from "../src/Database.ts";
import * as RoutingRepositorySqlite from "../src/RoutingRepositorySqlite.ts";
import { changeLog, routing as routingTable } from "../src/schema.ts";
import { environmentId, TestLayer } from "./support.ts";

const decode = Schema.decodeUnknownSync(RoutingDefinition);

const definition = (url: string) =>
  decode({
    destinations: { billing: { url } },
    connections: [{ source: "stripe", destination: "billing" }],
  });

const hello = SourceName.make("hello");
const app = DestinationName.make("app");
const appUrl = DestinationUrl.make("https://app.example.com/webhooks");

/**
 * Connects `hello` to `app`, adding it at `appUrl` when it is new; with
 * `url: null`, naming no URL.
 */
const connectApp = (
  overrides: Partial<Omit<ConnectInput, "url">> & {
    readonly url?: DestinationUrl | null;
  } = {},
) =>
  Effect.gen(function* () {
    const routing = yield* Routing;
    const { url = appUrl, ...rest } = overrides;
    return yield* routing.connect({
      environmentId,
      source: hello,
      destination: app,
      by: "usr_1",
      ...rest,
      ...(url === null ? {} : { url }),
    });
  });

/** The change log's routing rows, oldest first, as their payloads. */
const logged = Effect.gen(function* () {
  const db = yield* Database;
  const rows = yield* db.select().from(changeLog).orderBy(asc(changeLog.seq));
  return rows.map((row) => row.payload as Record<string, unknown>);
});

describe("Routing on SQLite", () => {
  it.effect(
    "an environment starts with routing that sends nothing anywhere",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;

        const current = yield* routing.current;

        expect(current.version).toBe(0);
        expect(current.appliedAt).toBeNull();
        expect(current.definition).toEqual(RoutingDefinition.empty);
        expect(current.added).toEqual(Added.none);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "applying a definition replaces the one in force and counts the version up",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        yield* TestClock.setTime(Date.UTC(2026, 10, 26, 12, 0, 0));

        const first = yield* routing.apply({
          environmentId,
          definition: definition("http://localhost:3000/a"),
        });
        const second = yield* routing.apply({
          environmentId,
          definition: definition("http://localhost:3000/b"),
        });
        const current = yield* routing.current;

        expect([first.version, second.version]).toEqual([1, 2]);
        expect(current.version).toBe(2);
        expect(current.definition).toEqual(
          definition("http://localhost:3000/b"),
        );
        expect(current.appliedAt && DateTime.formatIso(current.appliedAt)).toBe(
          "2026-11-26T12:00:00.000Z",
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("each application is recorded in the change log", () =>
    Effect.gen(function* () {
      const routing = yield* Routing;
      const db = yield* Database;

      yield* routing.apply({
        environmentId,
        definition: definition("http://localhost:3000/a"),
      });
      const log = yield* db
        .select()
        .from(changeLog)
        .orderBy(asc(changeLog.seq));

      expect(log.map((row) => [row.kind, row.subjectId])).toEqual([
        ["RoutingApplied", "routing"],
      ]);
      expect(log[0]?.payload).toMatchObject({ version: 1 });
      // A definition applied whole connected nothing, and says no one.
      expect(log[0]?.payload).not.toHaveProperty("connected");
      expect(log[0]?.payload).not.toHaveProperty("by");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("routing stored before `added` reads as nothing added", () =>
    Effect.gen(function* () {
      const routing = yield* Routing;
      const db = yield* Database;
      yield* db.insert(routingTable).values({
        id: 1,
        version: 3,
        appliedAt: Date.UTC(2026, 10, 1),
        definition: Schema.encodeSync(Schema.toCodecJson(RoutingDefinition))(
          definition("https://billing.example.com/in"),
        ),
      });

      const current = yield* routing.current;

      expect(current.version).toBe(3);
      expect(current.added).toEqual(Added.none);
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Connecting on SQLite", () => {
  it.effect(
    "connecting on empty routing adds the destination and the connection, as a version",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;

        const connected = yield* connectApp();
        const current = yield* routing.current;

        expect(connected.version).toBe(1);
        expect(current.version).toBe(1);
        expect(current.appliedAt).not.toBeNull();
        expect(
          Schema.encodeSync(RoutingDefinition)(current.definition),
        ).toEqual({
          destinations: { app: { url: "https://app.example.com/webhooks" } },
          connections: [{ source: "hello", destination: "app" }],
        });
        expect(current.added.destinations.map(String)).toEqual(["app"]);
        expect(current.added.connections).toMatchObject([
          { source: "hello", destination: "app" },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "connecting to a destination a file applied adds only the connection",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        yield* routing.apply({
          environmentId,
          definition: definition("https://billing.example.com/in"),
        });

        const connected = yield* connectApp({
          destination: DestinationName.make("billing"),
          url: null,
        });

        expect(connected.version).toBe(2);
        expect(connected.definition.connections).toMatchObject([
          { source: "stripe", destination: "billing" },
          { source: "hello", destination: "billing" },
        ]);
        expect(connected.added.destinations.map(String)).toEqual([]);
        expect(connected.added.connections).toMatchObject([
          { source: "hello", destination: "billing" },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the same connection twice makes no new version and no second event",
    () =>
      Effect.gen(function* () {
        const first = yield* connectApp();
        const again = yield* connectApp();
        const log = yield* logged;

        expect(again.version).toBe(first.version);
        expect(again.added).toEqual(first.added);
        expect(log).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a destination's name taken by another URL is refused, and nothing changes",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        yield* connectApp();

        const refused = yield* connectApp({
          source: SourceName.make("github"),
          url: DestinationUrl.make("https://elsewhere.example.com/in"),
        }).pipe(Effect.flip);
        const current = yield* routing.current;

        expect(refused).toMatchObject({
          _tag: "DestinationExists",
          name: "app",
        });
        expect(current.version).toBe(1);
        expect(current.definition.connections).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a destination not there, with no URL to add it at, is not found",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;

        const refused = yield* connectApp({ url: null }).pipe(Effect.flip);

        expect(refused).toMatchObject({
          _tag: "DestinationNotFound",
          name: "app",
        });
        expect((yield* routing.current).version).toBe(0);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("what was added is kept across connects", () =>
    Effect.gen(function* () {
      yield* connectApp();
      const second = yield* connectApp({
        source: SourceName.make("github"),
        url: null,
      });
      const third = yield* connectApp({
        destination: DestinationName.make("laptop"),
        url: DestinationUrl.make("http://localhost:3000/hooks"),
        via: "listen",
      });

      expect(second.added.destinations.map(String)).toEqual(["app"]);
      expect(third.version).toBe(3);
      expect(third.added.destinations.map(String)).toEqual(["app", "laptop"]);
      expect(third.added.connections).toMatchObject([
        { source: "hello", destination: "app" },
        { source: "github", destination: "app" },
        { source: "hello", destination: "laptop" },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a version made by connecting says what it connected, and who asked",
    () =>
      Effect.gen(function* () {
        yield* connectApp({ by: "key_ci" });
        const [event] = yield* logged;

        expect(event).toMatchObject({
          _tag: "RoutingApplied",
          version: 1,
          connected: { source: "hello", destination: "app" },
          by: "key_ci",
        });
        expect(
          Schema.decodeUnknownSync(Schema.toCodecJson(RoutingApplied))(event),
        ).toBeInstanceOf(RoutingApplied);
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Applying a file over what was added", () => {
  /** A file that has `billing` and not what was connected. */
  const behind = definition("https://billing.example.com/in");
  /** A file that has `billing` and what was connected. */
  const caughtUp = decode({
    destinations: {
      billing: { url: "https://billing.example.com/in" },
      app: { url: "https://app.example.com/webhooks" },
    },
    connections: [
      { source: "stripe", destination: "billing" },
      { source: "hello", destination: "app" },
    ],
  });

  it.effect(
    "a file that leaves out what was added is refused, naming it, and nothing changes",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        yield* connectApp();
        yield* connectApp({
          destination: DestinationName.make("laptop"),
          url: DestinationUrl.make("http://localhost:3000/hooks"),
          via: "listen",
        });
        const before = yield* routing.current;

        const refused = yield* routing
          .apply({ environmentId, definition: behind })
          .pipe(Effect.flip);
        const after = yield* routing.current;

        expect(refused).toMatchObject({
          _tag: "RoutingAhead",
          version: 2,
          destinations: [
            {
              name: "app",
              url: "https://app.example.com/webhooks",
              via: "dispatch",
            },
            {
              name: "laptop",
              url: "http://localhost:3000/hooks",
              via: "listen",
            },
          ],
          connections: [
            { source: "hello", destination: "app" },
            { source: "hello", destination: "laptop" },
          ],
        });
        expect(after).toEqual(before);
        expect(yield* logged).toHaveLength(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a file that includes what was added is applied, and empties it",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        yield* connectApp();

        const applied = yield* routing.apply({
          environmentId,
          definition: caughtUp,
        });

        expect(applied.version).toBe(2);
        expect(applied.added).toEqual(Added.none);
        expect((yield* routing.current).added).toEqual(Added.none);
        // Nothing added now: the file it was behind applies again.
        const again = yield* routing.apply({
          environmentId,
          definition: behind,
        });
        expect(again.version).toBe(3);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("forced, a file that leaves it out removes it", () =>
    Effect.gen(function* () {
      const routing = yield* Routing;
      yield* connectApp();

      const applied = yield* routing.apply({
        environmentId,
        definition: behind,
        force: true,
      });

      expect(applied.added).toEqual(Added.none);
      expect(Object.keys(applied.definition.destinations)).toEqual(["billing"]);
      expect(applied.definition.targetsFor(hello)).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );
});

/**
 * Another write, to be let in just before the next `save` the use cases
 * make: a write that landed between their read and their own.
 */
class Meanwhile extends Context.Service<
  Meanwhile,
  Ref.Ref<Option.Option<Effect.Effect<void>>>
>()("@durablehooks/sqlite/test/Meanwhile") {
  static readonly layer = Layer.effect(
    Meanwhile,
    Ref.make<Option.Option<Effect.Effect<void>>>(Option.none()),
  );
}

/** The real repository, letting `Meanwhile`'s write in first. */
const Racing = Layer.effect(
  RoutingRepository,
  Effect.gen(function* () {
    const real = yield* RoutingRepository;
    const meanwhile = yield* Meanwhile;
    return RoutingRepository.of({
      load: real.load,
      saveReviewed: real.saveReviewed,
      save: (routing, events, over) =>
        Effect.gen(function* () {
          const other = yield* Ref.getAndSet(meanwhile, Option.none());
          if (Option.isSome(other)) {
            yield* other.value;
          }
          return yield* real.save(routing, events, over);
        }),
    });
  }),
);

const RacingLayer = Routing.layer.pipe(
  Layer.provideMerge(Racing),
  Layer.provide(RoutingRepositorySqlite.layer),
  Layer.provideMerge(Meanwhile.layer),
  Layer.provideMerge(BunDatabase.layer({ filename: ":memory:" })),
);

/** Stores `definition` as the next version straight through the port. */
const storedMeanwhile = (next: RoutingDefinition) =>
  Effect.gen(function* () {
    const real = yield* RoutingRepository;
    const read = Option.getOrElse(yield* real.load, () => AppliedRouting.none);
    const wrote = yield* real.save(
      new AppliedRouting({
        version: read.version + 1,
        appliedAt: yield* DateTime.now,
        definition: next,
        added: read.added,
      }),
      [],
      read.version,
    );
    if (!wrote) {
      return yield* Effect.die(new Error("the other write did not land"));
    }
  }).pipe(Effect.orDie);

describe("Routing written over the version read", () => {
  it.effect(
    "a save over a version that is no longer in force writes nothing",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        const repository = yield* RoutingRepository;
        yield* routing.apply({
          environmentId,
          definition: definition("https://billing.example.com/a"),
        });

        const stale = yield* repository.save(
          new AppliedRouting({
            version: 1,
            appliedAt: yield* DateTime.now,
            definition: definition("https://billing.example.com/stale"),
            added: Added.none,
          }),
          [
            new RoutingApplied({
              environmentId,
              version: 1,
              occurredAt: yield* DateTime.now,
              definition: definition("https://billing.example.com/stale"),
            }),
          ],
          0,
        );
        const current = yield* routing.current;

        expect(stale).toBe(false);
        expect(current.version).toBe(1);
        expect(
          String(
            current.definition.target(DestinationName.make("billing"))?.url,
          ),
        ).toBe("https://billing.example.com/a");
        expect(yield* logged).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a connect that lost to another write lands on top of it, not over it",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        const meanwhile = yield* Meanwhile;
        const context = yield* Effect.context<RoutingRepository>();
        yield* Ref.set(
          meanwhile,
          Option.some(
            storedMeanwhile(definition("https://billing.example.com/in")).pipe(
              Effect.provideContext(context),
            ),
          ),
        );

        const connected = yield* connectApp();

        expect(connected.version).toBe(2);
        expect(Object.keys(connected.definition.destinations).sort()).toEqual([
          "app",
          "billing",
        ]);
        expect(connected.definition.connections).toHaveLength(2);
        const { created, ...saved } = connected;
        expect(created).toBe(true);
        expect(yield* routing.current).toEqual(new AppliedRouting(saved));
      }).pipe(Effect.provide(RacingLayer)),
  );

  it.effect(
    "a file applied while a connect lands is checked again, and refused for leaving it out",
    () =>
      Effect.gen(function* () {
        const routing = yield* Routing;
        const meanwhile = yield* Meanwhile;
        yield* Ref.set(
          meanwhile,
          Option.some(
            connectApp().pipe(
              Effect.provideService(Routing, routing),
              Effect.orDie,
              Effect.asVoid,
            ),
          ),
        );

        const refused = yield* routing
          .apply({
            environmentId,
            definition: definition("https://billing.example.com/in"),
          })
          .pipe(Effect.flip);

        expect(refused).toMatchObject({
          _tag: "RoutingAhead",
          version: 1,
          connections: [{ source: "hello", destination: "app" }],
        });
        expect(
          (yield* routing.current).definition.targetsFor(hello),
        ).toHaveLength(1);
      }).pipe(Effect.provide(RacingLayer)),
  );
});

it.effect(
  "older routing readers fail closed after a versioned subscriber is installed or removed",
  () =>
    Effect.gen(function* () {
      const routing = yield* Routing;
      const db = yield* Database;
      const legacy = Schema.decodeUnknownOption(
        Schema.toCodecJson(RoutingDefinition),
      );
      const subscriber = decode({
        destinations: {
          "acme.main": {
            url: "https://example.com/hooks",
            events: ["invoice.paid"],
          },
        },
        connections: [],
      });
      for (const definition of [
        subscriber,
        RoutingDefinition.empty,
        subscriber,
      ]) {
        yield* routing.apply({ environmentId, definition });
        const [row] = yield* db.select().from(routingTable);
        expect(Option.isNone(legacy(row?.definition))).toBe(true);
        expect((yield* routing.current).definition).toEqual(definition);
      }
    }).pipe(Effect.provide(TestLayer)),
);
