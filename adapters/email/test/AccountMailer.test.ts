/**
 * The `Mailer` on Email Sending, against a stand-in for the binding: a
 * mail goes out from the configured sender to the address it names, worded
 * in plain text and HTML, and a send the binding refuses is `MailNotSent`
 * with the binding's message and nothing of the mail.
 */
import { describe, expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { it } from "@durablehooks/testing/it";
import {
  PasswordResetCode,
  VerificationCode,
} from "@durablehooks/tenancy/domain/AccountMail";
import { Effect, Redacted, Ref } from "effect";
import * as AccountMailer from "../src/AccountMailer.ts";

/** A binding that records what it is given, or refuses with a message. */
const standIn = (refusal?: string) =>
  Effect.gen(function* () {
    const given = yield* Ref.make<
      ReadonlyArray<Cloudflare.Email.SendEmailMessage>
    >([]);
    const sender: AccountMailer.Sender = {
      send: (message) =>
        refusal === undefined
          ? Effect.as(
              Ref.update(given, (messages) => [...messages, message]),
              { messageId: "<standin@mail.example.com>" },
            )
          : Effect.fail(
              new Cloudflare.Email.SendEmailError({ message: refusal }),
            ),
    };
    return { given, sender };
  });

const code = Redacted.make("042917");

describe("AccountMailer", () => {
  it.effect("sends from the configured address to the mail's own", () =>
    Effect.gen(function* () {
      const { given, sender } = yield* standIn();
      const mailer = AccountMailer.make(sender, "noreply@mail.example.com");

      yield* mailer.send(
        new VerificationCode({ to: "mara@example.com", code }),
      );
      yield* mailer.send(
        new PasswordResetCode({ to: "tomas@example.com", code }),
      );
      const [verification, reset] = yield* Ref.get(given);

      expect(verification).toMatchObject({
        from: { name: "Durablehooks", email: "noreply@mail.example.com" },
        to: "mara@example.com",
        subject: "Confirm your email address for Durablehooks",
      });
      expect(verification?.text).toContain("042917");
      expect(verification?.html).toContain("042917");
      expect(reset).toMatchObject({
        to: "tomas@example.com",
        subject: "Reset your Durablehooks password",
      });
    }),
  );

  it.effect("a send the binding refuses is MailNotSent, without the code", () =>
    Effect.gen(function* () {
      const { sender } = yield* standIn(
        "email from noreply@mail.example.com not allowed",
      );
      const mailer = AccountMailer.make(sender, "noreply@mail.example.com");

      const failed = yield* mailer
        .send(new VerificationCode({ to: "mara@example.com", code }))
        .pipe(Effect.flip);

      expect(failed._tag).toBe("MailNotSent");
      expect(failed.reason).toBe(
        "email from noreply@mail.example.com not allowed",
      );
      expect(JSON.stringify(failed)).not.toContain("042917");
    }),
  );
});
