/**
 * How the allowed addresses are listed, and what an operator may type as
 * one.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Schema } from "effect";
import { EmailAddress, merge } from "../src/domain/AllowedAddress.ts";
import { Operator } from "../src/domain/Operator.ts";
import { UserId } from "../src/domain/UserId.ts";

const operator = new Operator({
  userId: UserId.make("user_operator"),
  email: "operator@example.test",
});
const added = (email: string, minute: number) => ({
  email,
  at: DateTime.makeUnsafe(Date.UTC(2026, 10, 28, 12, minute)),
  by: operator,
});

describe("Allowed addresses", () => {
  test("operators' additions come first, then the deployment's, once each", () => {
    const listed = merge(new Set(["zed@example.test", "both@example.test"]), [
      added("both@example.test", 2),
      added("new@example.test", 1),
    ]);

    expect(
      listed.map((entry) => [entry.email, entry.configured, entry.added?.by]),
    ).toEqual([
      ["both@example.test", true, operator],
      ["new@example.test", false, operator],
      ["zed@example.test", true, undefined],
    ]);
  });

  test("the deployment's alone are in alphabetical order", () => {
    expect(
      merge(new Set(["b@example.test", "a@example.test"]), []).map(
        (entry) => entry.email,
      ),
    ).toEqual(["a@example.test", "b@example.test"]);
  });

  test("an address is something, @, something, with no space", () => {
    const isAddress = Schema.is(EmailAddress);

    expect(isAddress("person@example.test")).toBe(true);
    expect(isAddress("person")).toBe(false);
    expect(isAddress("per son@example.test")).toBe(false);
    expect(isAddress("@example.test")).toBe(false);
    expect(isAddress(`${"a".repeat(120)}@example.test`)).toBe(false);
  });
});
