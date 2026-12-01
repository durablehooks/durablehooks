/**
 * The port to how many times a code was tried for each address in the hour
 * being counted, so that guessing at an address's codes is bounded however
 * many codes it is sent (`CodeTries`). Addresses are kept in lower case,
 * and counted whether or not an account has them. One statement per
 * method, so two tries at the same moment are both counted.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";

/** An address's hour as a try left it. */
export interface CodeTryCount {
  /** When the hour being counted began. */
  readonly hourStartedAt: DateTime.Utc;
  /** How many tries were counted in it, this one included. */
  readonly count: number;
}

export class CodeTryRepository extends Context.Service<
  CodeTryRepository,
  {
    /**
     * Counts one try for `address` at `at`, in a new hour if the one being
     * counted began at or before `hourSince`, and answers the hour as it
     * now stands. Every try is counted, allowed or not.
     */
    readonly count: (
      address: string,
      at: DateTime.Utc,
      hourSince: DateTime.Utc,
    ) => Effect.Effect<CodeTryCount, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/CodeTryRepository") {}
