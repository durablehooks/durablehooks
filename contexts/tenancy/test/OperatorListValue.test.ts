/**
 * The operators' list as it is set: read as the Workers read it, and
 * refused when it would let nobody in, or name someone who is no address.
 */
import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import { parseAddresses } from "../src/application/Operators.ts";
import { OperatorListValue } from "../src/domain/OperatorListValue.ts";

const decode = Schema.decodeUnknownResult(OperatorListValue);
const encode = Schema.encodeSync(OperatorListValue);

/** Why a list is refused, as the bootstrap says it. */
const refusal = (text: string) => {
  const result = decode(text);
  return Result.isFailure(result) ? result.failure.message : undefined;
};

describe("The operators' list, as it is set", () => {
  test("is read as the Workers read it, each address once", () => {
    const addresses = Result.getOrThrow(
      decode(
        " Operator@Example.test, second@example.test ,operator@example.test,",
      ),
    );

    expect(addresses).toEqual(["operator@example.test", "second@example.test"]);
    expect(encode(addresses)).toBe("operator@example.test,second@example.test");
  });

  test("is written so the Workers read back exactly what was set", () => {
    const addresses = Result.getOrThrow(
      decode("B@example.test, a@example.test"),
    );

    expect([...parseAddresses(encode(addresses))]).toEqual([...addresses]);
  });

  test("must name somebody", () => {
    for (const text of ["", " ", ",,", " , "]) {
      expect(refusal(text)).toBe("Expected at least one address");
    }
  });

  test("must hold only addresses", () => {
    for (const text of [
      "operator@example.test, nobody",
      "operator@example.test; second@example.test",
      "two words@example.test",
      `${"a".repeat(130)}@example.test`,
    ]) {
      expect(refusal(text)).toContain("Expected");
      expect(refusal(text)).not.toBe("Expected at least one address");
    }
  });
});
