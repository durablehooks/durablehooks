/** One isolated database per temporary reader. The only wakeup is expiry.
 * No production queue, tenant directory, socket or notice bindings. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle/Cloudflare";
import { AlertQueue } from "@durablehooks/alerts/application/AlertQueue";
import * as Trial from "@durablehooks/api/Sandbox";
import { DispatchQueue } from "@durablehooks/delivery/application/DispatchQueue";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { Notices } from "@durablehooks/notices/application/Notices";
import * as SecretsKeySecret from "@durablehooks/secrets-store/SecretsKeySecret";
import { migrationsFromWorkspaceRoot } from "@durablehooks/sqlite/migrations";
import { relations } from "@durablehooks/sqlite/schema";
import { UsageReports } from "@durablehooks/usage/application/UsageReports";
import type { RuntimeContext } from "alchemy";
import { Clock, Effect, Option, Schema, Semaphore, Scope } from "effect";
import * as Alarm from "./Alarm.ts";
import { AlarmStore } from "./AlarmStore.ts";
import * as EnvironmentClient from "./EnvironmentClient.ts";
import * as EnvironmentCore from "./EnvironmentCore.ts";
import { ObjectSockets } from "./ObjectSockets.ts";
import { ObjectStorage } from "./ObjectStorage.ts";
import { Sandbox, type SandboxRpc } from "./Sandbox.ts";
import * as Run from "./SandboxRun.ts";

export default Sandbox.make(
  Effect.gen(function* () {
    const migrations = yield* Cloudflare.SqlMigrations(
      migrationsFromWorkspaceRoot,
    );
    const secretsKeys = yield* SecretsKeySecret.bind;
    const state = yield* Cloudflare.DurableObjectState;
    return Effect.gen(function* () {
      const runtime = yield* Effect.context<RuntimeContext | Scope.Scope>();
      const run = <A, E>(effect: Effect.Effect<A, E, RuntimeContext>) =>
        Effect.provideContext(effect, runtime);
      const s = state.storage;
      const storage = ObjectStorage.of({
        get: (key) => run(s.get(key)),
        getMany: (keys) => run(s.get([...keys])),
        put: (key, value) => run(s.put(key, value)),
        putAll: (entries) => run(s.put({ ...entries })),
        delete: (key) => Effect.asVoid(run(s.delete(key))),
        deleteMany: (keys) => Effect.asVoid(run(s.delete([...keys]))),
        deleteAll: run(s.deleteAll()),
        databaseSize: Effect.try(() => s.sql.databaseSize),
      });
      const alarm = Alarm.expiry({ set: (at) => run(s.setAlarm(at)) });
      const lock = yield* Semaphore.make(1);
      const serial = lock.withPermits(1);
      const open = yield* Effect.cached(
        Effect.gen(function* () {
          const core = yield* EnvironmentCore.make({
            objectId: state.id.toString(),
            secretsKeys,
            directoryAccess: undefined,
            retryWaits: Option.none(),
            flushInterval: Option.none(),
            retentionDays: Option.none(),
            openDatabase: Drizzle.DurableObject({ migrations, relations }).pipe(
              Effect.provideService(Cloudflare.DurableObjectState, state),
              Effect.provideContext(runtime),
            ),
          }).pipe(
            Effect.provideService(ObjectStorage, storage),
            Effect.provideService(AlarmStore, {
              get: Effect.succeed(null),
              set: () => Effect.void,
              delete: Effect.void,
            }),
            Effect.provideService(ObjectSockets, {
              list: () => Effect.succeed([]),
              autoRespond: () => Effect.void,
              upgrade: () => Effect.die("No sandbox sockets"),
            }),
            Effect.provideService(DispatchQueue, {
              enqueue: () => Effect.void,
            }),
            Effect.provideService(UsageReports, { send: () => Effect.void }),
            Effect.provideService(AlertQueue, { send: () => Effect.void }),
            Effect.provide(Notices.none),
          );
          return EnvironmentClient.make(
            {
              jurisdiction: () => ({
                getByName: () => ({
                  ...core,
                  fetch: () => Effect.die("No sandbox sockets"),
                }),
              }),
            },
            EnvironmentId.local,
          );
        }).pipe(Effect.provideContext(runtime)),
      );
      const read = Effect.gen(function* () {
        const raw = yield* storage.get("sandbox");
        return raw === undefined
          ? null
          : yield* Schema.decodeUnknownEffect(Trial.State)(raw).pipe(
              Effect.orDie,
            );
      });
      const execute: SandboxRpc["run"] = (
        expires,
        action,
        revision,
        config,
        saved,
      ) =>
        serial(
          Effect.gen(function* () {
            const previous = yield* read;
            const initial = {
              ...Trial.initial(expires),
              ...(saved
                ? { config: saved.config, protected: saved.protected }
                : {}),
            };
            const current = previous ?? initial;
            if (
              current.expires !== expires ||
              expires <= (yield* Clock.currentTimeMillis)
            )
              return 404 as const;
            if (action === "status") return current;
            if (action === "configure" && !config) return 409 as const;
            if (
              current.revision !== revision ||
              (action === "replay" &&
                !current.attempts.some((a) => a.app === "Billing"))
            )
              return 409 as const;
            const receive =
              current.receive +
              Number(action === "receive" || action === "tamper");
            const send =
              current.send + Number(action === "send" || action === "replay");
            if (
              receive > Trial.limit ||
              send > Trial.limit ||
              revision >= Trial.maxChanges
            )
              return 429 as const;
            if (!previous) yield* alarm.schedule(expires);
            // Reserve quota before touching the delivery engine, even if a call is interrupted.
            const reserved = {
              ...current,
              receive,
              send,
              revision: revision + 1,
            };
            yield* storage.put("sandbox", reserved);
            let result: Trial.State = {
              ...reserved,
              last: action,
              config: config ?? current.config,
            };
            if (action === "reset")
              result = {
                ...initial,
                receive,
                send,
                revision: revision + 1,
              };
            else if (action === "protect" || action === "unprotect")
              result = { ...result, protected: action === "protect" };
            else if (action !== "configure") {
              const client = yield* open;
              const routing =
                result.config.provider + "/" + result.config.route;
              if (
                (yield* storage.get("configured")) !== routing &&
                action !== "replay"
              ) {
                yield* Run.configure(client, result.config).pipe(Effect.orDie);
                yield* storage.put("configured", routing);
              }
              result = yield* Run.exercise(client, result, action).pipe(
                Effect.orDie,
              );
            }
            if (expires <= (yield* Clock.currentTimeMillis))
              return 404 as const;
            yield* storage.put("sandbox", result);
            return result;
          }).pipe(Effect.provideContext(runtime)),
        );
      return {
        run: execute,
        alarm: () =>
          serial(
            alarm.fired(
              Effect.gen(function* () {
                const saved = yield* read;
                return saved && saved.expires > (yield* Clock.currentTimeMillis)
                  ? saved.expires
                  : null;
              }),
              storage.deleteAll,
            ),
          ),
      };
    });
  }),
);
