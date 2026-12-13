/**
 * A private service binding for the environment host. Expose one existence
 * check without giving the host a binding to the shared control database.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Control from "@durablehooks/d1/ControlDatabaseResource";
import * as Directory from "@durablehooks/d1/EnvironmentRepositoryD1";
import { DirectoryWorker } from "@durablehooks/environment/DirectoryWorker";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as ErrorTail from "@durablehooks/notices-queue/ErrorTail";
import { Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

const decode = Schema.decodeUnknownOption(EnvironmentId);
export default DirectoryWorker.make(
  Effect.map(ErrorTail.props, (tail) => ({
    main: import.meta.url,
    workersDev: false,
    ...tail,
  })),
  Effect.gen(function* () {
    const db = yield* Control.bind;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const id = decode(
          new URL(request.url, "https://directory.internal").pathname.slice(1),
        );
        if (request.method !== "GET" || Option.isNone(id))
          return HttpServerResponse.empty({ status: 400 });
        return yield* Directory.exists(db, id.value).pipe(
          Effect.match({
            onFailure: () => HttpServerResponse.empty({ status: 503 }),
            onSuccess: (exists) =>
              HttpServerResponse.empty({ status: exists ? 204 : 404 }),
          }),
        );
      }),
    };
  }).pipe(Effect.provide(Cloudflare.D1.QueryDatabaseBinding)),
);
