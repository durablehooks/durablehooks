/**
 * The port to how often each address was sent a code, so that no address
 * is sent more than one a minute, nor more than a few an hour, however the
 * code is asked for (signing up, signing in unverified, asking again, a
 * reset). Addresses are kept in lower case. Each method is one statement,
 * so two requests asking at the same moment cannot both be told yes.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";

/** What a claim is held to. */
export interface CodeMailLimits {
  /** No code may have been sent to the address after this. */
  readonly since: DateTime.Utc;
  /** An hour's count that began at or before this has ended. */
  readonly hourSince: DateTime.Utc;
  /** The most codes an address is sent within one hour's count. */
  readonly hourly: number;
}

export class CodeMailRepository extends Context.Service<
  CodeMailRepository,
  {
    /**
     * Records that a code is sent to `address` at `at`, unless one was
     * sent after `limits.since` or the hour's count is full; and says
     * whether it was recorded. One question and its answer in a single
     * statement.
     */
    readonly claim: (
      address: string,
      at: DateTime.Utc,
      limits: CodeMailLimits,
    ) => Effect.Effect<boolean, PersistenceError>;

    /**
     * Takes back the claim made at `at`, for a mail that could not be
     * sent, so the next ask is not held back by it nor counted in the
     * hour. A later claim is kept.
     */
    readonly release: (
      address: string,
      at: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/CodeMailRepository") {}
