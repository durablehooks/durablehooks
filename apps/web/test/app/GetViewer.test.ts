/**
 * The first dashboard reads share Effect UI's query cache. A signed-out
 * visitor has no use for the stack's addresses, and cannot read them.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Query } from "@effect/ui";
import { Deferred, Effect } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { GetAddresses } from "../../src/app/queries/GetAddresses.ts";
import { GetViewer } from "../../src/app/queries/GetViewer.ts";
import { person, signedIn } from "./fixtures.ts";

const client = (respond: (path: string) => Effect.Effect<Response>) =>
  HttpClient.make((request, url) =>
    Effect.map(respond(url.pathname), (response) =>
      HttpClientResponse.fromWeb(request, response),
    ),
  ).pipe(
    HttpClient.mapRequest(HttpClientRequest.prependUrl("https://web.test")),
  );

it.effect("asks only who is looking when there is no session", () => {
  const paths: string[] = [];
  const api = client((path) => {
    paths.push(path);
    return Effect.succeed(
      Response.json(
        { _tag: "Unauthorized", message: "Sign in" },
        { status: 401 },
      ),
    );
  });
  return Effect.gen(function* () {
    expect((yield* GetViewer.get({}))._tag).toBe("SignedOut");
    expect(paths).toEqual(["/v1/whoami"]);
  }).pipe(
    Effect.provide([GetViewer.layer, Query.layer()]),
    Effect.provideService(HttpClient.HttpClient, api),
  );
});

it.effect(
  "reads addresses alongside the session and shares the read with the environment",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      let reads = 0;
      const api = client((path) => {
        switch (path) {
          case "/v1/whoami":
            return Effect.succeed(
              Response.json({ _tag: "SignedInUser", userId: person.id }),
            );
          case "/api/auth/get-session":
            return Deferred.await(started).pipe(
              Effect.as(Response.json({ user: person })),
            );
          case "/v1/addresses":
            reads++;
            return Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(Response.json({ ingest: "https://in.test" })),
            );
          default:
            return Effect.die(new Error("Unexpected dashboard read"));
        }
      });
      yield* Effect.gen(function* () {
        // The session waits for the address read to start, while the
        // address response is held until the viewer is ready.
        expect(yield* GetViewer.get({})).toEqual(signedIn);
        yield* Deferred.succeed(release, undefined);
        expect((yield* GetAddresses.get({})).ingest).toBe("https://in.test");
        expect(reads).toBe(1);
      }).pipe(
        Effect.provide([GetViewer.layer, GetAddresses.layer, Query.layer()]),
        Effect.provideService(HttpClient.HttpClient, api),
      );
    }),
);
