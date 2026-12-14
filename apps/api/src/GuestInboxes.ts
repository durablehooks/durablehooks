/** The reader token never enters the directory or object. Its digest is the
 * write address. Knowing that address grants no read or renewal authority. */
import * as Trial from "@durablehooks/api/Sandbox";
import type { SandboxRpc } from "@durablehooks/environment/Sandbox";
import { Access } from "@durablehooks/tenancy/application/Access";
import * as Principals from "./Principals.ts";
import {
  path,
  Reader,
  type Inbox,
  claimPath,
  Claim,
} from "@durablehooks/api/GuestInbox";
import type { GuestRpc } from "@durablehooks/environment/GuestInbox";
import { ClientLimits } from "@durablehooks/tenancy/application/ClientLimits";
import { DateTime, Duration, Effect, Option, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { clientAddress } from "./ClientAddress.ts";
import { bearerToken } from "./Principals.ts";

const addressOf = (key: string) =>
  Effect.promise(async () =>
    Base64Url.encode(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)),
      ),
    ),
  );

const headers = { "cache-control": "private, no-store" };
const empty = (status: number) => HttpServerResponse.empty({ status, headers });

export const layer = (
  lookup: (address: string) => GuestRpc,
  origin: Option.Option<string>,
  principals: Principals.Options,
  web: Option.Option<string>,
  sandbox: (id: string) => SandboxRpc,
) => {
  const urlOf = (address: string) =>
    Option.getOrElse(origin, () => "") + "/try/" + address;
  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      const limits = yield* ClientLimits;
      const principal = yield* Principals.make(principals);
      const access = yield* Access;
      yield* router.add(
        "POST",
        Trial.path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const reader = Option.flatMap(
            bearerToken(request.headers["authorization"]),
            Schema.decodeUnknownOption(Reader),
          );
          if (Option.isNone(reader)) return empty(404);
          const action = Schema.decodeUnknownOption(Trial.Action)(
            request.headers["x-sandbox-action"],
          );
          const revision = Schema.decodeUnknownOption(Schema.NumberFromString)(
            request.headers["x-sandbox-revision"],
          );
          if (Option.isNone(action) || Option.isNone(revision))
            return empty(400);
          const id = yield* addressOf(reader.value);
          const expires = yield* lookup(id).activeUntil();
          if (expires === null) return empty(404);
          const result = yield* sandbox(id).run(
            expires,
            action.value,
            revision.value,
          );
          if (typeof result === "number") return empty(result);
          return yield* HttpServerResponse.json(
            { ...result, next: Trial.next(result) },
            { headers },
          );
        }).pipe(Effect.catch(() => Effect.succeed(empty(503)))),
      );
      yield* router.add(
        "POST",
        claimPath,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (
            !principals.signIn ||
            // A CLI claim must be bearer-only. Browser cookie sessions
            // still require the configured web origin, even on a mixed request.
            !(
              (Option.isSome(web) && request.headers["origin"] === web.value) ||
              (request.headers["origin"] === undefined &&
                request.headers["cookie"] === undefined &&
                Option.isSome(bearerToken(request.headers["authorization"])))
            ) ||
            request.headers["x-durablehooks-inbox"] !== "claim"
          )
            return empty(403);
          const who = yield* principal;
          const input = yield* HttpServerRequest.schemaBodyJson(Claim).pipe(
            Effect.option,
          );
          if (Option.isNone(input)) return empty(400);
          const { environmentId, reader } = input.value;
          yield* access.toManageEnvironment(who, environmentId);
          const id = yield* addressOf(reader);
          // Reject a stale tab if the cookie changed since the offer was drawn.
          if (id !== input.value.address) return empty(409);
          return empty((yield* lookup(id).claim(environmentId)) ? 204 : 404);
        }).pipe(
          Effect.catchTag("Unauthorized", () => Effect.succeed(empty(401))),
          Effect.catchTag("Forbidden", () => Effect.succeed(empty(403))),
          Effect.catch(() => Effect.succeed(empty(503))),
        ),
      );
      yield* router.add(
        "POST",
        path,
        Effect.gen(function* () {
          if (Option.isNone(origin)) return empty(503);
          const request = yield* HttpServerRequest.HttpServerRequest;
          if (request.headers["x-durablehooks-inbox"] !== "create")
            return empty(403);
          const address = clientAddress(request.headers["cf-connecting-ip"]);

          if (
            Option.isSome(address) &&
            !(yield* limits.take(
              "guest:" + address.value,
              yield* DateTime.now,
              {
                window: Duration.hours(1),
                max: 10,
              },
            ))
          )
            return empty(429);
          const reader = Base64Url.encode(
            crypto.getRandomValues(new Uint8Array(32)),
          );
          const id = yield* addressOf(reader);
          const expires = yield* lookup(id).create();
          return yield* HttpServerResponse.json(
            { reader, expires, url: urlOf(id), requests: [] },
            { status: 201, headers },
          );
        }).pipe(Effect.catch(() => Effect.succeed(empty(503)))),
      );
      yield* router.add(
        "GET",
        path,
        Effect.gen(function* () {
          if (Option.isNone(origin)) return empty(503);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const reader = Option.flatMap(
            bearerToken(request.headers["authorization"]),
            Schema.decodeUnknownOption(Reader),
          );
          if (Option.isNone(reader)) return empty(404);
          const id = yield* addressOf(reader.value);
          const history = yield* lookup(id).inspect();
          if (!history) return empty(404);
          return yield* HttpServerResponse.json(
            { ...history, url: urlOf(id) } satisfies typeof Inbox.Type,
            { headers },
          );
        }).pipe(Effect.catch(() => Effect.succeed(empty(503)))),
      );
    }),
  );
};
