import { describe, expect, test } from "bun:test";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { ListenerId } from "@durablehooks/api/ListenerId";
import * as Relay from "@durablehooks/api/Relay";
import { KeyHolder } from "@durablehooks/tenancy/domain/Principal";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Option, Schema } from "effect";
import * as RelayListener from "../src/RelayListener.ts";

const deliveryId = DeliveryId.make("dlv_01M8F0TE5CYABT9AWXMDS4RYV2");

const down: ReadonlyArray<Relay.Down> = [
  new Relay.Welcome({ heartbeatSeconds: 30, reconnectWithinSeconds: 3600 }),
  new Relay.Waiting({}),
  new Relay.Job({
    job: new DispatchJob({
      deliveryId,
      requestId: RequestId.make("req_01M8F0TE5CYABT9AWXMDS4RYV2"),
      url: "http://localhost:3000/hooks",
      timeoutSeconds: 10,
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array([0, 255, 1]),
    }),
  }),
  new Relay.Nothing({}),
  new Relay.Settled({ deliveryId, status: "delivered" }),
  new Relay.Forgotten({ deliveryId }),
  new Relay.Superseded({ machine: "Mara's MacBook" }),
];

const up: ReadonlyArray<Relay.Up> = [
  new Relay.Take({}),
  new Relay.Outcome({
    deliveryId,
    durationMillis: 12,
    outcome: new Responded({
      status: 200,
      contentType: "text/plain",
      bodyExcerpt: new Uint8Array([111, 107]),
    }),
  }),
];

describe("Relay frames", () => {
  for (const frame of down) {
    test(`${frame._tag} goes down as text and comes back the same`, () => {
      const text = Schema.encodeSync(Relay.DownFrame)(frame);
      expect(typeof text).toBe("string");
      expect(Schema.decodeUnknownSync(Relay.DownFrame)(text)).toEqual(frame);
    });
  }
  for (const frame of up) {
    test(`${frame._tag} goes up as text and comes back the same`, () => {
      const text = Schema.encodeSync(Relay.UpFrame)(frame);
      expect(Schema.decodeUnknownSync(Relay.UpFrame)(text)).toEqual(frame);
    });
  }

  test("an outcome that took less than no time, from a wall clock that stepped back, reads as taking none", () => {
    const text = JSON.stringify({
      _tag: "Outcome",
      deliveryId,
      durationMillis: -40,
      outcome: { _tag: "Unreachable", reason: "connection refused" },
    });
    const frame = Schema.decodeUnknownSync(Relay.UpFrame)(text);

    expect(frame).toMatchObject({ _tag: "Outcome", durationMillis: 0 });
  });

  test("the heartbeat is not a frame", () => {
    expect(
      Option.isNone(Schema.decodeUnknownOption(Relay.DownFrame)(Relay.pong)),
    ).toBe(true);
    expect(
      Option.isNone(Schema.decodeUnknownOption(Relay.UpFrame)(Relay.ping)),
    ).toBe(true);
  });

  test("the principal header and the attachment round-trip", () => {
    const principal = new KeyHolder({
      keyId: ApiKeyId.make("key_01M8F0TE5CYABT9AWXMDS4RYV2"),
      environmentId: EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2"),
    });
    const header = Schema.encodeSync(Relay.PrincipalHeader)(principal);
    expect(Schema.decodeUnknownSync(Relay.PrincipalHeader)(header)).toEqual(
      principal,
    );

    const attachment = {
      listener: ListenerId.make("lsn_01M8F0TE5CYABT9AWXMDS4RYV2"),
      machine: "desk",
      principal,
      connectedAt: DateTime.makeUnsafe("2026-11-28T12:00:00Z"),
    };
    const stored = Schema.encodeSync(RelayListener.ListenerAttachmentWire)(
      attachment,
    );
    // Plain data, which the runtime can keep across eviction.
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
    expect(
      Schema.decodeUnknownSync(RelayListener.ListenerAttachmentWire)(stored),
    ).toEqual(attachment);
  });

  test("a machine name is 1 to 64 characters", () => {
    const valid = Schema.is(Relay.MachineName);
    expect(valid("")).toBe(false);
    expect(valid("a".repeat(64))).toBe(true);
    expect(valid("a".repeat(65))).toBe(false);
  });

  test("the Connect query takes protocol 1 only", () => {
    const connect = Schema.decodeUnknownOption(Relay.Connect);
    const query = {
      listener: "lsn_01M8F0TE5CYABT9AWXMDS4RYV2",
      machine: "desk",
    };
    expect(Option.isSome(connect({ ...query, protocol: "1" }))).toBe(true);
    expect(Option.isSome(connect({ ...query, protocol: "2" }))).toBe(false);
    expect(
      Option.isSome(connect({ ...query, protocol: "1", listener: "lsn_x" })),
    ).toBe(false);
  });
});
