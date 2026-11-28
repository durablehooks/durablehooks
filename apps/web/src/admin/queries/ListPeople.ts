import { defaultDirectoryPageSize } from "@durablehooks/api/AdminApi";
import { PersonPage } from "@durablehooks/tenancy/application/People";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { PeopleTag } from "./tags.ts";

/**
 * One page of everyone with an account, newest first, narrowed by a
 * fragment of the address. Read again whenever an account changes.
 */
export class ListPeople extends Query.Service<ListPeople>()(
  "people/ListPeople",
  {
    args: {
      email: Schema.optional(Schema.String),
      before: Schema.optional(UserId),
    },
    success: PersonPage,
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [PeopleTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ email, before }) =>
        api.people
          .list({ query: { email, before, limit: defaultDirectoryPageSize } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
