/**
 * The dashboard's pure helpers: reading a form and an identifier, why an
 * attempt failed, finding an environment's place, and how an API error is
 * told to a person.
 */
import { describe, expect, test } from "bun:test";
import {
  Attempt,
  Responded,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveryNotFound } from "@durablehooks/delivery/application/DeliveryNotFound";
import { DateTime } from "effect";
import { why } from "../../src/app/domain/Attempts.ts";
import { field } from "../../src/app/domain/Form.ts";
import * as Identifier from "../../src/app/domain/Identifier.ts";
import { find } from "../../src/app/queries/ListPlaces.ts";
import * as Failure from "../../src/app/services/Failure.ts";
import {
  deliveryId,
  environment,
  environmentId,
  requestId,
  workspace,
} from "./fixtures.ts";

describe("Form", () => {
  test("a field is read by its name, and is empty when it is missing", () => {
    const entries = [
      ["name", "ci"],
      ["email", "mara@acme.test"],
    ] as const;
    expect(field(entries, "email")).toBe("mara@acme.test");
    expect(field(entries, "password")).toBe("");
  });
});

describe("Identifier", () => {
  test("takes a request's and a delivery's, as pasted", () => {
    expect(Identifier.read(` ${requestId(1)}\n`)).toBe(requestId(1));
    expect(Identifier.read(deliveryId(2))).toBe(deliveryId(2));
  });

  test("takes nothing else", () => {
    expect(Identifier.read("")).toBeUndefined();
    expect(Identifier.read("stripe")).toBeUndefined();
    expect(Identifier.read("req_")).toBeUndefined();
    expect(Identifier.read("key_01M8E3EC4TV8ZV9Y0EM9DK4201")).toBeUndefined();
  });

  test("names what it did not find", () => {
    expect(Identifier.missing(requestId(1))).toBe(
      "No request with that identifier in this environment.",
    );
    expect(Identifier.missing(deliveryId(1))).toBe(
      "No delivery with that identifier in this environment.",
    );
  });
});

describe("Attempts", () => {
  const attempt = (outcome: Attempt["outcome"]) =>
    new Attempt({
      id: AttemptId.make("att_01M8E3EC4TV8ZV9Y0EM9DK4210"),
      deliveryId: deliveryId(1),
      number: 1,
      url: "https://api.acme.test/webhooks/clerk",
      startedAt: DateTime.makeUnsafe("2026-11-27T08:55:09Z"),
      durationMillis: 184,
      outcome,
    });
  const responded = (status: number, body: string) =>
    attempt(
      new Responded({
        status,
        contentType: "text/plain",
        bodyExcerpt: new TextEncoder().encode(body),
      }),
    );

  test("a refusal is its reason and the first line it said", () => {
    expect(why(responded(500, "database is down\nat line 3"))).toBe(
      "Internal Server Error · database is down",
    );
    expect(why(responded(500, ""))).toBe("Internal Server Error");
  });

  test("a success says nothing", () => {
    expect(why(responded(204, "ignored"))).toBeNull();
  });

  test("no answer says why", () => {
    expect(
      why(attempt(new Unreachable({ reason: "Connection refused" }))),
    ).toBe("Connection refused");
    expect(why(attempt(new TimedOut({ afterMillis: 30_000 })))).toBe(
      "No answer after 30.0 s",
    );
  });
});

describe("ListPlaces.find", () => {
  const production = environment();
  const places = [
    { workspace: workspace("ws_0", "Empty"), environments: [] },
    { workspace: workspace(), environments: [production] },
  ];

  test("gives the environment with the place it is in", () => {
    const found = find(places, environmentId);
    expect(found?.environment).toBe(production);
    expect(found?.place.workspace.name).toBe("Acme");
  });

  test("gives nothing for an environment in none of them", () => {
    expect(find(places, "env_01JDK3V8Q2Z5X7W9B4N6M0R1TD")).toBeUndefined();
    expect(find([], environmentId)).toBeUndefined();
  });
});

describe("Failure.from", () => {
  test("names what kind of failure each error is", () => {
    const reason = (error: unknown) => Failure.from(error).reason;
    expect(reason({ _tag: "Unauthorized" })).toBe("signed-out");
    expect(reason({ _tag: "Forbidden" })).toBe("forbidden");
    expect(reason({ _tag: "RequestNotFound" })).toBe("not-found");
    expect(reason({ _tag: "ApiKeyNotFound" })).toBe("not-found");
    expect(reason(new DeliveryNotFound({ id: deliveryId(1) }))).toBe(
      "not-found",
    );
    expect(reason(new Error("socket hang up"))).toBe("unreachable");
  });

  test("keeps the API's words, and words anything else itself", () => {
    expect(
      Failure.from({ _tag: "Forbidden", message: "Not your workspace." })
        .message,
    ).toBe("Not your workspace.");
    expect(Failure.from({ _tag: "Forbidden", message: "" }).message).toBe(
      "You do not have access to this.",
    );
    // A dropped connection's own message means nothing to a person.
    expect(Failure.from(new Error("socket hang up")).message).toBe(
      "Durablehooks could not be reached. Try again.",
    );
  });
});
