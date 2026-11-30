/**
 * The use cases for the directory of environments: create one in a
 * workspace, list a workspace's, find the one an ingest address names, and
 * remember the machine one was last listened to from.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Context, DateTime, Effect, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";
import { Environment } from "../domain/Environment.ts";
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

    /** The environments of a workspace the caller belongs to, oldest first. */
    readonly list: (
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
     * environment now, in place of any machine before it. Asked by the
     * relay's upgrade once the environment's object has accepted the
     * listener, after access was checked: it is not checked again. With
     * sign-in off (`Anyone`) there is no directory, and nothing is done.
     */
    readonly recordMachine: (
      principal: Principal,
      environmentId: EnvironmentId.EnvironmentId,
      name: MachineLabel,
    ) => Effect.Effect<void, PersistenceError>;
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
        });
        yield* environments.add(environment);
        return environment;
      });

      const list = Effect.fn("Environments.list")(function* (
        principal: Principal,
        workspaceId: WorkspaceId,
      ) {
        yield* access.toWorkspace(principal, workspaceId);
        return yield* environments.listByWorkspace(workspaceId);
      });

      const get = Effect.fn("Environments.get")(function* (
        principal: Principal,
        environmentId: EnvironmentId.EnvironmentId,
      ) {
        yield* access.toEnvironment(principal, environmentId);
        const found = yield* environments.findById(environmentId);
        if (Option.isNone(found)) {
          return yield* new Forbidden({
            message: "This environment is not in the directory.",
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
          return;
        }
        yield* environments.setMachine(
          environmentId,
          new LinkedMachine({ name, connectedAt: yield* DateTime.now }),
        );
      });

      return Environments.of({ create, list, get, bySlug, recordMachine });
    }),
  );
}
