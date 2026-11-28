/** Who is an operator, and the names the operator log accepts. */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Option, Schema } from "effect";
import { Operators, parseAddresses } from "../src/application/Operators.ts";
import { Operator } from "../src/domain/Operator.ts";
import { ActionName, Target } from "../src/domain/OperatorAction.ts";
import { UserId } from "../src/domain/UserId.ts";

describe("Operators", () => {
  it.effect("reads a list as the sign-up allowlist is read", () =>
    Effect.sync(() => {
      expect([
        ...parseAddresses(" Operator@Example.test,second@example.test ,, "),
      ]).toEqual(["operator@example.test", "second@example.test"]);
    }),
  );

  it.effect("compares addresses without regard to case or space", () =>
    Effect.sync(() => {
      const operators = Operators.fromList("operator@example.test");

      expect(operators.isOperator("operator@example.test")).toBe(true);
      expect(operators.isOperator(" OPERATOR@example.test ")).toBe(true);
      expect(operators.isOperator("tenant@example.test")).toBe(false);
      expect(operators.isOperator("operator@example.test.evil")).toBe(false);
    }),
  );

  it.effect("with no list, nobody is an operator", () =>
    Effect.sync(() => {
      for (const list of ["", " ", ",,"]) {
        const operators = Operators.fromList(list);
        expect(operators.isOperator("")).toBe(false);
        expect(operators.isOperator("operator@example.test")).toBe(false);
      }
    }),
  );

  it.effect("recognises a person as the operator they are, or not", () =>
    Effect.sync(() => {
      const operators = Operators.fromList("operator@example.test");
      const userId = UserId.make("user_1");

      expect(
        operators.recognise({ userId, email: "Operator@Example.test" }),
      ).toEqual(
        Option.some(new Operator({ userId, email: "Operator@Example.test" })),
      );
      expect(
        operators.recognise({ userId, email: "tenant@example.test" }),
      ).toEqual(Option.none());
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
