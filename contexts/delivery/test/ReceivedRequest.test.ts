/**
 * A received request kept exactly as it arrived: its body byte for byte, its
 * size limit, and the summary a list shows of it.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Schema } from "effect";
import { RequestReceived } from "../src/domain/DeliveryEvent.ts";
import {
  maxBodyBytes,
  ReceivedRequest,
} from "../src/domain/ReceivedRequest.ts";
import { RequestId } from "../src/domain/RequestId.ts";

const request = (body: Uint8Array, headers: Record<string, string> = {}) =>
  new ReceivedRequest({
    id: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    receivedAt: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    headers,
    body,
  });

describe("ReceivedRequest", () => {
  test("its summary leaves the body out and keeps its size and type", () => {
    const summary = request(new TextEncoder().encode('{"ok":true}'), {
      "content-type": "application/json",
    }).summary;

    expect(summary.bodySize).toBe(11);
    expect(summary.contentType).toBe("application/json");
    expect("body" in summary).toBe(false);
  });

  test("a request without a content type has none in its summary", () => {
    expect(request(new Uint8Array()).summary.contentType).toBeNull();
  });

  test("cannot be built with a body over the limit", () => {
    expect(() => request(new Uint8Array(maxBodyBytes + 1))).toThrow();
    expect(() => request(new Uint8Array(maxBodyBytes))).not.toThrow();
  });

  test("its JSON form carries the body as base64 and decodes back to the same bytes", () => {
    const codec = Schema.toCodecJson(ReceivedRequest);
    const original = request(new Uint8Array([0, 255, 16, 128]));

    const json = Schema.encodeSync(codec)(original);
    const decoded = Schema.decodeUnknownSync(codec)(
      JSON.parse(JSON.stringify(json)),
    );

    expect(typeof (json as { body: unknown }).body).toBe("string");
    expect(decoded.body).toEqual(original.body);
    expect(DateTime.toEpochMillis(decoded.receivedAt)).toBe(
      DateTime.toEpochMillis(original.receivedAt),
    );
  });
});

describe("RequestReceived", () => {
  test("records what was received, without the body", () => {
    const event = RequestReceived.of(request(new Uint8Array(3)));

    expect(event._tag).toBe("RequestReceived");
    expect(event.requestId).toBe(
      RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    );
    expect(event.bodySize).toBe(3);
  });
});
