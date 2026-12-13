/** The anonymous address is write-only and accepts bounded UTF-8 payloads.
 * Do not retain cookies, query strings or provider credentials. */

import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  Address,
  sourceOf,
  maxBytes,
  type GuestRpc,
} from "@durablehooks/environment/GuestInbox";
import { Effect, Option, Schema, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

export const capture = Effect.fn("GuestCapture.capture")(function* <E, R>(
  address: string,
  lookup: (address: string) => GuestRpc,
  managed: (
    id: EnvironmentId,
    source: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const id = Schema.decodeUnknownOption(Address)(address);
  if (Option.isNone(id)) return HttpServerResponse.empty({ status: 404 });
  if (request.method !== "POST")
    return HttpServerResponse.empty({
      status: 405,
      headers: { allow: "POST" },
    });
  const inbox = lookup(id.value);
  const environmentId = yield* inbox.target();
  if (environmentId) return yield* managed(environmentId, sourceOf(id.value));
  if (Number(request.headers["content-length"]) > maxBytes)
    return HttpServerResponse.empty({ status: 413 });
  const bytes = new Uint8Array(maxBytes);
  let length = 0;
  yield* Stream.runForEachWhile(request.stream, (chunk) =>
    Effect.sync(() => {
      const offset = length;
      length += chunk.byteLength;
      if (length > maxBytes) return false;
      bytes.set(chunk, offset);
      return true;
    }),
  );
  if (length > maxBytes) return HttpServerResponse.empty({ status: 413 });
  const body = yield* Effect.try(() =>
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)),
  ).pipe(Effect.option);
  if (Option.isNone(body)) return HttpServerResponse.empty({ status: 415 });
  const status = yield* inbox.capture(
    (request.headers["content-type"] ?? "").slice(0, 128),
    body.value,
  );
  return HttpServerResponse.empty({
    status,
    headers: status === 503 ? { "retry-after": "1" } : {},
  });
});
