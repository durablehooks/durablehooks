/**
 * Trying a code for an address, at most fifteen times an hour, however many
 * codes the address was sent.
 *
 * A code is six digits and void after three wrong tries, but the sign-in
 * system makes a new code, with three new tries, whenever one is asked for
 * after the last was used up, even when its mail is held back
 * (`AccountMails`): the code is stored before it is mailed. So the tries a
 * code allows do not bound guessing at an address; this does. Every request
 * that checks a code for an address takes one try first, and one over the
 * hour's fifteen is refused before the code is looked at, so nobody can
 * guess at an address more than fifteen times an hour from however many
 * machines. Fifteen is the five codes an hour an address can be mailed,
 * three tries each, so a person who reads their mail never meets it.
 *
 * Tries are counted for any address, whether or not an account has it, so
 * being refused says nothing about who has an account. The count is kept in
 * the control database (`CodeTryRepository`), so it holds across every
 * isolate.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Duration, Effect, Layer, Schema } from "effect";
import { codeTries } from "../domain/AccountMail.ts";
import { normalizeAddress } from "../domain/Operator.ts";
import { codeMailsAnHour } from "./AccountMails.ts";
import { CodeTryRepository } from "./CodeTryRepository.ts";

/** How many times a code may be tried for one address within an hour. */
export const codeTriesAnHour = codeMailsAnHour * codeTries;

/**
 * The address had its tries for the hour: the code was not looked at.
 * `retryAfter` is how many seconds until the hour ends.
 */
export class CodeTriesUsed extends Schema.TaggedError<CodeTriesUsed>()(
  "CodeTriesUsed",
  { retryAfter: Schema.Number },
) {}

export class CodeTries extends Context.Service<
  CodeTries,
  {
    /**
     * Takes one try at a code for `address`, or fails with
     * `CodeTriesUsed` if it had its fifteen this hour.
     */
    readonly take: (
      address: string,
    ) => Effect.Effect<void, CodeTriesUsed | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/CodeTries") {
  static readonly layer = Layer.effect(
    CodeTries,
    Effect.gen(function* () {
      const tries = yield* CodeTryRepository;

      const take = Effect.fn("CodeTries.take")(function* (address: string) {
        const now = yield* DateTime.now;
        const hour = yield* tries.count(
          normalizeAddress(address),
          now,
          DateTime.subtractDuration(now, Duration.hours(1)),
        );
        if (hour.count <= codeTriesAnHour) {
          return;
        }
        const ends = DateTime.addDuration(
          hour.hourStartedAt,
          Duration.hours(1),
        );
        const left = DateTime.toEpochMillis(ends) - DateTime.toEpochMillis(now);
        return yield* new CodeTriesUsed({
          retryAfter: Math.max(1, Math.ceil(left / 1000)),
        });
      });

      return CodeTries.of({ take });
    }),
  );
}
