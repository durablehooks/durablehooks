/**
 * Account mail, at most one code a minute and five an hour to an address,
 * run for real against SQLite in memory with a mailer that records what it
 * was given: a second ask within the minute is held, whatever its kind and
 * however the address is written; after the minute it is sent; a sixth
 * within the hour is held until the hour ends; a mail that could not be
 * sent gives its place back, in the minute and in the hour.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { AccountMails } from "@durablehooks/tenancy/application/AccountMails";
import type { CodeMailRepository } from "@durablehooks/tenancy/application/CodeMailRepository";
import { Mailer, MailNotSent } from "@durablehooks/tenancy/application/Mailer";
import {
  type AccountMail,
  PasswordResetCode,
  VerificationCode,
} from "@durablehooks/tenancy/domain/AccountMail";
import { Context, Duration, Effect, Layer, Redacted, Ref } from "effect";
import { TestClock } from "effect/testing";
import * as CodeMailRepositoryD1 from "../src/CodeMailRepositoryD1.ts";
import { TestDatabase } from "./support.ts";

const start = Date.UTC(2026, 10, 30, 12, 0, 0);

const code = (to: string, digits = "042917") =>
  new VerificationCode({ to, code: Redacted.make(digits) });

/** A mailer that records each mail, and refuses while it is told to. */
class Outbox extends Context.Service<
  Outbox,
  {
    readonly sent: Ref.Ref<ReadonlyArray<AccountMail>>;
    readonly refusing: Ref.Ref<boolean>;
  }
>()("test/Outbox") {
  static readonly layer = Layer.effect(
    Outbox,
    Effect.gen(function* () {
      const sent = yield* Ref.make<ReadonlyArray<AccountMail>>([]);
      const refusing = yield* Ref.make(false);
      return Outbox.of({ sent, refusing });
    }),
  );
}

const MailerLive = Layer.effect(
  Mailer,
  Effect.gen(function* () {
    const { sent, refusing } = yield* Outbox;
    return Mailer.of({
      send: (mail) =>
        Effect.gen(function* () {
          if (yield* Ref.get(refusing)) {
            return yield* new MailNotSent({ reason: "the sender refused" });
          }
          yield* Ref.update(sent, (mails) => [...mails, mail]);
        }),
    });
  }),
);

const withMails = (
  mails: Layer.Layer<AccountMails, never, Mailer | CodeMailRepository>,
) =>
  mails.pipe(
    Layer.provide([CodeMailRepositoryD1.layer, MailerLive]),
    Layer.provideMerge(Outbox.layer),
    Layer.provide(TestDatabase),
  );

const TestLayer = withMails(AccountMails.layer);

const sentTo = Effect.gen(function* () {
  const { sent } = yield* Outbox;
  return (yield* Ref.get(sent)).map((mail) => mail.to);
});

describe("Account mail", () => {
  it.effect("sends one code a minute to an address, whatever asks", () =>
    Effect.gen(function* () {
      const mails = yield* AccountMails;
      yield* TestClock.setTime(start);

      const first = yield* mails.send(code("mara@example.com"));
      yield* TestClock.adjust("30 seconds");
      const again = yield* mails.send(code("Mara@Example.com"));
      const reset = yield* mails.send(
        new PasswordResetCode({
          to: "mara@example.com",
          code: Redacted.make("118230"),
        }),
      );
      const someoneElse = yield* mails.send(code("tomas@example.com"));
      yield* TestClock.adjust("30 seconds");
      const afterTheMinute = yield* mails.send(code("mara@example.com"));

      expect([first, again, reset, someoneElse, afterTheMinute]).toEqual([
        "sent",
        "held",
        "held",
        "sent",
        "sent",
      ]);
      expect(yield* sentTo).toEqual([
        "mara@example.com",
        "tomas@example.com",
        "mara@example.com",
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a mail that could not be sent does not hold back the next", () =>
    Effect.gen(function* () {
      const mails = yield* AccountMails;
      const { refusing } = yield* Outbox;
      yield* TestClock.setTime(start);

      yield* Ref.set(refusing, true);
      const failed = yield* mails
        .send(code("mara@example.com"))
        .pipe(Effect.flip);
      yield* Ref.set(refusing, false);
      yield* TestClock.adjust("1 second");
      const retried = yield* mails.send(code("mara@example.com"));

      expect(failed._tag).toBe("MailNotSent");
      expect(retried).toBe("sent");
      expect(yield* sentTo).toEqual(["mara@example.com"]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("sends five codes an hour to an address, then holds", () =>
    Effect.gen(function* () {
      const mails = yield* AccountMails;
      yield* TestClock.setTime(start);

      const answers: Array<string> = [];
      for (let asked = 0; asked < 7; asked++) {
        answers.push(yield* mails.send(code("mara@example.com")));
        yield* TestClock.adjust("2 minutes");
      }
      // Fourteen minutes in: someone else is not held by Mara's hour.
      const someoneElse = yield* mails.send(code("tomas@example.com"));
      // An hour after Mara's first, her count starts again.
      yield* TestClock.adjust("46 minutes");
      const afterTheHour = yield* mails.send(code("mara@example.com"));

      expect(answers).toEqual([
        "sent",
        "sent",
        "sent",
        "sent",
        "sent",
        "held",
        "held",
      ]);
      expect(someoneElse).toBe("sent");
      expect(afterTheHour).toBe("sent");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a mail that could not be sent is not counted in the hour", () =>
    Effect.gen(function* () {
      const mails = yield* AccountMails;
      const { refusing } = yield* Outbox;
      yield* TestClock.setTime(start);

      yield* Ref.set(refusing, true);
      for (let asked = 0; asked < 6; asked++) {
        yield* mails.send(code("mara@example.com")).pipe(Effect.flip);
        yield* TestClock.adjust("1 second");
      }
      yield* Ref.set(refusing, false);
      const answers: Array<string> = [];
      for (let asked = 0; asked < 6; asked++) {
        answers.push(yield* mails.send(code("mara@example.com")));
        yield* TestClock.adjust("2 minutes");
      }

      expect(answers).toEqual(["sent", "sent", "sent", "sent", "sent", "held"]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("two asks at the same moment send one mail", () =>
    Effect.gen(function* () {
      const mails = yield* AccountMails;
      yield* TestClock.setTime(start);

      const answers = yield* Effect.all(
        [
          mails.send(code("mara@example.com")),
          mails.send(code("mara@example.com")),
        ],
        { concurrency: 2 },
      );

      expect([...answers].sort()).toEqual(["held", "sent"]);
      expect(yield* sentTo).toEqual(["mara@example.com"]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a local stack's shorter spacing sends the next code sooner, and keeps the hour's five",
    () =>
      Effect.gen(function* () {
        const mails = yield* AccountMails;
        yield* TestClock.setTime(start);

        const answers = [];
        for (let ask = 0; ask < 6; ask++) {
          answers.push(yield* mails.send(code("mara@example.com")));
          yield* TestClock.adjust("1 millis");
        }

        expect(answers).toEqual([
          "sent",
          "sent",
          "sent",
          "sent",
          "sent",
          "held",
        ]);
      }).pipe(Effect.provide(withMails(AccountMails.layerWith(Duration.zero)))),
  );
});
