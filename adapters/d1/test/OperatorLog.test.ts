/**
 * The operator log, run for real against SQLite in memory: an action is
 * written before it is done, its end after, and the log pages newest first.
 * Its listener is told each action as it ended, and nothing it does
 * changes the action's result.
 */
import { describe, expect } from "bun:test";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { OperatorLog } from "@durablehooks/tenancy/application/OperatorLog";
import {
  type EndedAction,
  OperatorLogListener,
} from "@durablehooks/tenancy/application/OperatorLogListener";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import {
  ActionName,
  passkeySignIn,
  signIn,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { DateTime, Effect, Layer, Option, Ref, Schema } from "effect";
import { TestClock } from "effect/testing";
import { operatorLogLayer } from "./support.ts";

const start = Date.UTC(2026, 10, 28, 12, 0, 0);

const operator = new Operator({
  userId: UserId.make("user_operator"),
  email: "operator@example.test",
});
const suspend = ActionName.make("environment.suspend");
const target = { kind: "environment", id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC" };

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

/** The whole log, newest first. */
const everything = Effect.gen(function* () {
  const log = yield* OperatorLog;
  return (yield* log.list({ limit: 100 })).items;
});

describe("The operator log", () => {
  it.effect("records an action before it is done, and how it ended", () =>
    Effect.gen(function* () {
      const log = yield* OperatorLog;
      yield* TestClock.setTime(start);
      const seenDuring = yield* Ref.make<ReadonlyArray<string>>([]);

      const result = yield* log.record(
        { operator, action: suspend, target, reason: "abuse report 12" },
        Effect.gen(function* () {
          const rows = yield* everything;
          yield* Ref.set(
            seenDuring,
            rows.map((row) => row.outcome),
          );
          yield* TestClock.adjust("2 seconds");
          return "done";
        }),
      );
      const [row] = yield* everything;

      expect(result).toBe("done");
      // While the action ran, it was already in the log.
      expect(yield* Ref.get(seenDuring)).toEqual(["started"]);
      expect(row).toMatchObject({
        operatorUserId: operator.userId,
        operatorEmail: operator.email,
        action: "environment.suspend",
        target,
        reason: "abuse report 12",
        outcome: "succeeded",
      });
      expect(row && DateTime.toEpochMillis(row.at)).toBe(start);
      expect(row?.endedAt && DateTime.toEpochMillis(row.endedAt)).toBe(
        start + 2000,
      );
    }).pipe(Effect.provide(operatorLogLayer())),
  );

  it.effect("an action that fails is recorded as failed, and still fails", () =>
    Effect.gen(function* () {
      const log = yield* OperatorLog;

      const error = yield* log
        .record({ operator, action: suspend }, Effect.fail(new Refused()))
        .pipe(Effect.flip);
      const [row] = yield* everything;

      expect(error).toBeInstanceOf(Refused);
      expect(row).toMatchObject({
        outcome: "failed",
        target: null,
        reason: null,
      });
    }).pipe(Effect.provide(operatorLogLayer())),
  );

  it.effect("an action that cannot be recorded is not done", () =>
    Effect.gen(function* () {
      const log = yield* OperatorLog;
      const done = yield* Ref.make(false);

      const error = yield* log
        .record({ operator, action: suspend }, Ref.set(done, true))
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(PersistenceError);
      expect(yield* Ref.get(done)).toBe(false);
    }).pipe(
      Effect.provide(
        operatorLogLayer((real) => ({
          ...real,
          add: () =>
            Effect.fail(
              new PersistenceError({
                operation: "OperatorLogRepository.add",
                cause: "the database is unavailable",
              }),
            ),
        })),
      ),
    ),
  );

  it.effect(
    "an action whose end cannot be recorded stands, and its row says it started",
    () =>
      Effect.gen(function* () {
        const log = yield* OperatorLog;

        const result = yield* log.record(
          { operator, action: suspend },
          Effect.succeed("done"),
        );
        const rows = yield* everything;

        expect(result).toBe("done");
        expect(rows.map((row) => row.outcome)).toEqual(["started"]);
      }).pipe(
        Effect.provide(
          operatorLogLayer((real) => ({
            ...real,
            end: () =>
              Effect.fail(
                new PersistenceError({
                  operation: "OperatorLogRepository.end",
                  cause: "the database is unavailable",
                }),
              ),
          })),
        ),
      ),
  );

  it.effect(
    "a sign-in is recorded by address, and given its account once it succeeds",
    () =>
      Effect.gen(function* () {
        const log = yield* OperatorLog;

        // The attempt's own result is given back, whatever it was.
        const answers = [
          yield* log.signIn(operator.email, Effect.succeed(401), () =>
            Option.none(),
          ),
          yield* TestClock.adjust("1 second").pipe(
            Effect.andThen(
              log.signIn(operator.email, Effect.succeed(200), () =>
                Option.some(operator.userId),
              ),
            ),
          ),
        ];
        const [succeeded, refused] = yield* everything;

        expect(answers).toEqual([401, 200]);
        expect(refused).toMatchObject({
          action: signIn,
          operatorUserId: null,
          operatorEmail: operator.email,
          outcome: "failed",
        });
        expect(succeeded).toMatchObject({
          action: signIn,
          operatorUserId: operator.userId,
          outcome: "succeeded",
        });
      }).pipe(Effect.provide(operatorLogLayer())),
  );

  it.effect(
    "a sign-in with a passkey is recorded as an action of its own",
    () =>
      Effect.gen(function* () {
        const log = yield* OperatorLog;

        yield* log.signIn(
          operator.email,
          Effect.succeed(200),
          () => Option.some(operator.userId),
          "passkey",
        );
        const [row] = yield* everything;

        expect(row).toMatchObject({
          action: passkeySignIn,
          operatorUserId: operator.userId,
          operatorEmail: operator.email,
          outcome: "succeeded",
        });
      }).pipe(Effect.provide(operatorLogLayer())),
  );

  it.effect("pages newest first, and says where the next page starts", () =>
    Effect.gen(function* () {
      const log = yield* OperatorLog;
      for (let n = 0; n < 5; n++) {
        yield* TestClock.adjust("1 second");
        yield* log.record(
          { operator, action: suspend, target: { kind: "n", id: String(n) } },
          Effect.void,
        );
      }

      const first = yield* log.list({ limit: 2 });
      const second = yield* log.list({
        limit: 2,
        before: first.next ?? undefined,
      });
      const last = yield* log.list({
        limit: 2,
        before: second.next ?? undefined,
      });

      expect(first.items.map((row) => row.target?.id)).toEqual(["4", "3"]);
      expect(second.items.map((row) => row.target?.id)).toEqual(["2", "1"]);
      expect(last.items.map((row) => row.target?.id)).toEqual(["0"]);
      expect(last.next).toBeNull();
    }).pipe(Effect.provide(operatorLogLayer())),
  );

  describe("narrowed", () => {
    const founder = new Operator({
      userId: UserId.make("user_founder"),
      email: "Founder@Example.test",
    });
    const resume = ActionName.make("environment.resume");
    const disable = ActionName.make("person.disable");
    const other = { kind: "environment", id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TD" };
    const person = { kind: "user", id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC" };

    /**
     * Nine actions, a second apart, oldest first: each a mix of who, what,
     * how it ended and to what.
     */
    const history = Effect.gen(function* () {
      const log = yield* OperatorLog;
      const rows: ReadonlyArray<
        readonly [Operator, ActionName, typeof target, boolean]
      > = [
        [operator, suspend, target, true],
        [founder, resume, target, true],
        [operator, suspend, other, false],
        [founder, disable, person, true],
        [operator, resume, target, false],
        [operator, suspend, target, true],
        [founder, suspend, other, true],
        [operator, resume, target, true],
        [founder, suspend, target, true],
      ];
      for (const [who, action, on, succeeds] of rows) {
        yield* TestClock.adjust("1 second");
        yield* log
          .record(
            { operator: who, action, target: on },
            succeeds ? Effect.void : Effect.fail(new Refused()),
          )
          .pipe(Effect.ignore);
      }
    });

    /** Every page of a narrowed log, two at a time, as `[who, action]`. */
    const allPages = (
      filter: Omit<
        Parameters<OperatorLog["Service"]["list"]>[0],
        "limit" | "before"
      >,
    ) =>
      Effect.gen(function* () {
        const log = yield* OperatorLog;
        const pages: Array<ReadonlyArray<string>> = [];
        let before: Parameters<OperatorLog["Service"]["list"]>[0]["before"];
        do {
          const page = yield* log.list({ ...filter, limit: 2, before });
          pages.push(
            page.items.map(
              (row) =>
                `${row.operatorEmail} ${row.action} ${row.target?.id.slice(-1)} ${row.outcome}`,
            ),
          );
          before = page.next ?? undefined;
        } while (before !== undefined);
        return pages;
      });

    it.effect(
      "to one target: its history, newest first, a page at a time",
      () =>
        Effect.gen(function* () {
          yield* history;

          expect(
            yield* allPages({ target: { kind: "environment", id: target.id } }),
          ).toEqual([
            [
              "Founder@Example.test environment.suspend C succeeded",
              "operator@example.test environment.resume C succeeded",
            ],
            [
              "operator@example.test environment.suspend C succeeded",
              "operator@example.test environment.resume C failed",
            ],
            [
              "Founder@Example.test environment.resume C succeeded",
              "operator@example.test environment.suspend C succeeded",
            ],
          ]);
          // The same identifier of another kind is another thing.
          expect(
            yield* allPages({ target: { kind: "user", id: target.id } }),
          ).toEqual([["Founder@Example.test person.disable C succeeded"]]);
        }).pipe(Effect.provide(operatorLogLayer())),
    );

    it.effect("to one operator, by address, without regard to case", () =>
      Effect.gen(function* () {
        yield* history;

        const pages = yield* allPages({ operator: " founder@EXAMPLE.test " });

        expect(pages.flat()).toEqual([
          "Founder@Example.test environment.suspend C succeeded",
          "Founder@Example.test environment.suspend D succeeded",
          "Founder@Example.test person.disable C succeeded",
          "Founder@Example.test environment.resume C succeeded",
        ]);
        expect(pages.map((page) => page.length)).toEqual([2, 2]);
      }).pipe(Effect.provide(operatorLogLayer())),
    );

    it.effect("to one action, one outcome, or all of them together", () =>
      Effect.gen(function* () {
        yield* history;

        const suspends = (yield* allPages({ action: suspend })).flat();
        const failures = (yield* allPages({ outcome: "failed" })).flat();
        const together = (yield* allPages({
          operator: "operator@example.test",
          action: suspend,
          outcome: "succeeded",
          target: { kind: "environment", id: target.id },
        })).flat();

        expect(suspends).toHaveLength(5);
        expect(failures).toEqual([
          "operator@example.test environment.resume C failed",
          "operator@example.test environment.suspend D failed",
        ]);
        expect(together).toEqual([
          "operator@example.test environment.suspend C succeeded",
          "operator@example.test environment.suspend C succeeded",
        ]);
      }).pipe(Effect.provide(operatorLogLayer())),
    );
  });
});

describe("The operator log's listener", () => {
  /**
   * The log, with a listener that keeps what it is told. `order` says
   * when the log's end was written and when the listener was told.
   */
  const listened = (
    options: {
      readonly repository?: Parameters<typeof operatorLogLayer>[0];
      readonly listener?: (ended: EndedAction) => Effect.Effect<void>;
    } = {},
  ) => {
    const told: Array<EndedAction> = [];
    const order: Array<string> = [];
    const repository = options.repository ?? ((real) => real);
    const layer = operatorLogLayer((real) => {
      const wrapped = repository(real);
      return {
        ...wrapped,
        end: (input) =>
          wrapped
            .end(input)
            .pipe(Effect.tap(() => Effect.sync(() => order.push("ended")))),
      };
    }).pipe(
      Layer.provide(
        Layer.succeed(OperatorLogListener, {
          ended: (ended) =>
            Effect.suspend(() => {
              told.push(ended);
              order.push("told");
              return options.listener?.(ended) ?? Effect.void;
            }),
        }),
      ),
    );
    return { told, order, layer };
  };

  it.effect(
    "is told an action once its end is written, with its outcome, target and reason",
    () => {
      const { told, order, layer } = listened();
      return Effect.gen(function* () {
        const log = yield* OperatorLog;
        yield* TestClock.setTime(start);

        yield* log.record(
          { operator, action: suspend, target, reason: "abuse report 12" },
          TestClock.adjust("2 seconds"),
        );
        const [row] = yield* everything;

        expect(order).toEqual(["ended", "told"]);
        const [ended] = told;
        expect(ended?.recorded).toBe(true);
        expect(ended?.action).toMatchObject({
          id: row?.id,
          operatorUserId: operator.userId,
          operatorEmail: operator.email,
          action: "environment.suspend",
          target,
          reason: "abuse report 12",
          outcome: "succeeded",
        });
        expect(
          ended?.action.endedAt && DateTime.toEpochMillis(ended.action.endedAt),
        ).toBe(start + 2000);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("is told a failure as failed, and the action still fails", () => {
    const { told, layer } = listened();
    return Effect.gen(function* () {
      const log = yield* OperatorLog;

      const error = yield* log
        .record({ operator, action: suspend }, Effect.fail(new Refused()))
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(Refused);
      expect(told.map((ended) => ended.action.outcome)).toEqual(["failed"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("is told an action whose end could not be written, as such", () => {
    const { told, layer } = listened({
      repository: (real) => ({
        ...real,
        end: () =>
          Effect.fail(
            new PersistenceError({
              operation: "OperatorLogRepository.end",
              cause: "the database is unavailable",
            }),
          ),
      }),
    });
    return Effect.gen(function* () {
      const log = yield* OperatorLog;

      const result = yield* log.record(
        { operator, action: suspend },
        Effect.succeed("done"),
      );
      const [row] = yield* everything;

      expect(result).toBe("done");
      expect(row?.outcome).toBe("started");
      expect(
        told.map((ended) => [ended.action.outcome, ended.recorded]),
      ).toEqual([["succeeded", false]]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("is not told an action that could not be recorded", () => {
    const { told, layer } = listened({
      repository: (real) => ({
        ...real,
        add: () =>
          Effect.fail(
            new PersistenceError({
              operation: "OperatorLogRepository.add",
              cause: "the database is unavailable",
            }),
          ),
      }),
    });
    return Effect.gen(function* () {
      const log = yield* OperatorLog;

      yield* log
        .record({ operator, action: suspend }, Effect.void)
        .pipe(Effect.flip);

      expect(told).toEqual([]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("changes nothing of the action's result when it breaks", () => {
    const { told, layer } = listened({
      listener: () => Effect.die("the queue binding broke"),
    });
    return Effect.gen(function* () {
      const log = yield* OperatorLog;

      const result = yield* log.record(
        { operator, action: suspend },
        Effect.succeed("done"),
      );
      const error = yield* log
        .record({ operator, action: suspend }, Effect.fail(new Refused()))
        .pipe(Effect.flip);
      const rows = yield* everything;

      expect(result).toBe("done");
      expect(error).toBeInstanceOf(Refused);
      expect(rows.map((row) => row.outcome)).toEqual(["failed", "succeeded"]);
      expect(told).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "is told a sign-in with the account it signed in to, or none when it was refused",
    () => {
      const { told, layer } = listened();
      return Effect.gen(function* () {
        const log = yield* OperatorLog;

        yield* log.signIn(operator.email, Effect.succeed(401), () =>
          Option.none(),
        );
        yield* log.signIn(operator.email, Effect.succeed(200), () =>
          Option.some(operator.userId),
        );

        expect(
          told.map((ended) => ({
            action: ended.action.action,
            email: ended.action.operatorEmail,
            account: ended.action.operatorUserId,
            outcome: ended.action.outcome,
          })),
        ).toEqual([
          {
            action: signIn,
            email: operator.email,
            account: null,
            outcome: "failed",
          },
          {
            action: signIn,
            email: operator.email,
            account: operator.userId,
            outcome: "succeeded",
          },
        ]);
      }).pipe(Effect.provide(layer));
    },
  );
});
