/**
 * `dh trigger`'s decisions: whose events a source is offered (`--as`, else
 * the preset it verifies as), which event a name means and what is said of
 * one there is not, how a provider's events are listed, and what is said
 * of a test event received: verified and delivered as `dh send` says it,
 * held and why, and a fault that held it, or did not.
 */
import { describe, expect, test } from "bun:test";
import { TestEventReceived } from "@durablehooks/api/TestEvents";
import { RequestVerification } from "@durablehooks/api/Verdicts";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import {
  failed,
  HeaderFound,
  TimestampWithin,
  verified,
} from "@durablehooks/signatures/domain/Check";
import { TimestampOutside } from "@durablehooks/signatures/domain/FailureReason";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { DateTime, Option, Result } from "effect";
import * as Trigger from "../src/Trigger.ts";

const id = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const delivery = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const key = new KeyLabel({ lastFour: "9f2c", standing: "current" });

const stale = new RequestVerification({
  status: "failed",
  mode: "enforce",
  reason: "TimestampOutside",
  scheme: "stripe",
  check: failed(
    [
      new TimestampWithin({
        header: "stripe-signature",
        passed: false,
        signedAt: "2026-12-01T11:50:00.000Z",
        arrivedAt: "2026-12-01T12:00:00.000Z",
        differenceSeconds: 600,
        toleranceSeconds: 300,
      }),
    ],
    new TimestampOutside({ differenceSeconds: 600, toleranceSeconds: 300 }),
  ),
});
const passed = new RequestVerification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: verified(
    [new HeaderFound({ header: "stripe-signature", passed: true })],
    key,
  ),
});

const received = (
  verification: RequestVerification | null,
  fault: TestEventReceived["fault"] = null,
) =>
  new TestEventReceived({
    id,
    receivedAt: DateTime.makeUnsafe("2026-12-01T12:00:00Z"),
    held: verification !== null && verification.status === "failed",
    verification,
    deliveries:
      verification !== null && verification.status === "failed"
        ? []
        : [delivery],
    fault,
  });

describe("Trigger.providerOf", () => {
  test("--as, else the preset the source verifies as, if it has events", () => {
    expect(
      Trigger.providerOf({ as: Option.none(), preset: Option.some("stripe") }),
    ).toEqual(Result.succeed(Option.some("stripe")));
    expect(
      Trigger.providerOf({
        as: Option.some("github"),
        preset: Option.some("stripe"),
      }),
    ).toEqual(Result.succeed(Option.some("github")));
    // GitLab is a preset with no events yet.
    expect(
      Trigger.providerOf({ as: Option.none(), preset: Option.some("gitlab") }),
    ).toEqual(Result.succeed(Option.none()));
    expect(
      Trigger.providerOf({ as: Option.none(), preset: Option.none() }),
    ).toEqual(Result.succeed(Option.none()));
  });

  test("--as a provider with no events names those there are", () => {
    const chosen = Trigger.providerOf({
      as: Option.some("gitlab"),
      preset: Option.none(),
    });
    expect(Result.isFailure(chosen) && chosen.failure.message).toBe(
      "There are no test events of gitlab. --as takes one of: stripe, github, shopify.",
    );
  });
});

describe("Trigger.choose", () => {
  const base = {
    source: "stripe",
    event: Option.none<string>(),
    list: false,
    provider: Option.some("stripe"),
  };

  test("no event, or --list, lists the provider's events", () => {
    expect(Trigger.choose(base)).toEqual(
      Result.succeed({ _tag: "List", provider: "stripe" }),
    );
    expect(
      Trigger.choose({
        ...base,
        event: Option.some("invoice.paid"),
        list: true,
      }),
    ).toEqual(Result.succeed({ _tag: "List", provider: "stripe" }));
  });

  test("an event names its fixture", () => {
    const chosen = Trigger.choose({
      ...base,
      event: Option.some("invoice.paid"),
    });
    expect(
      Result.isSuccess(chosen) &&
        chosen.success._tag === "Fixture" &&
        chosen.success.fixture.event,
    ).toBe("invoice.paid");
  });

  test("an unknown event names the ones there are", () => {
    const chosen = Trigger.choose({
      ...base,
      event: Option.some("invoice.sent"),
    });
    expect(Result.isFailure(chosen) && chosen.failure.message).toBe(
      "stripe has no test event invoice.sent. There are: payment_intent.succeeded, checkout.session.completed, invoice.paid, invoice.payment_failed, customer.subscription.created, customer.subscription.deleted, charge.refunded.",
    );
  });

  test("a source with no provider sends the sample, and an event or --list is refused", () => {
    const plain = {
      ...base,
      source: "zapier",
      provider: Option.none<string>(),
    };
    expect(Trigger.choose(plain)).toEqual(Result.succeed({ _tag: "Sample" }));
    for (const input of [
      { ...plain, list: true },
      { ...plain, event: Option.some("invoice.paid") },
    ]) {
      const chosen = Trigger.choose(input);
      expect(Result.isFailure(chosen) && chosen.failure.message).toContain(
        "zapier does not verify as a provider that has test events",
      );
    }
  });
});

describe("Trigger.list", () => {
  test("each event with what it is, then how to send one", () => {
    const lines = Trigger.list("shopify", "shop").split("\n");
    expect(lines).toEqual([
      "orders/create    A test order of $49.00 was placed, payment pending",
      "orders/paid      A test order of $49.00 was paid",
      "app/uninstalled  The app was uninstalled from the shop",
      "",
      "Send one with `dh trigger shop <event>`.",
    ]);
    // Chosen with --as, the command keeps it: without, nothing chooses one.
    expect(Trigger.list("stripe", "orders", "as").split("\n").at(-1)).toBe(
      "Send one with `dh trigger orders <event> --as stripe`.",
    );
    expect(Trigger.listed("github").map((each) => each.event)).toEqual([
      "ping",
      "push",
      "pull_request.opened",
      "issues.opened",
    ]);
  });
});

describe("Trigger.received", () => {
  test("verified and delivered is said as dh send says it", () => {
    expect(Trigger.received(received(passed), "stripe")).toBe(
      [
        `Received as ${id}, verified (stripe), with 1 delivery:`,
        `  ${delivery}`,
        "",
        "`dh tail` shows each outcome as it happens; `dh deliveries get <id>` shows one in full.",
      ].join("\n"),
    );
    expect(Trigger.failed(received(passed))).toBe(false);
  });

  test("held by the fault asked for: why, and that it was asked for", () => {
    const shown = received(stale, "stale");
    expect(Trigger.received(shown, "stripe")).toBe(
      [
        `Received as ${id}, held, not delivered:`,
        "  x  Signed 10 minutes before it arrived; 5 minutes allowed.",
        "     Stripe signs every attempt when it sends it, so a webhook sent again from a",
        "     saved copy carries its old time.",
        "It was sent with --fault stale, so this is the failure that was asked for.",
      ].join("\n"),
    );
    expect(Trigger.failed(shown)).toBe(false);
  });

  test("held with no fault asked for is a failure, and says how to check it again", () => {
    const shown = received(stale);
    expect(Trigger.received(shown, "stripe").split("\n").at(-1)).toBe(
      `Once its source's secret is right, check it again: \`dh requests verify ${id}\`.`,
    );
    expect(Trigger.failed(shown)).toBe(true);
  });

  test("a fault that changed nothing says why", () => {
    expect(
      Trigger.received(received(passed, "tampered"), "gitlab")
        .split("\n")
        .at(-1),
    ).toBe(
      "It was sent with --fault tampered, and still verified: what stripe checks does not cover that.",
    );
  });
});
