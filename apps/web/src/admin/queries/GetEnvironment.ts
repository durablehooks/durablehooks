import { OperatorEnvironment } from "@durablehooks/api/AdminApi";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag } from "./tags.ts";

/**
 * One environment as an operator sees it: its record and keys from the
 * directory, and from its object whether it is suspended, its counts over
 * the window and whether a machine is listening. Its deliveries are a
 * query of their own (`ListEnvironmentDeliveries`), a page at a time.
 * Read again every few seconds while it is shown, so what an operator
 * decides on is current, and at once after anything here changes it.
 */
export class GetEnvironment extends Query.Service<GetEnvironment>()(
  "directory/GetEnvironment",
  {
    args: { environmentId: EnvironmentId, window: Window },
    success: OperatorEnvironment,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: "10 seconds",
    tags: [DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ environmentId, window }) =>
        api.directory
          .environment({ params: { environmentId }, query: { window } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
