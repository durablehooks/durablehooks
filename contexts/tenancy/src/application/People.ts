/**
 * The control plane's use cases for people: list them, see one (with each
 * of their workspaces' environments, so an operator goes from a person to
 * what they work on), end their sessions, and disable or enable their
 * account.
 *
 * Disabling works by refusing new sessions and ending old ones. A disabled
 * account's row is written first, and the sign-in system refuses a new
 * session to any account that has one (`SignInPolicy`); then every session
 * the account holds is deleted. In that order, a sign-in that lands
 * between the two writes is caught by the second; the other order would
 * leave a window in which a new session is made after the old ones were
 * ended. Since a disabled account holds no session, nothing has to check on
 * every request.
 *
 * It also counts the accounts, for the control plane's Overview: how many
 * there are and how many were made since a time, never who.
 *
 * It also shows who the operators are: the list of operators, read as the
 * service reads it now, each address beside the account made with it, if
 * any. The list is kept where whoever runs the service cannot read it back
 * (`OperatorList`), so this is the one place it can be seen. Like every
 * read here it is not logged, and only an operator can ask it.
 *
 * Disabling does nothing to API keys: a key belongs to an environment, not
 * a person, and keeps working until it is revoked. An operator's account
 * (any address on the list of operators) cannot be disabled here, so the
 * control plane cannot lock out the people who run it.
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { entryOf } from "../domain/EnvironmentEntry.ts";
import { normalizeAddress, type Operator } from "../domain/Operator.ts";
import {
  ActionName,
  type Reason,
  type Target,
} from "../domain/OperatorAction.ts";
import { OperatorAddress } from "../domain/OperatorAddress.ts";
import {
  maxSessions,
  Person,
  PersonDetail,
  PersonWorkspace,
} from "../domain/Person.ts";
import { UserId } from "../domain/UserId.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";
import { maxPageSize, OperatorLog } from "./OperatorLog.ts";
import { Operators } from "./Operators.ts";
import { PeopleRepository } from "./PeopleRepository.ts";

export const PersonPage = Schema.Struct({
  items: Schema.Array(Person),
  /** Pass as `before` for the next page. `null` on the last page. */
  next: Schema.NullOr(UserId),
});
export type PersonPage = typeof PersonPage.Type;

export const SessionsEnded = Schema.Struct({
  /** How many sessions there were to end. */
  ended: Schema.Int,
});
export type SessionsEnded = typeof SessionsEnded.Type;

/** How many accounts there are, and how many were made since a time. */
export class PeopleCount extends Schema.Class<PeopleCount>(
  "@durablehooks/tenancy/PeopleCount",
)({
  people: Schema.Int,
  /** Made at or after the time asked about. */
  created: Schema.Int,
}) {}

export class PersonNotFound extends Schema.TaggedError<PersonNotFound>()(
  "PersonNotFound",
  { userId: UserId },
) {}

/** The account is an operator's, and the control plane will not disable it. */
export class OperatorAccount extends Schema.TaggedError<OperatorAccount>()(
  "OperatorAccount",
  { userId: UserId, message: Schema.String },
) {}

export const endSessions = ActionName.make("person.end-sessions");
export const disable = ActionName.make("person.disable");
export const enable = ActionName.make("person.enable");

const target = (userId: UserId): Target => ({ kind: "user", id: userId });

export class People extends Context.Service<
  People,
  {
    /** People newest first, optionally only those whose address has `email`. */
    readonly list: (
      operator: Operator,
      query: {
        readonly limit: number;
        readonly before?: UserId | undefined;
        readonly email?: string | undefined;
      },
    ) => Effect.Effect<PersonPage, PersistenceError>;

    /**
     * One person, with their workspaces, each with its environments, and
     * their sessions.
     */
    readonly get: (
      operator: Operator,
      userId: UserId,
    ) => Effect.Effect<PersonDetail, PersonNotFound | PersistenceError>;

    /** How many accounts there are, and how many were made at or after `since`. */
    readonly count: (
      operator: Operator,
      query: { readonly since: DateTime.Utc },
    ) => Effect.Effect<PeopleCount, PersistenceError>;

    /**
     * The addresses on the list of operators, in its order, each with the
     * account made with it, if any, and which is the operator asking.
     */
    readonly operators: (
      operator: Operator,
    ) => Effect.Effect<ReadonlyArray<OperatorAddress>, PersistenceError>;

    /** Signs a person out everywhere. They can sign in again. */
    readonly endSessions: (
      operator: Operator,
      input: { readonly userId: UserId; readonly reason?: Reason | undefined },
    ) => Effect.Effect<SessionsEnded, PersonNotFound | PersistenceError>;

    /** Disables an account and signs it out everywhere. */
    readonly disable: (
      operator: Operator,
      input: { readonly userId: UserId; readonly reason: Reason },
    ) => Effect.Effect<
      Person,
      PersonNotFound | OperatorAccount | PersistenceError
    >;

    /** Lets a disabled account sign in again. Its old sessions stay ended. */
    readonly enable: (
      operator: Operator,
      input: { readonly userId: UserId; readonly reason: Reason },
    ) => Effect.Effect<Person, PersonNotFound | PersistenceError>;
  }
>()("@durablehooks/tenancy/application/People") {
  static readonly layer = Layer.effect(
    People,
    Effect.gen(function* () {
      const people = yield* PeopleRepository;
      const environments = yield* EnvironmentRepository;
      const log = yield* OperatorLog;
      const operators = yield* Operators;

      const find = (userId: UserId) =>
        Effect.flatMap(
          people.find(userId),
          Option.match({
            onNone: () => Effect.fail(new PersonNotFound({ userId })),
            onSome: Effect.succeed,
          }),
        );

      const forOperator = (operator: Operator) =>
        Effect.annotateCurrentSpan(
          "durablehooks.operator.user",
          operator.userId,
        );

      const list = Effect.fn("People.list")(function* (
        operator: Operator,
        query: {
          readonly limit: number;
          readonly before?: UserId | undefined;
          readonly email?: string | undefined;
        },
      ) {
        yield* forOperator(operator);
        const limit = Math.min(Math.max(1, query.limit), maxPageSize);
        const fragment = query.email?.trim();
        // One more than asked for says whether another page exists.
        const rows = yield* people.list({
          limit: limit + 1,
          before: query.before,
          emailContains: fragment === "" ? undefined : fragment,
        });
        const items = rows.slice(0, limit);
        const last = items.at(-1);
        return { items, next: rows.length > limit && last ? last.id : null };
      });

      const get = Effect.fn("People.get")(function* (
        operator: Operator,
        userId: UserId,
      ) {
        yield* forOperator(operator);
        const person = yield* find(userId);
        const memberships = yield* people.workspacesOf(userId);
        // Every workspace's environments in one read, not one per workspace.
        const all = yield* environments.listByWorkspaces(
          memberships.map((membership) => membership.workspaceId),
        );
        return new PersonDetail({
          person,
          workspaces: memberships.map(
            (membership) =>
              new PersonWorkspace({
                workspaceId: membership.workspaceId,
                name: membership.name,
                role: membership.role,
                environments: all
                  .filter(
                    (environment) =>
                      environment.workspaceId === membership.workspaceId,
                  )
                  .map(entryOf),
              }),
          ),
          sessions: yield* people.sessionsOf(userId, maxSessions),
        });
      });

      const count = Effect.fn("People.count")(function* (
        operator: Operator,
        query: { readonly since: DateTime.Utc },
      ) {
        yield* forOperator(operator);
        const counted = yield* people.count({ createdSince: query.since });
        return new PeopleCount({
          people: counted.total,
          created: counted.created,
        });
      });

      const operatorsOf = Effect.fn("People.operators")(function* (
        operator: Operator,
      ) {
        yield* forOperator(operator);
        const addresses = yield* operators.addresses;
        const accounts = new Map(
          (yield* people.findByEmails(addresses)).map(
            (person) => [normalizeAddress(person.email), person] as const,
          ),
        );
        const you = normalizeAddress(operator.email);
        return addresses.map(
          (email) =>
            new OperatorAddress({
              email,
              person: accounts.get(email) ?? null,
              you: email === you,
            }),
        );
      });

      const endSessionsOf = Effect.fn("People.endSessions")(function* (
        operator: Operator,
        input: {
          readonly userId: UserId;
          readonly reason?: Reason | undefined;
        },
      ) {
        return yield* log.record(
          {
            operator,
            action: endSessions,
            target: target(input.userId),
            reason: input.reason,
          },
          Effect.gen(function* () {
            yield* find(input.userId);
            return { ended: yield* people.endSessions(input.userId) };
          }),
        );
      });

      const disableAccount = Effect.fn("People.disable")(function* (
        operator: Operator,
        input: { readonly userId: UserId; readonly reason: Reason },
      ) {
        return yield* log.record(
          {
            operator,
            action: disable,
            target: target(input.userId),
            reason: input.reason,
          },
          Effect.gen(function* () {
            const person = yield* find(input.userId);
            if (yield* operators.isOperator(person.email)) {
              return yield* new OperatorAccount({
                userId: input.userId,
                message:
                  "This account is an operator's, and cannot be disabled from the control plane.",
              });
            }
            // The row first, then the sessions: see the module's comment.
            yield* people.disable({
              id: input.userId,
              at: yield* DateTime.now,
              by: operator,
            });
            yield* people.endSessions(input.userId);
            return yield* find(input.userId);
          }),
        );
      });

      const enableAccount = Effect.fn("People.enable")(function* (
        operator: Operator,
        input: { readonly userId: UserId; readonly reason: Reason },
      ) {
        return yield* log.record(
          {
            operator,
            action: enable,
            target: target(input.userId),
            reason: input.reason,
          },
          Effect.gen(function* () {
            yield* find(input.userId);
            yield* people.enable(input.userId);
            return yield* find(input.userId);
          }),
        );
      });

      return People.of({
        list,
        get,
        count,
        operators: operatorsOf,
        endSessions: endSessionsOf,
        disable: disableAccount,
        enable: enableAccount,
      });
    }),
  );
}
