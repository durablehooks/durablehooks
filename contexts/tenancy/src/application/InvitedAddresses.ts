/**
 * The port that says whether an address has an invitation waiting: a
 * pending one, to any workspace, not past its time. An invited address
 * may sign up (`SignInPolicy`), which is how a teammate gets in while
 * sign-up is otherwise closed.
 *
 * A deployment with no mail sends no invitations, so it is given `none`,
 * and an invitation stored before mail was turned off lets nobody in.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, Effect, Layer } from "effect";

export class InvitedAddresses extends Context.Service<
  InvitedAddresses,
  {
    /** Whether `address`, in lower case, has an invitation pending at `now`. */
    readonly isInvited: (
      address: string,
      now: DateTime.Utc,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/InvitedAddresses") {
  /** For a deployment that sends no invitations: nobody is invited. */
  static readonly none = Layer.succeed(
    InvitedAddresses,
    InvitedAddresses.of({ isInvited: () => Effect.succeed(false) }),
  );
}
