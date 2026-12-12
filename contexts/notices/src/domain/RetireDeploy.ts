/**
 * A one-use ticket for a neutral edit staged by the notifier. Other
 * publishers on the same queue cannot select a Slack message to edit.
 * The ticket leaves the notifier only after the outcome was accepted.
 */
import { Effect, Redacted, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";

const StagedKey = Schema.String.pipe(Schema.brand("StagedKey"));
export type StagedKey = typeof StagedKey.Type;

export class RetireDeploy extends Schema.TaggedClass<RetireDeploy>()(
  "RetireDeploy",
  {
    ticket: Schema.RedactedFromValue(
      Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/)),
    ),
  },
) {
  static readonly issue = Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const job = new RetireDeploy({
      ticket: Redacted.make(Base64Url.encode(yield* random.randomBytes(32))),
    });
    return { job, stagedKey: yield* job.stagedKey };
  });

  /** A database key or a failed query cannot be replayed as a ticket. */
  get stagedKey() {
    const bytes = new TextEncoder().encode(Redacted.value(this.ticket));
    return Effect.gen(function* () {
      const digest = yield* Digest.Digest;
      const hash = yield* digest.digestHex(Digest.sha256, bytes);
      return StagedKey.make(`stage-deploy:${hash}`);
    });
  }
}
