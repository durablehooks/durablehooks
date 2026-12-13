/**
 * Local socket tests only. The runtime uses a single isolate for this Worker,
 * so the test can hold one lookup while it purges the object via ObjectProbe.
 * Per-environment fixtures keep each failure isolated.
 */
import { DirectoryWorker } from "@durablehooks/environment/DirectoryWorker";
import { Deferred, Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

const release = Deferred.makeUnsafe<void>();
let pending = false;
let checks = 0;
let greeting = true;
let online = true;
let admissions = 0;
let recoverable = 0;
export default DirectoryWorker.make(
  { main: import.meta.url },
  Effect.succeed({
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const path = new URL(request.url, "http://directory").pathname;
      switch (path) {
        case "/env_00000000000000000000000003":
          // Permit the greeting, then fail the independent catch-up check.
          if (!greeting) return HttpServerResponse.empty({ status: 503 });
          greeting = false;
          return HttpServerResponse.empty({ status: 204 });
        case "/env_00000000000000000000000004":
          // Let the watcher connect and the body in, then fail publication.
          if (++checks > 3) return HttpServerResponse.empty({ status: 503 });
          return HttpServerResponse.empty({ status: 204 });
        case "/offline":
          online = false;
          return HttpServerResponse.empty({ status: 204 });
        case "/env_00000000000000000000000005":
          return HttpServerResponse.empty({ status: online ? 204 : 503 });
        case "/env_00000000000000000000000006":
          // Admit storage and the initial Take, revoke before handoff.
          return HttpServerResponse.empty({
            status: ++admissions <= 2 ? 204 : 404,
          });
        case "/env_00000000000000000000000008":
          // Only the first handoff's final directory check fails.
          return HttpServerResponse.empty({
            status: ++recoverable === 3 ? 503 : 204,
          });
        case "/env_00000000000000000000000009":
        case "/env_00000000000000000000000007":
          return HttpServerResponse.empty({ status: 404 });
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
