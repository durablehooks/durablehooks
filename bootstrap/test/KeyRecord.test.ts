/**
 * The offline copy's parsing: a kept key's record, written with Alchemy's
 * own state encoding and printed as `alchemy state read` prints it, gives
 * the key; a record that holds no kept key, or a key that is not one, or
 * no record at all, gives a reason that quotes nothing of what it read.
 */
import { describe, expect, test } from "bun:test";
import { encodeState } from "alchemy/State";
import { Redacted, Result } from "effect";
import { keyFromRecord } from "../src/KeyRecord.ts";

const key = "3c".repeat(32);

/** A record as the state store keeps a created kept key. */
const record = (attr: unknown) =>
  encodeState({
    status: "created",
    fqn: "SecretsKeyValue1",
    logicalId: "SecretsKeyValue1",
    instanceId: "0123456789abcdef0123456789abcdef",
    resourceType: "Durablehooks.KeptKey",
    props: { restore: undefined },
    attr,
    bindings: [],
    providerVersion: 0,
    downstream: [],
  });

/** As the command prints one record. */
const printed = (value: unknown) => JSON.stringify(value, null, 2);

describe("keyFromRecord", () => {
  test("takes the key out of a kept key's record", () => {
    const text = printed(record({ key: Redacted.make(key) }));
    expect(text).toContain('"__redacted__"');
    expect(keyFromRecord(text)).toEqual(Result.succeed(key));
    // Whatever the command printed around it is passed over.
    expect(keyFromRecord(`Reading state...\n${text}\n`)).toEqual(
      Result.succeed(key),
    );
    expect(
      keyFromRecord(printed(record({ key: Redacted.make(key.toUpperCase()) }))),
    ).toEqual(Result.succeed(key));
  });

  test("gives a reason, quoting nothing it read, when there is no key", () => {
    for (const text of [
      "",
      "not found",
      printed(record({ text: Redacted.make(key) })),
      printed(record({ key })),
      printed(record({ key: Redacted.make(key.slice(4)) })),
      printed(record({ key: Redacted.make("zz".repeat(32)) })),
    ]) {
      const parsed = keyFromRecord(text);
      expect([text, Result.isFailure(parsed)]).toEqual([text, true]);
      if (Result.isFailure(parsed)) {
        expect(parsed.failure).not.toContain(key.slice(4, 20));
      }
    }
  });
});
