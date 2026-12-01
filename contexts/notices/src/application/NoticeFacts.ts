/**
 * The port the notifier looks up what a notice needs to read well through
 * (`Facts`): whatever its producer could not cheaply know when it sent it.
 * Looking it up here keeps the producer's request to the queue send, and
 * nothing more.
 *
 * The notifier implements it on the control database, through tenancy's
 * ports (`apps/notifier`); this context cannot import tenancy. A lookup
 * that fails is a `PersistenceError`, and the notice is worded without it.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, Effect, Layer } from "effect";
import { Facts } from "../domain/Facts.ts";
import type { Notice } from "../domain/Notice.ts";

export class NoticeFacts extends Context.Service<
  NoticeFacts,
  {
    readonly factsFor: (
      notice: Notice,
    ) => Effect.Effect<Facts, PersistenceError>;
  }
>()("@durablehooks/notices/application/NoticeFacts") {
  /** Looks nothing up. */
  static readonly none = Layer.succeed(
    NoticeFacts,
    NoticeFacts.of({ factsFor: () => Effect.succeed(Facts.none) }),
  );
}
