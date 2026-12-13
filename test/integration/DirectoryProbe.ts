/**
 * Local socket tests only. The runtime uses a single isolate for this Worker,
 * so the test can hold one lookup while it purges the object via ObjectProbe.
 * Every other lookup fails like a directory outage.
 */
import { DirectoryWorker } from "@durablehooks/environment/DirectoryWorker";
import { Deferred, Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

const release = Deferred.makeUnsafe<void>();
let pending = false;
export default DirectoryWorker.make(
  { main: import.meta.url },
  Effect.succeed({
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = new URL(request.url, "http://directory").pathname;
      switch (path) {
        case "/pending":
          return HttpServerResponse.empty({ status: pending ? 204 : 404 });
        case "/release":
          yield* Deferred.succeed(release, undefined);
          return HttpServerResponse.empty({ status: 204 });
        case "/env_00000000000000000000000002":
          pending = true;
          yield* Deferred.await(release);
          return HttpServerResponse.empty({ status: 204 });
        default:
          return HttpServerResponse.empty({ status: 503 });
      }
    }),
  }),
);
