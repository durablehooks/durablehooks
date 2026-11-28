import { describe, expect, test } from "bun:test";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import { Listening, Presence } from "@durablehooks/api/Presence";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import {
  Anyone,
  KeyHolder,
  type Principal,
  SignedInUser,
} from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime } from "effect";
import * as ListenerFormat from "../src/ListenerFormat.ts";

const listener = ListenerId.make("lsn_01M8F0TE5CYABT9AWXMDS4RYV2");
const connectedAt = DateTime.makeUnsafe("2026-11-28T12:00:00Z");
const heardAt = DateTime.makeUnsafe("2026-11-28T12:05:00Z");

const listening = (principal: Principal, online: boolean) =>
  new Presence({
    listening: new Listening({
      listener,
      machine: "Mara's MacBook",
      principal,
      connectedAt,
      heardAt,
      online,
    }),
  });

describe("ListenerFormat.presence", () => {
  test("nobody listening says how to start", () => {
    expect(ListenerFormat.presence(new Presence({ listening: null }))).toBe(
      "Nobody is listening to this environment. Start `dh listen` to receive its deliveries here.",
    );
  });

  test("a machine online, and who it listens as", () => {
    expect(
      ListenerFormat.presence(
        listening(new SignedInUser({ userId: UserId.make("user_1") }), true),
      ).split("\n"),
    ).toEqual([
      "Mara's MacBook is listening, online.",
      "",
      `  listener   ${listener}`,
      "  as         user user_1",
      "  connected  2026-11-28T12:00:00.000Z",
      "  heard      2026-11-28T12:05:00.000Z",
    ]);
  });

  test("a machine not heard from lately says since when", () => {
    const [first] = ListenerFormat.presence(
      listening(new Anyone({}), false),
    ).split("\n");
    expect(first).toBe(
      "Mara's MacBook is listening, but has not been heard from since 2026-11-28T12:05:00.000Z.",
    );
  });

  test("as anyone, or as an API key", () => {
    expect(ListenerFormat.presence(listening(new Anyone({}), true))).toContain(
      "  as         anyone (sign-in is off)",
    );
    const keyId = ApiKeyId.make("key_01M8F0TE5CYABT9AWXMDS4RYV2");
    expect(
      ListenerFormat.presence(
        listening(
          new KeyHolder({
            keyId,
            environmentId: EnvironmentId.make("env_01M8F0TE5CYABT9AWXMDS4RYV2"),
          }),
          true,
        ),
      ),
    ).toContain(`  as         API key ${keyId}`);
  });
});
