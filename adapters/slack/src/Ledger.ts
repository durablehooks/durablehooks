/**
 * What the Worker remembers between deliveries: which notifications it has
 * posted, which it is posting now, and the Slack message each thread
 * replies under.
 *
 * A notification is claimed before it is posted, so concurrent deliveries
 * of one event share a lease: one posts, the others are told it is `busy`
 * and are retried. A claim that is never settled expires after `lease`, so
 * a crashed instance does not hold an event forever. Each claim has its own
 * token, and only its holder settles it: a settlement that arrives after
 * the lease was taken over changes nothing. If Slack accepted a post but
 * the claim was lost before it was settled, the post can repeat.
 *
 * Keys are opaque; the caller makes them unique (a notification's key per
 * repository, a thread's per repository and channel).
 */
import { Context, Duration, type Effect, type Option, Schema } from "effect";

/** How long a claim is held before another instance may take it over. */
export const lease = Duration.seconds(60);

/** The ledger's store failed: the delivery should be retried. */
export class LedgerError extends Schema.TaggedError<LedgerError>()(
  "LedgerError",
  { operation: Schema.String, message: Schema.String },
) {}

/** The answer to a claim: posted already, held by another, or now ours. */
export type Claim =
  | "sent"
  | "busy"
  | { readonly token: string; readonly leaseUntilMillis: number };

/** The parent of a thread and the latest CI attempt reported there. */
export class Thread extends Schema.Class<Thread>("Thread")({
  ts: Schema.String,
  attempt: Schema.NullOr(Schema.Int),
  recovered: Schema.Boolean,
}) {}

/** Only a root post can establish a new Slack thread. */
export interface Posted {
  readonly kind: "root" | "reply";
  readonly thread: Thread;
}

export class Ledger extends Context.Service<
  Ledger,
  {
    /** Claim a notification and its thread together for `lease`. */
    readonly claim: (
      key: string,
      thread?: string,
    ) => Effect.Effect<Claim, LedgerError>;
    /** Give a claim back after a failed post, so a retry can take it. */
    readonly release: (
      key: string,
      token: string,
    ) => Effect.Effect<void, LedgerError>;
    /** Read after claiming so two events cannot both open the thread. */
    readonly thread: (
      key: string,
    ) => Effect.Effect<Option.Option<Thread>, LedgerError>;
    /** Slack deleted this parent. Keep the notification history. */
    readonly forget: (
      key: string,
      ts: string,
    ) => Effect.Effect<void, LedgerError>;
    /** Store the sent mark and the parent together. */
    readonly sent: (
      key: string,
      token: string,
      post?: Posted,
    ) => Effect.Effect<void, LedgerError>;
  }
>()("dogfood/Ledger") {}
