import { AllowedAddress } from "@durablehooks/tenancy/domain/AllowedAddress";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { AllowlistTag } from "./tags.ts";

/**
 * Every address that may sign up: those operators added, newest first,
 * then those only the deployment's list has.
 */
export class ListAllowedAddresses extends Query.Service<ListAllowedAddresses>()(
  "signUp/ListAllowedAddresses",
  {
    success: Schema.Array(AllowedAddress),
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [AllowlistTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () => api.signUp.list().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
