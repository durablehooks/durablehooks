/**
 * The headers a delivery carries on: the sender's own, less those that
 * belong to the hop it came in on, and ours, which a sender cannot forge.
 */
import { describe, expect, test } from "bun:test";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import {
  attemptHeader,
  deliveryIdHeader,
  forwardedHeaders,
  ourHeaders,
  requestIdHeader,
  testHeader,
} from "../src/domain/ForwardedHeaders.ts";
import { RequestId } from "../src/domain/RequestId.ts";
import * as SentHeaders from "../src/domain/SentHeaders.ts";

const ids = {
  requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  deliveryId: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  attempt: 2,
  test: false,
};

describe("forwardedHeaders", () => {
  test("keeps the sender's own headers, signatures included, untouched", () => {
    const headers = forwardedHeaders(
      {
        "content-type": "application/json",
        "stripe-signature": "t=1,v1=abc",
        "user-agent": "Stripe/1.0",
      },
      ids,
    );

    expect(headers).toMatchObject({
      "content-type": "application/json",
      "stripe-signature": "t=1,v1=abc",
      "user-agent": "Stripe/1.0",
    });
  });

  test("drops what describes the hop it came in on", () => {
    const headers = forwardedHeaders(
      {
        connection: "keep-alive",
        "keep-alive": "timeout=5",
        "transfer-encoding": "chunked",
        "content-length": "42",
        host: "in.durablehooks.com",
        "x-forwarded-for": "203.0.113.7",
        "x-forwarded-proto": "https",
        "x-real-ip": "203.0.113.7",
        "cf-connecting-ip": "203.0.113.7",
        "cf-ray": "abc",
        upgrade: "websocket",
        "accept-encoding": "gzip",
      },
      ids,
    );

    expect(Object.keys(headers).sort()).toEqual(
      [requestIdHeader, deliveryIdHeader, attemptHeader].sort(),
    );
  });

  test("names the request, the delivery and the attempt, over anything the sender said", () => {
    const headers = forwardedHeaders(
      {
        [requestIdHeader]: "req_forged",
        [deliveryIdHeader]: "dlv_forged",
        [attemptHeader]: "99",
      },
      ids,
    );

    expect(headers[requestIdHeader]).toBe(ids.requestId);
    expect(headers[deliveryIdHeader]).toBe(ids.deliveryId);
    expect(headers[attemptHeader]).toBe("2");
  });

  test("drops any other header that claims to be ours", () => {
    const headers = forwardedHeaders(
      {
        "x-durablehooks-verified": "true",
        "x-durablehooks-anything": "forged",
        "stripe-signature": "t=1,v1=abc",
      },
      ids,
    );

    expect(headers["x-durablehooks-verified"]).toBeUndefined();
    expect(headers["x-durablehooks-anything"]).toBeUndefined();
    expect(headers["stripe-signature"]).toBe("t=1,v1=abc");
  });

  test("says a test event is one, and nothing of any other request", () => {
    expect(forwardedHeaders({}, { ...ids, test: true })[testHeader]).toBe(
      "true",
    );
    expect(forwardedHeaders({}, { ...ids, test: false })[testHeader]).toBe(
      undefined,
    );
    // A sender cannot say it either.
    expect(
      forwardedHeaders({ [testHeader]: "true" }, { ...ids, test: false })[
        testHeader
      ],
    ).toBeUndefined();
  });
});

describe("what a hand-out sent, as a person is shown it", () => {
  test("ours and signing's added, the sender's named, nothing twice", () => {
    const received = {
      "content-type": "application/json",
      "stripe-signature": "t=1,v1=abc",
      host: "in.example.com",
      "x-durablehooks-verified": "true",
    };
    const sent = SentHeaders.of({
      received,
      ours: ourHeaders({ ...ids, test: true }),
      signed: [
        {
          _tag: "Signature",
          name: "stripe-signature",
          signers: [{ _tag: "Fresh", scheme: "stripe", secrets: [] }],
        },
      ],
    });
    expect(sent.added.map((header) => header.name)).toEqual([
      requestIdHeader,
      deliveryIdHeader,
      attemptHeader,
      testHeader,
      "stripe-signature",
    ]);
    // Dropped (`host`, a sender's own `x-durablehooks-*`) and set over
    // (`stripe-signature`) are not forwarded.
    expect(sent.forwarded).toEqual(["content-type"]);
  });
});
