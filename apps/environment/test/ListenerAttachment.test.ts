/**
 * What crosses from the API Worker to the object (the principal header)
 * and what a socket keeps across eviction (its attachment): both must come
 * back as they went.
 */
import { describe, expect, test } from "bun:test";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { KeyHolder } from "@durablehooks/tenancy/domain/Principal";
import * as Relay from "@durablehooks/api/Relay";
import { DateTime, Schema } from "effect";
import { ListenerAttachmentWire } from "../src/ListenerAttachment.ts";
import { principalHeader, PrincipalHeader } from "../src/PrincipalHeader.ts";

const principal = new KeyHolder({
  keyId: ApiKeyId.make("key_01M8F0TE5CYABT9AWXMDS4RYV2"),
  environmentId: EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2"),
});

describe("PrincipalHeader", () => {
  test("is text, and reads back as the principal", () => {
    const header = Schema.encodeSync(PrincipalHeader)(principal);
    expect(typeof header).toBe("string");
    expect(Schema.decodeUnknownSync(PrincipalHeader)(header)).toEqual(
      principal,
    );
  });

  // The client package still names it, for the integration tests, until
  // they import it from here: the two must not drift apart meanwhile.
  test("is the name the client package still gives it", () => {
    expect(principalHeader).toBe(Relay.principalHeader);
  });
});

describe("ListenerAttachment", () => {
  test("is plain data, and reads back as it was", () => {
    const attachment = {
      listener: ListenerId.make("lsn_01M8F0TE5CYABT9AWXMDS4RYV2"),
      machine: "desk",
      principal,
      connectedAt: DateTime.makeUnsafe("2026-11-28T12:00:00Z"),
    };
    const stored = Schema.encodeSync(ListenerAttachmentWire)(attachment);
    // Plain data, which the runtime can keep across eviction.
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
    expect(Schema.decodeUnknownSync(ListenerAttachmentWire)(stored)).toEqual(
      attachment,
    );
  });
});
