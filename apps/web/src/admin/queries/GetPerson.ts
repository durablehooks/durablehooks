import { PersonDetail } from "@durablehooks/tenancy/domain/Person";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { PeopleTag } from "./tags.ts";

/** One person, their workspaces and their sessions. */
export class GetPerson extends Query.Service<GetPerson>()("people/GetPerson", {
  args: { userId: UserId },
  success: PersonDetail,
  error: Failure.Failure,
  staleTime: "10 seconds",
  tags: [PeopleTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ userId }) =>
        api.people
          .get({ params: { userId } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
