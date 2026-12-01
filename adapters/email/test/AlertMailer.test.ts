/**
 * The `AlertMailer` on Email Sending, against a stand-in for the binding:
 * a mail goes from the configured sender to the member, as worded, and a
 * refused send is `NotSentNow` with the binding's message alone.
 */
import { describe, expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { it } from "@durablehooks/testing/it";
import { Effect, Ref } from "effect";
import type * as AccountMailer from "../src/AccountMailer.ts";
import * as AlertMailer from "../src/AlertMailer.ts";

const mail = {
  to: "ada@example.test",
  subject: "billing is failing in production: 503 Service Unavailable",
  text: "Sent to ada@example.test as a member of the workspace Acme.\n",
  html: "<p>Sent to ada@example.test</p>",
};

describe("AlertMailer", () => {
  it.effect("sends from the configured address to the member", () =>
    Effect.gen(function* () {
      const given = yield* Ref.make<
        ReadonlyArray<Cloudflare.Email.SendEmailMessage>
      >([]);
      const sender: AccountMailer.Sender = {
        send: (message) =>
          Effect.as(
            Ref.update(given, (all) => [...all, message]),
            {
              messageId: "<standin@mail.example.com>",
            },
          ),
      };
      yield* AlertMailer.make(sender, "noreply@mail.example.com").send(mail);
      expect(yield* Ref.get(given)).toEqual([
        {
          from: { name: "Durablehooks", email: "noreply@mail.example.com" },
          ...mail,
        },
      ]);
    }),
  );

  it.effect(
    "a refused send is NotSentNow, with the binding's words alone",
    () =>
      Effect.gen(function* () {
        const sender: AccountMailer.Sender = {
          send: () =>
            Effect.fail(
              new Cloudflare.Email.SendEmailError({ message: "rate limited" }),
            ),
        };
        const failed = yield* AlertMailer.make(
          sender,
          "noreply@mail.example.com",
        )
          .send(mail)
          .pipe(Effect.flip);
        expect(failed).toMatchObject({
          _tag: "NotSentNow",
          reason: "rate limited",
        });
        expect(JSON.stringify(failed)).not.toContain("ada@");
      }),
  );
});
