/**
 * The port to how many invitations each address was mailed, so that no
 * address is mailed more than a few an hour, however many workspaces and
 * operators invite it. Counted apart from codes (`CodeMailRepository`), so
 * an invitation never holds back the code that follows it: someone who
 * follows the link and signs up at once is still sent their code.
 *
 * The same shape as the codes' count, kept apart from it: addresses in
 * lower case, and each method one statement, so two inviters at the same
 * moment cannot both be told yes for the last mail of the hour.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect } from "effect";
import type { CodeMailLimits } from "./CodeMailRepository.ts";

export class InvitationMailRepository extends Context.Service<
  InvitationMailRepository,
  {
    /**
     * Records that an invitation is mailed to `address` at `at`, unless
     * the hour's count is full (or one was mailed after `limits.since`),
     * and says whether it was recorded.
     */
    readonly claim: (
      address: string,
      at: DateTime.Utc,
      limits: CodeMailLimits,
    ) => Effect.Effect<boolean, PersistenceError>;

    /** Takes back the claim made at `at`, for a mail that did not go. */
    readonly release: (
      address: string,
      at: DateTime.Utc,
    ) => Effect.Effect<void, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/InvitationMailRepository") {}
