/**
 * The port to the addresses operators have allowed to sign up. The
 * deployment's own list is configuration, not stored, and is not here.
 * Addresses are kept in lower case, and each method is one statement.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type Effect, type Option } from "effect";
import type { AddedAddress } from "../domain/AllowedAddress.ts";

export class SignUpAllowlistRepository extends Context.Service<
  SignUpAllowlistRepository,
  {
    /**
     * Every address operators added, newest first. The list is short (it
     * is people let in by hand), so it is not paged.
     */
    readonly list: () => Effect.Effect<
      ReadonlyArray<AddedAddress>,
      PersistenceError
    >;

    readonly find: (
      email: string,
    ) => Effect.Effect<Option.Option<AddedAddress>, PersistenceError>;

    /** Adds an address. One already there keeps when and by whom it was. */
    readonly add: (
      address: AddedAddress,
    ) => Effect.Effect<void, PersistenceError>;

    /** Removes an address, and says whether it was there. */
    readonly remove: (
      email: string,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/SignUpAllowlistRepository") {}
