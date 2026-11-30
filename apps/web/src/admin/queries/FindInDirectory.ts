import { maxFindLength } from "@durablehooks/api/AdminApi";
import { FindResult } from "@durablehooks/tenancy/application/Find";
import { Query } from "@effect/ui";
import { Effect, Layer, Schema } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { DirectoryTag, PeopleTag } from "./tags.ts";

/**
 * What a text pasted into the find names: a person, a workspace or an
 * environment. The screen never asks it with an API key's secret: it reads
 * the text first, with the same function the server reads it with, and
 * for a secret asks nothing.
 */
export class FindInDirectory extends Query.Service<FindInDirectory>()(
  "directory/FindInDirectory",
  {
    args: { q: Schema.String.check(Schema.isMaxLength(maxFindLength)) },
    success: FindResult,
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [DirectoryTag, PeopleTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ q }) =>
        api.directory
          .find({ query: { q } })
          .pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
