/** Each read has its own deadline. No customer request, URL or credential is forwarded. */
import { SignInMethods } from "@durablehooks/api/Api";
import { DateTime, Effect, Option, Schema } from "effect";
import { type HttpClient, HttpClientRequest } from "effect/http";
import type { Reply } from "./Site.ts";

export const probe = <E>(read: Effect.Effect<boolean, E>) =>
  read.pipe(
    Effect.timeout("3 seconds"),
    Effect.map((ok) => (ok ? "Responding" : "Check failed")),
    Effect.catchCause(() => Effect.succeed("Unknown")),
  );

export const check = Effect.fn("Status.check")(function* (
  page: Reply,
  api: HttpClient.HttpClient,
  ingest: Option.Option<string>,
) {
  const { etag: _etag, ...headers } = page.headers;
  const [management, receiver] = yield* Effect.all(
    [
      probe(
        api
          .execute(HttpClientRequest.get("/v1/sign-in"))
          .pipe(
            Effect.flatMap((response) =>
              response.status === 200
                ? response.json.pipe(
                    Effect.map(Schema.is(Schema.Struct(SignInMethods.fields))),
                  )
                : Effect.succeed(false),
            ),
          ),
      ),
      Option.isNone(ingest)
        ? Effect.succeed("Unknown")
        : probe(
            Effect.tryPromise(async (signal) => {
              const response = await fetch(
                ingest.value + "/.well-known/durablehooks-health",
                { redirect: "manual", signal },
              );
              return (
                response.status === 204 &&
                response.headers.get("x-durablehooks-ingest") === "ready"
              );
            }),
          ),
    ],
    { concurrency: "unbounded" },
  );
  const time =
    DateTime.formatIso(yield* DateTime.now)
      .slice(0, 16)
      .replace("T", " ") + " UTC";
  const headline =
    management === "Responding" && receiver === "Responding"
      ? "All monitored services responding"
      : management === "Check failed" || receiver === "Check failed"
        ? "A service check failed"
        : "Some checks are unavailable";
  return {
    ...page,
    headers: { ...headers, "cache-control": "no-store" },
    body:
      page.body
        ?.replace("Awaiting service checks", headline)
        .replace("Live checks · Unknown", "Checked " + time)
        .replace("Sign-in options · Unknown", "Sign-in options · " + management)
        .replace("Ingest worker · Unknown", "Ingest worker · " + receiver) ??
      null,
  };
});
