/**
 * The use cases for the directory of environments: create one in a
 * workspace, list a workspace's, find the one an ingest address names, and
 * remember the machine one was last listened to from, saying whether it is
 * the first it ever was (for a notice to whoever runs the service).
 *
 * And a member's local environment (`local`): the one of their own they
 * develop against with `dh listen`. It is made the first time its owner
 * asks for it, not when they join, so nothing exists for people who never
 * use it, and asking again (a second tab, a double click) answers the same
 * one. A person makes only their own: the use case takes no one else's
 * identifier. A key cannot, since a key belongs to an environment, not to
 * a person, and with sign-in off there are no people: the stack's one
 * environment is its local one.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { Environment, localName } from "../domain/Environment.ts";
import * as EnvironmentSlug from "../domain/EnvironmentSlug.ts";
import { LinkedMachine, type MachineLabel } from "../domain/LinkedMachine.ts";
import type { Principal } from "../domain/Principal.ts";
import type { DisplayName, WorkspaceId } from "../domain/Workspace.ts";
import { Access, Forbidden } from "./Access.ts";
import { EnvironmentRepository } from "./EnvironmentRepository.ts";

export class Environments extends Context.Service<
  Environments,
  {
    /** Creates an environment in a workspace the caller belongs to. */
    readonly create: (
      principal: Principal,
      input: {
        readonly workspaceId: WorkspaceId;
        readonly name: DisplayName;
      },
    ) => Effect.Effect<Environment, Forbidden | PersistenceError>;

    /**
     * The caller's local environment in a workspace they belong to, made
     * now if they have none. Asked twice at once, both answer the same
     * one. Only a person has one: a key and sign-in off are refused.
     */
    readonly local: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<Environment, Forbidden | PersistenceError>;

    /** The environments of a workspace the caller belongs to, oldest first. */
    readonly list: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<
      ReadonlyArray<Environment>,
      Forbidden | PersistenceError
    >;

    /**
     * The environments of a workspace, oldest first, local ones included,
     * for whoever may read what it used (`Access.toWorkspaceUsage`): a
     * member, or a key of one of its environments, which is shown the
     * names of the others beside their shares and nothing more.
     */
    readonly ofWorkspaceUsage: (
      principal: Principal,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<
      ReadonlyArray<Environment>,
      Forbidden | PersistenceError
    >;

    /**
     * The directory's record of an environment the caller may reach: its
     * name, and the slug of its ingest address. A key can read this for its
     * own environment. With sign-in off there is no directory to read.
     */
    readonly get: (
      principal: Principal,
      environmentId: EnvironmentId.EnvironmentId,
    ) => Effect.Effect<Environment, Forbidden | PersistenceError>;

    /**
     * The environment an ingest address names. Asked on behalf of whoever
     * sent a webhook, so there is no caller to check: knowing the slug is
     * what lets a sender deliver.
     */
    readonly bySlug: (
      slug: EnvironmentSlug.EnvironmentSlug,
    ) => Effect.Effect<Option.Option<Environment>, PersistenceError>;

    /**
     * Records that a machine called `name` began listening to the
     * environment now, in place of any machine before it, and answers
     * whether it is the first machine the environment was ever listened to
     * from: the directory had none for it. Asked by the relay's upgrade
     * once the environment's object has accepted the listener, after
     * access was checked: it is not checked again. With sign-in off
     * (`Anyone`) there is no directory, nothing is done, and it is never
     * the first.
     *
     * The control database has no transactions, so this is two statements
     * when the environment already has a machine: one that writes only
     * over none (and says whether it did), then one that writes over any.
     * Each is harmless to repeat, and two at once still make one first.
     */
    readonly recordMachine: (
      principal: Principal,
      environmentId: EnvironmentId.EnvironmentId,
      name: MachineLabel,
    ) => Effect.Effect<boolean, PersistenceError>;
  }
>()("@durablehooks/tenancy/application/Environments") {
  static readonly layer = Layer.effect(
    Environments,
    Effect.gen(function* () {
      const access = yield* Access;
      const environments = yield* EnvironmentRepository;
      const random = yield* SecureRandom.SecureRandom;
      const withRandom = Effect.provideService(
        SecureRandom.SecureRandom,
        random,
      );

      const create = Effect.fn("Environments.create")(function* (
        principal: Principal,
        input: {
          readonly workspaceId: WorkspaceId;
          readonly name: DisplayName;
        },
      ) {
        yield* access.toWorkspace(principal, input.workspaceId);
        const environment = new Environment({
          id: yield* withRandom(EnvironmentId.generate),
          workspaceId: input.workspaceId,
          slug: yield* withRandom(EnvironmentSlug.generate),
          name: input.name,
          createdAt: yield* DateTime.now,
          suspendedAt: null,
          machine: null,
          localTo: null,
        });
        yield* environments.add(environment);
        return environment;
      });

      const local = Effect.fn("Environments.local")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
      ) {
        const person = yield* access.toWorkspace(principal, workspaceId);
        const existing = yield* environments.findLocal(
          workspaceId,
          person.userId,
        );
        if (Option.isSome(existing)) {
          return existing.value;
        }
        yield* environments.addLocal(
          new Environment({
            id: yield* withRandom(EnvironmentId.generate),
            workspaceId,
            slug: yield* withRandom(EnvironmentSlug.generate),
            name: localName,
            createdAt: yield* DateTime.now,
            suspendedAt: null,
            machine: null,
            localTo: person.userId,
          }),
        );
        // Whichever was written first: this one, or one made meanwhile.
        const made = yield* environments.findLocal(workspaceId, person.userId);
        if (Option.isNone(made)) {
          return yield* Effect.die(
            "A local environment was added and then not found.",
          );
        }
        return made.value;
      });

      const list = Effect.fn("Environments.list")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
      ) {
        yield* access.toWorkspace(principal, workspaceId);
        return yield* environments.listByWorkspace(workspaceId);
      });

      const ofWorkspaceUsage = Effect.fn("Environments.ofWorkspaceUsage")(
        function* (principal: Principal, workspaceId: WorkspaceId) {
          yield* access.toWorkspaceUsage(principal, workspaceId);
          return yield* environments.listByWorkspace(workspaceId);
        },
      );

      const get = Effect.fn("Environments.get")(function* (
        principal: Principal,
        environmentId: EnvironmentId.EnvironmentId,
      ) {
        const authorized = yield* access.toEnvironment(
          principal,
          environmentId,
        );
        if (Option.isSome(authorized)) return authorized.value;
        const found = yield* environments.findById(environmentId);
        if (Option.isNone(found)) {
          return yield* new Forbidden({
            message: "Environment not found.",
          });
        }
        return found.value;
      });

      const bySlug = Effect.fn("Environments.bySlug")(
        (slug: EnvironmentSlug.EnvironmentSlug) =>
          environments.findBySlug(slug),
      );

      const recordMachine = Effect.fn("Environments.recordMachine")(function* (
        principal: Principal,
        environmentId: EnvironmentId.EnvironmentId,
        name: MachineLabel,
      ) {
        if (principal._tag === "Anyone") {
          return false;
        }
        const machine = new LinkedMachine({
          name,
          connectedAt: yield* DateTime.now,
        });
        if (yield* environments.setFirstMachine(environmentId, machine)) {
          return true;
        }
        yield* environments.setMachine(environmentId, machine);
        return false;
      });

      return Environments.of({
        create,
        local,
        list,
        ofWorkspaceUsage,
        get,
        bySlug,
        recordMachine,
      });
    }),
  );
}
