/**
 * The limits an environment was told, at the door, run for real against
 * SQLite in memory (docs/billing.md, "Refused" and "Held webhooks not
 * stored"): a sender's webhook refused until the allowance's refusal ends,
 * a held one not kept while held ones are not, nothing stored or counted
 * for either, and a test event never refused.
 */
import { describe, expect } from "bun:test";
import { AllowanceReached } from "@durablehooks/delivery/application/AllowanceReached";
import { HeldNotKept } from "@durablehooks/delivery/application/HeldNotKept";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Limiting } from "@durablehooks/delivery/application/Limiting";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import { Intake, Limits } from "@durablehooks/delivery/domain/Limits";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { requests, usageHours } from "../src/schema.ts";
import { receiveInput, TestLayer } from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;

const noon = Date.UTC(2026, 11, 11, 12, 0, 0);
const endOfMonth = Date.UTC(2027, 0, 1, 0, 0, 0);

const held = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: {
    steps: [],
    verdict: { _tag: "Failed", reason: { _tag: "NoMatch" } },
  },
});

const limitsOf = (intake: Partial<typeof Intake.Type>) =>
  new Limits({
    intake: new Intake({
      refuseUntil: null,
      refuseHeldUntil: null,
      ...intake,
    }),
    historyDays: null,
  });

const tell = (limits: Limits) =>
  Effect.gen(function* () {
    const limiting = yield* Limiting;
    yield* limiting.tell(limits, yield* DateTime.now);
  });

const receive = (input: {
  readonly test?: boolean;
  readonly verification?: Verification | null;
}) =>
  Effect.flatMap(Effect.service(Requests), (use) =>
    use.receive(
      receiveInput({
        targets: [billing],
        test: input.test ?? false,
        verification: input.verification ?? null,
      }),
    ),
  );

/** How many requests are stored, and how many usage rows. */
const stored = Effect.gen(function* () {
  const db = yield* Database;
  return {
    requests: (yield* db.select().from(requests)).length,
    usageHours: (yield* db.select().from(usageHours)).length,
  };
});

describe("Intake", () => {
  it.effect(
    "a sender's webhook is refused until the refusal ends, and nothing is stored or counted",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* tell(limitsOf({ refuseUntil: DateTime.makeUnsafe(endOfMonth) }));

        const refused = yield* Effect.flip(receive({}));
        const accepting = yield* Effect.flip(
          (yield* Requests).accepting({ test: false }),
        );

        expect(refused).toEqual(new AllowanceReached({ until: endOfMonth }));
        expect(accepting).toEqual(new AllowanceReached({ until: endOfMonth }));
        expect(yield* stored).toEqual({ requests: 0, usageHours: 0 });

        // The refusal ends by itself.
        yield* TestClock.setTime(endOfMonth);
        yield* receive({});
        expect((yield* stored).requests).toBe(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a test event is never refused for the allowance", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* tell(limitsOf({ refuseUntil: DateTime.makeUnsafe(endOfMonth) }));

      yield* (yield* Requests).accepting({ test: true });
      yield* receive({ test: true });

      expect((yield* stored).requests).toBe(1);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a webhook that would be held is not kept while held ones are not, and counted on nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* tell(
          limitsOf({ refuseHeldUntil: DateTime.makeUnsafe(endOfMonth) }),
        );

        const dropped = yield* Effect.flip(receive({ verification: held }));

        expect(dropped).toEqual(new HeldNotKept({}));
        expect(yield* stored).toEqual({ requests: 0, usageHours: 0 });

        // One not held is taken as ever, and so is a test event held.
        yield* receive({});
        yield* receive({ verification: held, test: true });
        expect((yield* stored).requests).toBe(2);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("limits never told refuse nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive({});
      yield* receive({ verification: held });
      expect((yield* stored).requests).toBe(2);
      expect(yield* (yield* Limiting).current).toEqual(Limits.none);
    }).pipe(Effect.provide(TestLayer)),
  );
});
