/**
 * Mailing invitations, at most three an hour to any one address: a
 * member's invitation to a workspace, sent or sent again, and an
 * operator's word that an address may sign up, sent or sent again, all
 * count together. So nobody can fill a stranger's mailbox by inviting it
 * from many workspaces, or over and over. The count is kept in the control
 * database (`InvitationMailRepository`), apart from the codes', so an
 * invitation never holds back the code the person is sent when they sign
 * up.
 *
 * A mail is reserved before anything is done that it would announce, so a
 * held one changes nothing: inviting someone a fourth time in the hour is
 * refused before the invitation they already have is replaced. Held is
 * `InvitedRecently`, which tells an inviter only that the address was
 * invited a moment ago, by them or by someone else: never by whom, or to
 * what. A reservation that is not used, or whose mail could not be sent,
 * is given back, so it does not count.
 *
 * Where the links in these mails lead is the dashboard's origin, which the
 * Worker sending them was given by the stack; never one built from a
 * request.
 *
 * A deployment with no mail has none of this: no `InvitationMails` is
 * provided, and the use cases that would send one see that it is absent.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Duration, Effect, Layer, Schema } from "effect";
import type { AccountMail } from "../domain/AccountMail.ts";
import { normalizeAddress } from "../domain/Operator.ts";
import { InvitationMailRepository } from "./InvitationMailRepository.ts";
import { Mailer, type MailNotSent } from "./Mailer.ts";

/** How many invitations an address is mailed within one hour. */
export const invitationMailsAnHour = 3;

/** The address had its invitations for the hour: nothing was done. */
export class InvitedRecently extends Schema.TaggedError<InvitedRecently>()(
  "InvitedRecently",
  { message: Schema.String },
) {}

const invitedRecently = new InvitedRecently({
  message:
    "This address was already invited a moment ago. Try again in an hour.",
});

/** A mail reserved for an address, to send or give back. */
export interface Reservation {
  /** Sends the mail. One that could not be sent gives its place back. */
  readonly send: (mail: AccountMail) => Effect.Effect<void, MailNotSent>;
  /** Gives the place back, for a mail that will not be sent. */
  readonly release: Effect.Effect<void>;
}

export class InvitationMails extends Context.Service<
  InvitationMails,
  {
    /** The dashboard's origin, where every link in an invitation leads. */
    readonly dashboard: string;

    /**
     * Reserves one invitation mail to `address`, or fails with
     * `InvitedRecently` if it had its three this hour.
     */
    readonly reserve: (
      address: string,
    ) => Effect.Effect<Reservation, InvitedRecently | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/InvitationMails") {
  /** Mailing invitations whose links lead to `dashboard`. */
  static readonly layer = (dashboard: string) =>
    Layer.effect(
      InvitationMails,
      Effect.gen(function* () {
        const mailer = yield* Mailer;
        const counted = yield* InvitationMailRepository;

        const reserve = Effect.fn("InvitationMails.reserve")(function* (
          to: string,
        ) {
          const address = normalizeAddress(to);
          const now = yield* DateTime.now;
          const claimed = yield* counted.claim(address, now, {
            // No interval between two: only the hour's count holds one
            // back. A moment from now is later than any claim made yet.
            since: DateTime.addDuration(now, Duration.minutes(1)),
            hourSince: DateTime.subtractDuration(now, Duration.hours(1)),
            hourly: invitationMailsAnHour,
          });
          if (!claimed) {
            return yield* invitedRecently;
          }
          const release = counted.release(address, now).pipe(Effect.ignore);
          const reservation: Reservation = {
            send: (mail) =>
              mailer.send(mail).pipe(
                Effect.tapError(() => release),
                Effect.withSpan("InvitationMails.send", {
                  attributes: { "durablehooks.mail.kind": mail._tag },
                }),
              ),
            release,
          };
          return reservation;
        });

        return InvitationMails.of({ dashboard, reserve });
      }),
    );
}
