import { OperatorSecretsKeys } from "@durablehooks/api/AdminApi";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { SecretsKeyTag } from "./tags.ts";

/**
 * The versions of the secrets key the environment Worker runs with, each by
 * its fingerprint, read through one environment's object, and how many
 * environments a walk will ask. A deploy changes it, so it is read again
 * when it is stale, and when asked.
 */
export class GetSecretsKeys extends Query.Service<GetSecretsKeys>()(
  "secretsKey/GetSecretsKeys",
  {
    args: {},
    success: OperatorSecretsKeys,
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [SecretsKeyTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () => api.secretsKey.keys().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
