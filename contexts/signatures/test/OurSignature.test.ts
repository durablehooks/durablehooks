/**
 * The signature Durablehooks adds to a delivery: Standard Webhooks', as a
 * Standard Webhooks library checks it (here, `node:crypto` the way the
 * specification says), one per key, and beside a sender's own.
 */
import { describe, expect } from "bun:test";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { it } from "@durablehooks/testing/it";
import { Effect, Result } from "effect";
import * as OurSignature from "../src/domain/OurSignature.ts";
import * as SigningSecret from "../src/domain/SigningSecret.ts";
import {
  atSeconds,
  bytes,
  check,
  keysOf,
  nodeHmac,
  schemeOf,
  whsecBytes,
} from "./support.ts";

const ours = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const older = `whsec_${Buffer.from("the destination's older key").toString("base64")}`;
const id = "dlv_01JEXAMPLE";
const t = 1_750_000_000;
const body = '{"id":"evt_1"}';

const keyOf = (secret: string, standing: "current" | "previous" = "current") =>
  Result.getOrThrow(OurSignature.key(SigningSecret.make(secret), standing));

/** What a Standard Webhooks library expects for a key, id and time. */
const expected = (secret: string, messageId = id, seconds = t) =>
  `v1,${nodeHmac("sha256", whsecBytes(secret), `${messageId}.${seconds}.${body}`, "base64")}`;

const signed = (options: Parameters<typeof OurSignature.sign>[0]) =>
  OurSignature.sign(options).pipe(Effect.provide(CryptoAtOnce));

describe("OurSignature", () => {
  it.effect("is Standard Webhooks' three headers", () =>
    Effect.gen(function* () {
      const headers = yield* signed({
        id,
        at: atSeconds(t),
        body: bytes(body),
        keys: [keyOf(ours)],
      });
      expect(headers).toEqual({
        "webhook-id": id,
        "webhook-timestamp": String(t),
        "webhook-signature": expected(ours),
      });
      const standard = schemeOf("standard-webhooks");
      const checked = yield* check(
        standard,
        { headers, body },
        keysOf(standard, ours),
        atSeconds(t),
      );
      expect(checked.verified).toBe(true);
    }),
  );

  it.effect("carries a signature per key, while a secret is rolled", () =>
    Effect.gen(function* () {
      const headers = yield* signed({
        id,
        at: atSeconds(t),
        body: bytes(body),
        keys: [keyOf(ours), keyOf(older, "previous")],
      });
      expect(headers["webhook-signature"]).toBe(
        `${expected(ours)} ${expected(older)}`,
      );
    }),
  );

  it.effect("goes beside a sender's own signature, over its id and time", () =>
    Effect.gen(function* () {
      const sender = `whsec_${Buffer.from("the sender's own key").toString("base64")}`;
      const senderId = "msg_from_sender";
      const senderTime = t - 30;
      const theirs = expected(sender, senderId, senderTime);
      const headers = yield* signed({
        id: senderId,
        at: atSeconds(senderTime),
        body: bytes(body),
        keys: [keyOf(ours)],
        alongside: theirs,
      });
      expect(headers).toEqual({
        "webhook-id": senderId,
        "webhook-timestamp": String(senderTime),
        "webhook-signature": `${theirs} ${expected(ours, senderId, senderTime)}`,
      });
      // The sender's check and ours both pass on what arrives.
      const standard = schemeOf("standard-webhooks");
      for (const secret of [sender, ours]) {
        const checked = yield* check(
          standard,
          { headers, body },
          keysOf(standard, secret),
          atSeconds(senderTime + 10),
        );
        expect(checked.verified).toBe(true);
      }
    }),
  );
});
