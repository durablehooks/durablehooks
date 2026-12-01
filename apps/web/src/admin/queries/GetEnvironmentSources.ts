import { OperatorSources } from "@durablehooks/api/AdminApi";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag } from "./tags.ts";

/**
 * An environment's sources and how each verifies: the scheme's name and
 * mode, whether a secret is set, and the last day's verdicts. A read of its
 * own beside the environment's, so the screen draws without it, and says
 * in its own section when it could not be read. Read again as the
 * environment's deliveries are.
 */
export class GetEnvironmentSources extends Query.Service<GetEnvironmentSources>()(
  "directory/GetEnvironmentSources",
  {
    args: { environmentId: EnvironmentId },
    success: OperatorSources,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: "30 seconds",
    tags: [DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ environmentId }) =>
        api.directory
          .environmentSources({ params: { environmentId } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
