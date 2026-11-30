/** Who is an operator, and the names the operator log accepts. */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Effect, Layer, Option, Ref, Schema } from "effect";
import { OperatorList } from "../src/application/OperatorList.ts";
import { Operators, parseAddresses } from "../src/application/Operators.ts";
import { Operator } from "../src/domain/Operator.ts";
import { ActionName, Target } from "../src/domain/OperatorAction.ts";
import { UserId } from "../src/domain/UserId.ts";

/** The operators a list makes. */
const operatorsWith = (list: Layer.Layer<OperatorList>) =>
  Effect.gen(function* () {
    return yield* Operators;
  }).pipe(Effect.provide(Operators.layer.pipe(Layer.provide(list))));

const operatorsOf = (text: string) => operatorsWith(OperatorList.fixed(text));

describe("Operators", () => {
  it.effect("reads a list as the sign-up allowlist is read", () =>
    Effect.sync(() => {
      expect([
        ...parseAddresses(" Operator@Example.test,second@example.test ,, "),
      ]).toEqual(["operator@example.test", "second@example.test"]);
    }),
  );

  it.effect("compares addresses without regard to case or space", () =>
    Effect.gen(function* () {
      const operators = yield* operatorsOf("operator@example.test");

      expect(yield* operators.isOperator("operator@example.test")).toBe(true);
      expect(yield* operators.isOperator(" OPERATOR@example.test ")).toBe(true);
      expect(yield* operators.isOperator("tenant@example.test")).toBe(false);
      expect(yield* operators.isOperator("operator@example.test.evil")).toBe(
        false,
      );
    }),
  );

  it.effect("with no list, nobody is an operator", () =>
    Effect.gen(function* () {
      for (const list of ["", " ", ",,"]) {
        const operators = yield* operatorsOf(list);
        expect(yield* operators.isOperator("")).toBe(false);
        expect(yield* operators.isOperator("operator@example.test")).toBe(
          false,
        );
      }
    }),
  );

  it.effect("recognises a person as the operator they are, or not", () =>
    Effect.gen(function* () {
      const operators = yield* operatorsOf("operator@example.test");
      const userId = UserId.make("user_1");

      expect(
        yield* operators.recognise({ userId, email: "Operator@Example.test" }),
      ).toEqual(
        Option.some(new Operator({ userId, email: "Operator@Example.test" })),
      );
      expect(
        yield* operators.recognise({ userId, email: "tenant@example.test" }),
      ).toEqual(Option.none());
    }),
  );

  it.effect("asks the list every time, so a change is seen at once", () =>
    Effect.gen(function* () {
      const list = yield* Ref.make("operator@example.test");
      const operators = yield* operatorsWith(
        Layer.succeed(OperatorList, OperatorList.of({ read: Ref.get(list) })),
      );

      const before = yield* operators.isOperator("operator@example.test");
      yield* Ref.set(list, "someone-else@example.test");
      const after = yield* operators.isOperator("operator@example.test");

      expect([before, after]).toEqual([true, false]);
    }),
  );

  it.effect("a list that cannot be read lets nobody in", () =>
    Effect.gen(function* () {
      const unreadable = new PersistenceError({
        operation: "OperatorList.read",
        cause: new Error("the secret could not be read"),
      });
      const operators = yield* operatorsWith(
        Layer.succeed(
          OperatorList,
          OperatorList.of({ read: Effect.fail(unreadable) }),
        ),
      );
      const userId = UserId.make("user_1");

      expect(
        yield* operators.isOperator("operator@example.test").pipe(Effect.flip),
      ).toBe(unreadable);
      expect(
        yield* operators
          .recognise({ userId, email: "operator@example.test" })
          .pipe(Effect.flip),
      ).toBe(unreadable);
    }),
  );
});

describe("OperatorAction", () => {
  const decodeName = Schema.decodeUnknownOption(ActionName);
  const decodeTarget = Schema.decodeUnknownOption(Target);

  it.effect("an action is a name from the code, not free text", () =>
    Effect.sync(() => {
      for (const name of ["operator.sign-in", "environment.suspend", "a"]) {
        expect(Option.isSome(decodeName(name))).toBe(true);
      }
      for (const name of ["", "Sign in", "a..b", ".a", "a.", "x".repeat(65)]) {
        expect(Option.isNone(decodeName(name))).toBe(true);
      }
    }),
  );

  it.effect("a target is a kind and an identifier", () =>
    Effect.sync(() => {
      expect(
        Option.isSome(decodeTarget({ kind: "environment", id: "env_1" })),
      ).toBe(true);
      expect(Option.isNone(decodeTarget({ kind: "environment", id: "" }))).toBe(
        true,
      );
      expect(Option.isNone(decodeTarget({ kind: "A Thing", id: "x" }))).toBe(
        true,
      );
    }),
  );
});
