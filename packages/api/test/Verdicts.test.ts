/**
 * What the API adds to the two contexts it puts together: routing whose
 * sources' `verify` the registry checks, refusing one at its path in the
 * registry's words, and accepting a definition built as clients always
 * have; and a request's verdict with its check typed, from the JSON the
 * delivery context keeps, read as none from an older server.
 */
import { describe, expect, test } from "bun:test";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Check, failed } from "@durablehooks/signatures/domain/Check";
import { NoMatch } from "@durablehooks/signatures/domain/FailureReason";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { DateTime, Effect, Option, Schema } from "effect";
import {
  CheckedAppliedRouting,
  CheckedRoutingDefinition,
  refusedVerify,
} from "../src/SourcesVerify.ts";
import { detailOf, RequestDetail } from "../src/Verdicts.ts";

const decodeChecked = Schema.decodeUnknownSync(CheckedRoutingDefinition);

describe("CheckedRoutingDefinition", () => {
  test("accepts every form the registry does, and sources said nothing of", () => {
    const definition = decodeChecked({
      sources: {
        stripe: { verify: "stripe" },
        github: { verify: { as: "github", mode: "report" } },
        gitlab: { verify: { as: "token", header: "x-gitlab-token" } },
        quiet: {},
      },
      destinations: {},
      connections: [],
    });

    expect(definition).toBeInstanceOf(RoutingDefinition);
    expect(definition.sourceNames).toHaveLength(4);
  });

  test("refuses a verify the registry does not accept, at its source's path, in the registry's words", () => {
    expect(() =>
      decodeChecked({
        sources: { stripe: { verify: "strip" } },
        destinations: {},
        connections: [],
      }),
    ).toThrow('["sources"]["stripe"]["verify"]');
    expect(() =>
      decodeChecked({
        sources: { github: { verify: { as: "github", toleranceSeconds: 60 } } },
        destinations: {},
        connections: [],
      }),
    ).toThrow("github signs no timestamp");
  });

  test("takes a definition built as clients build one, and refuses one that says what no preset is", () => {
    const encode = Schema.encodeSync(CheckedRoutingDefinition);
    const built = Schema.decodeUnknownSync(RoutingDefinition)({
      destinations: { app: { url: "http://localhost:3000" } },
      connections: [{ source: "stripe", destination: "app" }],
    });
    const unknown = Schema.decodeUnknownSync(RoutingDefinition)({
      sources: { stripe: { verify: { as: "nobody" } } },
      destinations: {},
      connections: [],
    });

    expect(encode(built)).toEqual({
      destinations: { app: { url: "http://localhost:3000" } },
      connections: [{ source: "stripe", destination: "app" }],
    });
    expect(() => encode(unknown)).toThrow();
  });

  test("refusedVerify names the first source the registry refuses, and none when all read", () => {
    const routing = (sources: Record<string, unknown>) =>
      Schema.decodeUnknownSync(RoutingDefinition)({
        sources,
        destinations: {},
        connections: [],
      });

    expect(
      refusedVerify(routing({ stripe: { verify: "stripe" }, quiet: {} })),
    ).toEqual(Option.none());
    const refused = Option.getOrThrow(
      refusedVerify(
        routing({ stripe: { verify: "stripe" }, github: { verify: "gh" } }),
      ),
    );
    expect(refused).toMatchObject({ _tag: "InvalidVerify", source: "github" });
    expect(refused.message).toContain('"github"');
  });

  test("refusedVerify names a source that says what a source does not take, and a key inside verify no form takes", () => {
    const routing = (sources: Record<string, unknown>) =>
      Schema.decodeUnknownSync(RoutingDefinition)({
        sources,
        destinations: {},
        connections: [],
      });

    const misspelt = Option.getOrThrow(
      refusedVerify(routing({ stripe: { verfiy: "stripe" } })),
    );
    expect(misspelt).toMatchObject({
      _tag: "InvalidVerify",
      source: "stripe",
      message: '"verfiy" is not a key a source takes. It takes verify.',
    });
    const inside = Option.getOrThrow(
      refusedVerify(
        routing({ stripe: { verify: { as: "stripe", tolerancSeconds: 600 } } }),
      ),
    );
    expect(inside.source).toBe("stripe");
    expect(inside.message).toContain("tolerancSeconds");
  });

  test("routing in force is read as it was stored: a key inside verify it never refused still reads", () => {
    const applied = Schema.decodeUnknownSync(CheckedAppliedRouting)({
      version: 1,
      appliedAt: null,
      definition: {
        sources: { stripe: { verify: { as: "stripe", extra: true } } },
        destinations: {},
        connections: [],
      },
    });
    expect(applied.definition.sourceNames.map(String)).toEqual(["stripe"]);
  });

  test("checks the definition of routing in force at its own path", () => {
    expect(() =>
      Schema.decodeUnknownSync(CheckedAppliedRouting)({
        version: 1,
        appliedAt: null,
        definition: {
          sources: { stripe: { verify: "nope" } },
          destinations: {},
          connections: [],
        },
      }),
    ).toThrow('["definition"]["sources"]["stripe"]["verify"]');
    expect(
      Schema.decodeUnknownSync(CheckedAppliedRouting)(
        Schema.encodeSync(Schema.toCodecJson(AppliedRouting))(
          AppliedRouting.none,
        ),
      ),
    ).toBeInstanceOf(AppliedRouting);
  });
});

describe("RequestDetail", () => {
  const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
  const tried = [new KeyLabel({ lastFour: "1111", standing: "current" })];
  const check = failed([], new NoMatch({ compared: "signature", tried }));
  const request = (verification: Verification | null) =>
    new ReceivedRequest({
      id: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
      environmentId,
      receivedAt: DateTime.makeUnsafe("2026-11-30T12:00:00Z"),
      method: "POST",
      path: "/stripe",
      query: "",
      source: "stripe",
      headers: {},
      body: new Uint8Array(),
      verification,
    });

  test("types the check the delivery context keeps as JSON", () => {
    const kept = request(
      new Verification({
        status: "failed",
        mode: "enforce",
        reason: "NoMatch",
        scheme: "stripe",
        check: Schema.encodeSync(Schema.toCodecJson(Check))(check),
      }),
    );

    const detail = Effect.runSync(detailOf(kept));

    expect(detail).toBeInstanceOf(RequestDetail);
    expect(detail).toBeInstanceOf(ReceivedRequest);
    expect(detail.held).toBe(true);
    expect(detail.verification?.check).toBeInstanceOf(Check);
    expect(detail.verification?.check.verdict).toMatchObject({
      _tag: "Failed",
      reason: { _tag: "NoMatch", tried },
    });
  });

  test("a request with no verdict, and an older server's answer, read as none", () => {
    expect(Effect.runSync(detailOf(request(null))).verification).toBeNull();
    const {
      verification: _,
      test: __,
      ...older
    } = Schema.encodeSync(Schema.toCodecJson(ReceivedRequest))(
      request(null),
    ) as Record<string, unknown>;
    const read = Schema.decodeUnknownSync(Schema.toCodecJson(RequestDetail))(
      older,
    );
    expect(read.verification).toBeNull();
    expect(read.test).toBe(false);
  });
});
