/** Who set a secret: a person, a key, or anyone with sign-in off. */
import { describe, expect, test } from "bun:test";
import { ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import {
  Anyone,
  KeyHolder,
  SignedInUser,
} from "@durablehooks/tenancy/domain/Principal";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { setBy } from "../src/SetBy.ts";

describe("setBy", () => {
  test("a person by their account, a program by its key", () => {
    expect(setBy(new Anyone({}))).toBe("anyone");
    expect(setBy(new SignedInUser({ userId: UserId.make("u_owner") }))).toBe(
      "u_owner",
    );
    expect(
      setBy(
        new KeyHolder({
          keyId: ApiKeyId.make("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
          environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        }),
      ),
    ).toBe("key_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
  });
});
