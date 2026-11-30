import {
  defaultDeliveryPageSize,
  OperatorDeliveryPage,
} from "@durablehooks/api/AdminApi";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag } from "./tags.ts";

/**
 * One page of an environment's deliveries, newest first, in one state if
 * asked: as an operator may see them, of where each went only the host.
 * Read again every few seconds while it is shown, as the environment is,
 * and at once after anything here changes the environment.
 */
export class ListEnvironmentDeliveries extends Query.Service<ListEnvironmentDeliveries>()(
  "directory/ListEnvironmentDeliveries",
  {
    args: {
      environmentId: EnvironmentId,
      status: Schema.optional(DeliveryStatus),
      before: Schema.optional(DeliveryId),
    },
    success: OperatorDeliveryPage,
    error: Failure.Failure,
    staleTime: "3 seconds",
    refetchInterval: "10 seconds",
    tags: [DirectoryTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ environmentId, status, before }) =>
        api.directory
          .environmentDeliveries({
            params: { environmentId },
            query: { status, before, limit: defaultDeliveryPageSize },
          })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
