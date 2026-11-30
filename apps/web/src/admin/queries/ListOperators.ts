import { OperatorAddress } from "@durablehooks/tenancy/domain/OperatorAddress";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { OperatorsTag, PeopleTag } from "./tags.ts";

/**
 * Who the operators are: every address on the deployment's list, in its
 * order, with the account made with it, if any. The list is changed in
 * Cloudflare, never here, so nothing here invalidates it but a change to
 * an account; it is read again when it is stale.
 */
export class ListOperators extends Query.Service<ListOperators>()(
  "operators/ListOperators",
  {
    success: Schema.Array(OperatorAddress),
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [OperatorsTag, PeopleTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () => api.operator.list().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
