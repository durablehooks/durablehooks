/**
 * Who is looking: the first thing the dashboard asks, since it decides
 * whether there is anything to show but the way in. Tagged with the
 * session, so signing in or out asks again.
 */
import { Query } from "@effect/ui";
import { Effect, Layer, Option } from "effect";
import { Viewer } from "../domain/Viewer.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";
import { SignIn } from "../services/SignIn.ts";
import { GetAddresses } from "./GetAddresses.ts";
import { SessionTag } from "./tags.ts";

/**
 * Who is looking at the dashboard. Asked once, and again when a person
 * signs in or out.
 */
export class GetViewer extends Query.Service<GetViewer>()("session/GetViewer", {
  success: Viewer,
  error: Failure.Failure,
  staleTime: "Infinity",
  tags: [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      const signIn = yield* SignIn;
      return () =>
        Effect.gen(function* () {
          const principal = yield* api.session.whoami();
          // Only after authentication. The environment joins this fetch
          // if it opens before the address arrives.
          yield* GetAddresses.prefetch({});
          if (principal._tag === "Anyone") {
            return Viewer.Local();
          }
          return Option.match(yield* signIn.session, {
            onNone: (): Viewer => Viewer.SignedOut(),
            onSome: (person): Viewer => Viewer.SignedIn({ person }),
          });
        }).pipe(
          // No session is an answer, not a failure.
          Effect.catchTag("Unauthorized", () =>
            Effect.succeed<Viewer>(Viewer.SignedOut()),
          ),
          Effect.mapError(Failure.from),
        );
    }),
  ).pipe(Layer.provide([DashboardApi.layer, SignIn.layer, GetAddresses.layer]));
}
