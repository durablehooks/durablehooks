/**
 * The port to people's accounts as the control plane reads and changes
 * them. The accounts, their sessions and their memberships are the sign-in
 * system's; the one thing stored of ours is which accounts are disabled.
 *
 * Each method is one statement: the control database cannot hold a
 * transaction, so a use case that writes twice says in what order and why.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, type DateTime, type Effect, type Option } from "effect";
import type { Operator } from "../domain/Operator.ts";
import type { Person, PersonSession } from "../domain/Person.ts";
import type { UserId } from "../domain/UserId.ts";
import type { WorkspaceId } from "../domain/Workspace.ts";

/** A workspace a person is in, and their role there. */
export interface Membership {
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  /** The sign-in system's name for it: `owner`, `admin` or `member`. */
  readonly role: string;
}

export class PeopleRepository extends Context.Service<
  PeopleRepository,
  {
    /**
     * People newest first, up to `limit`: older than the person `before`
     * names, if given, and with `emailContains` in their address, ignoring
     * case, if given.
     */
    readonly list: (query: {
      readonly limit: number;
      readonly before: UserId | undefined;
      readonly emailContains: string | undefined;
    }) => Effect.Effect<ReadonlyArray<Person>, PersistenceError>;

    readonly find: (
      id: UserId,
    ) => Effect.Effect<Option.Option<Person>, PersistenceError>;

    /**
     * How many accounts there are, and how many of them were made at or
     * after `createdSince`. One statement.
     */
    readonly count: (query: {
      readonly createdSince: DateTime.Utc;
    }) => Effect.Effect<
      { readonly total: number; readonly created: number },
      PersistenceError
    >;

    /**
     * How many accounts were made from `from` up to `until` with an
     * address at each domain (what follows the address's first `@`, in
     * lower case), for each domain with at least `atLeast` of them, most
     * first. Counts by domain only, never an address: for the notifier's
     * check for a burst of sign-ups. One statement.
     */
    readonly signUpsByDomain: (query: {
      readonly from: DateTime.Utc;
      readonly until: DateTime.Utc;
      readonly atLeast: number;
    }) => Effect.Effect<
      ReadonlyArray<{ readonly domain: string; readonly count: number }>,
      PersistenceError
    >;

    /**
     * The people whose address is one of `emails`, compared in lower case.
     * `emails` are given in lower case. In no particular order.
     */
    readonly findByEmails: (
      emails: ReadonlyArray<string>,
    ) => Effect.Effect<ReadonlyArray<Person>, PersistenceError>;

    /** The workspaces a person is in, oldest first. */
    readonly workspacesOf: (
      id: UserId,
    ) => Effect.Effect<ReadonlyArray<Membership>, PersistenceError>;

    /** A person's sessions, newest first, up to `limit`. */
    readonly sessionsOf: (
      id: UserId,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<PersonSession>, PersistenceError>;

    /** Deletes every session a person has, and says how many there were. */
    readonly endSessions: (
      id: UserId,
    ) => Effect.Effect<number, PersistenceError>;

    /** Disables an account. One already disabled keeps when and by whom. */
    readonly disable: (input: {
      readonly id: UserId;
      readonly at: DateTime.Utc;
      readonly by: Operator;
    }) => Effect.Effect<void, PersistenceError>;

    /** Enables an account again, and says whether it was disabled. */
    readonly enable: (id: UserId) => Effect.Effect<boolean, PersistenceError>;

    readonly isDisabled: (
      id: UserId,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/PeopleRepository") {}
