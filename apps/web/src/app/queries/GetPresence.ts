/**
 * Who is listening to an environment through the relay now: the machine
 * running `dh listen` against it, and whether it is online
 * (docs/relay.md, section 5). The environment menu says it.
 *
 * Asking wakes the environment's object, so it is asked only for the
 * environment shown and for those the directory says a machine has linked
 * (`EnvironmentShell.ts`), never for every environment. Presence is not in
 * the change log, but the environment shown is read again the moment its
 * watcher hears `ListenerChanged` (`EnvironmentPage`'s `ReadAgain`
 * invalidates this entry). It is also read every half minute, pushed or
 * not: a machine that goes silent without closing is announced by nobody,
 * and is offline only once presence is read again.
 */
import { Presence } from "@durablehooks/api/Presence";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

export class GetPresence extends Query.Service<GetPresence>()(
  "relay/GetPresence",
  {
    args: { environmentId: EnvironmentId },
    success: Presence,
    error: Failure.Failure,
    staleTime: "15 seconds",
    // A machine is online while it was heard from in the last 75 seconds,
    // so a read every half minute says it about as soon as it is so.
    refetchInterval: "30 seconds",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return (params) =>
        api.relay.presence({ params }).pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
