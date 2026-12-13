/**
 * A connection as the API reads it: names and a URL taken, and each thing
 * refused with what is wrong, in the words a person reads in the 400.
 */
import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import {
  ConnectPayload,
  ConnectTarget,
  read,
  readTarget,
} from "../src/Connections.ts";

/** What was read, as plain values. */
const taken = (result: ReturnType<typeof read>): unknown => ({
  ...Result.getOrThrow(result),
});

const refusal = (result: ReturnType<typeof read>) =>
  Result.isFailure(result) ? result.failure : undefined;

describe("Connections.read", () => {
  test("rejects a client that silently dropped the verification choice before it can change routing", () => {
    const target = {
      source: "orders",
      destination: "app",
      url: "https://app.example.com",
    };
    expect(Schema.is(ConnectPayload)(target)).toBe(false);
    expect(refusal(read(target))).toMatchObject({
      _tag: "InvalidConnection",
      message: expect.stringContaining("Get started"),
    });
    expect(Schema.is(ConnectPayload)({ target })).toBe(false);
    const request = { target, verify: "stripe" };
    expect(Schema.is(ConnectPayload)(request)).toBe(true);
    // An API that only understands the old flat target cannot accept it.
    expect(Schema.is(ConnectTarget)(request)).toBe(false);
    expect(taken(read({ target, verify: "none" }))).toEqual(target);
  });
  test("takes a source, a destination, its URL and who sends to it", () => {
    expect(
      taken(
        readTarget({
          source: "hello",
          destination: "app",
          url: "https://app.example.com/webhooks",
        }),
      ),
    ).toEqual({
      source: "hello",
      destination: "app",
      url: "https://app.example.com/webhooks",
    });
    expect(
      taken(
        readTarget({
          source: "hello",
          destination: "laptop",
          url: "http://localhost:3000/hooks",
          via: "listen",
        }),
      ),
    ).toMatchObject({ via: "listen" });
    expect(taken(readTarget({ source: "hello", destination: "app" }))).toEqual({
      source: "hello",
      destination: "app",
    });
  });

  test("refuses a name that is not one, naming the field and the rule", () => {
    expect(
      refusal(readTarget({ source: "Hello World", destination: "app" })),
    ).toMatchObject({
      _tag: "InvalidConnection",
      field: "source",
      message:
        '"Hello World" is not a source name. Use lower-case letters, digits, - or _, starting with a letter or digit, at most 63 characters.',
    });
    expect(
      refusal(readTarget({ source: "hello", destination: "-app" })),
    ).toMatchObject({ _tag: "InvalidConnection", field: "destination" });
  });

  test("refuses a URL that is not an http or https one, as a destination's url", () => {
    for (const url of ["app.example.com", "ftp://app.example.com/in", ""]) {
      expect(
        refusal(readTarget({ source: "hello", destination: "app", url })),
      ).toMatchObject({
        _tag: "InvalidDestination",
        destination: "app",
        field: "url",
        message:
          "Not an http or https URL. Give the whole address, such as https://example.com/webhooks.",
      });
    }
  });

  test("takes a signing preset to enforce, by its name", () => {
    expect(
      taken(
        read({
          target: {
            source: "orders",
            destination: "app",
            url: "https://app.example.com/webhooks",
          },
          verify: "shopify",
        }),
      ),
    ).toEqual({
      source: "orders",
      destination: "app",
      url: "https://app.example.com/webhooks",
      verify: "shopify",
    });
  });

  test("refuses a preset no one has, or a form other than a bare name, saying which there are", () => {
    for (const verify of ["strip", "", "Stripe", '{"as":"stripe"}']) {
      expect(
        refusal(
          read({ target: { source: "orders", destination: "app" }, verify }),
        ),
      ).toMatchObject({
        _tag: "InvalidVerify",
        source: "orders",
        message: `${JSON.stringify(verify)} is not a signing preset. Use one of stripe, github, shopify, standard-webhooks, svix, gitlab, polar.`,
      });
    }
  });

  test("where a connection goes is read without any verify sent along", () => {
    const payload = {
      source: "sales",
      destination: "app",
      verify: "stripe",
    };
    expect(taken(readTarget(payload))).toEqual({
      source: "sales",
      destination: "app",
    });
  });
});
