/** Independent signatures pin the public debugger to the bytes a sender actually signed. */
import { expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import * as SigningSecret from "@durablehooks/signatures/domain/SigningSecret";
import { DateTime, Effect } from "effect";
import { formattedBody } from "../../src/site/FormattedBody.ts";
import { inspect, cryptoLayer } from "../../src/site/SignatureCheck.ts";

const body = new TextEncoder().encode('{"note":"café"}\r\n');
const secret = "whsec_example";
const digest = createHmac("sha256", secret)
  .update("1735689600.")
  .update(body)
  .digest("hex");
const header = "t=1735689600,v0=ignored,v1=" + "0".repeat(64) + ",v1=" + digest;
const check = (age: number, signature = header, bytes = body) =>
  Effect.runPromise(
    inspect({
      provider: "stripe",
      secret: SigningSecret.make(secret),
      body: bytes,
      header: signature,
      at: DateTime.makeUnsafe((1735689600 + age) * 1000),
      generate: false,
    }).pipe(Effect.provide(cryptoLayer)),
  );

test("either rotating Stripe signature can match within the five-minute window", async () => {
  for (const age of [-300, 300])
    expect(await check(age)).toMatchObject({
      verified: true,
      matched: true,
      signatures: 2,
    });
  for (const age of [-301, 301])
    expect(await check(age)).toMatchObject({
      verified: false,
      matched: true,
      timestamp: { passed: false, differenceSeconds: age },
    });
});

test("a changed byte, malformed header and stale signature have distinct diagnoses", async () => {
  expect(await check(0, header, body.slice(0, -1))).toMatchObject({
    verified: false,
    matched: false,
  });
  expect(await check(301, header, body.slice(0, -1))).toMatchObject({
    verified: false,
    matched: false,
  });
  expect(await check(0, "t=bad,v1=" + digest)).toMatchObject({
    verified: false,
    matched: undefined,
  });
});

test("formatting keeps large identifiers and quoted punctuation intact and bounds indentation", () => {
  expect(formattedBody('{"id":820982911946154508,"key":"a,b:c"}')).toBe(
    '{\n  "id": 820982911946154508,\n  "key": "a,b:c"\n}',
  );
  expect(formattedBody("plain text")).toBeUndefined();
  expect(formattedBody("[".repeat(100) + "]".repeat(100))).toBeUndefined();
});
