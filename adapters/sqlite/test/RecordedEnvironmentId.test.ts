/**
 * Which environment a database belongs to, read from its requests: none
 * before the first is stored, its identifier after.
 */
import { describe, expect } from "bun:test";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { it } from "@durablehooks/testing/it";
import { Effect, Option } from "effect";
import * as RecordedEnvironmentId from "../src/RecordedEnvironmentId.ts";
import { environmentId, receiveInput, TestLayer } from "./support.ts";

describe("RecordedEnvironmentId", () => {
  it.effect("is none in an environment that has stored nothing", () =>
    Effect.gen(function* () {
      expect(yield* RecordedEnvironmentId.read).toEqual(Option.none());
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("is the environment its requests were stored for", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      yield* requests.receive(receiveInput());

      expect(yield* RecordedEnvironmentId.read).toEqual(
        Option.some(environmentId),
      );
    }).pipe(Effect.provide(TestLayer)),
  );
});
