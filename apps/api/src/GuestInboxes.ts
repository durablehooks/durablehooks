/** The reader token never enters the directory or object. Its digest is the
 * write address. Knowing that address grants no read or renewal authority. */
import type * as EnvironmentClient from "@durablehooks/environment/EnvironmentClient";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as Trial from "@durablehooks/api/Sandbox";
import type { SandboxRpc } from "@durablehooks/environment/Sandbox";
import { Access } from "@durablehooks/tenancy/application/Access";
import * as Principals from "./Principals.ts";
import {
  path,
  pairPath,
  Pair,
  Reader,
  type Inbox,
  claimPath,
  Claim,
} from "@durablehooks/api/GuestInbox";
import type { GuestRpc } from "@durablehooks/environment/GuestInbox";
import { ClientLimits } from "@durablehooks/tenancy/application/ClientLimits";
import { Clock, DateTime, Duration, Effect, Option, Schema } from "effect";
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
  environment: (id: EnvironmentId) => EnvironmentClient.Client,
) => {
  const urlOf = (address: string) =>
    Option.getOrElse(origin, () => "") + "/try/" + address;
  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      const limits = yield* ClientLimits;
      const principal = yield* Principals.make(principals);
      const access = yield* Access;
      // A fresh key seals exactly one reader. Only the terminal receives the
      // key, and only the digest and ciphertext reach object storage.
      yield* router.add(
        "POST",
        pairPath,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const reader = Option.flatMap(
            bearerToken(request.headers["authorization"]),
            Schema.decodeUnknownOption(Reader),
          );
          const keyFor = (code: string) =>
            Effect.promise(async () =>
              crypto.subtle.importKey(
                "raw",
                await crypto.subtle.digest(
                  "SHA-256",
                  new TextEncoder().encode("pair:" + code),
                ),
                "AES-GCM",
                false,
                ["encrypt", "decrypt"],
              ),
            );
          // Keys are random and single-use, with a separate IV per encryption.
          if (Option.isSome(reader)) {
            const address = yield* addressOf(reader.value);
            const code =
              address +
              "." +
              Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
            const iv = crypto.getRandomValues(new Uint8Array(12));
            const key = yield* keyFor(code);
            const ciphertext = yield* Effect.promise(() =>
              crypto.subtle.encrypt(
                { name: "AES-GCM", iv },
                key,
                new TextEncoder().encode(reader.value),
              ),
            );
            const sealed = Base64Url.encode(
              new Uint8Array([...iv, ...new Uint8Array(ciphertext)]),
            );
            if (!(yield* lookup(address).pair(yield* addressOf(code), sealed)))
              return empty(404);
            return yield* HttpServerResponse.json({ code }, { headers });
          }
          const data = yield* HttpServerRequest.schemaBodyJson(Pair).pipe(
            Effect.option,
          );
          if (Option.isNone(data)) return empty(400);
          const code = data.value.code;
          const address = code.slice(0, 43);
          const sealed = yield* lookup(address).redeem(yield* addressOf(code));
          if (!sealed) return empty(404);
          const bytes = yield* Effect.fromResult(Base64Url.decode(sealed));
          const key = yield* keyFor(code);
          const raw = yield* Effect.promise(() =>
            crypto.subtle.decrypt(
              { name: "AES-GCM", iv: bytes.slice(0, 12) },
              key,
              bytes.slice(12),
            ),
          );
          const token = new TextDecoder().decode(raw);
          if ((yield* addressOf(token)) !== address) return empty(404);
          return yield* HttpServerResponse.json({ reader: token }, { headers });
        }).pipe(Effect.catch(() => Effect.succeed(empty(503)))),
      );
      yield* router.add(
        "POST",
        Trial.path,
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const action = Schema.decodeUnknownOption(Trial.Action)(
            request.headers["x-sandbox-action"],
          );
          const revision = Schema.decodeUnknownOption(Schema.NumberFromString)(
            request.headers["x-sandbox-revision"],
          );
          if (Option.isNone(action) || Option.isNone(revision))
            return empty(400);
          const config =
            request.headers["x-workspace-config"] === "1"
              ? yield* HttpServerRequest.schemaBodyJson(Trial.Config).pipe(
                  Effect.option,
                )
              : undefined;
          if (config && Option.isNone(config)) return empty(400);
          const input = config ? config.value : undefined;
          const target = request.headers["x-workspace-environment"];
          const result = yield* Effect.gen(function* () {
            if (target !== undefined) {
              const parsed = Schema.decodeUnknownOption(EnvironmentId)(target);
              if (
                !principals.signIn ||
                Option.isNone(parsed) ||
                Option.isNone(web) ||
                request.headers["origin"] !== web.value
              )
                return 403;
              const id = parsed.value;
              yield* access.toManageEnvironment(yield* principal, id);
              const client = environment(id);
              const saved = yield* client.workspace();
              if (!saved) return 404;
              const hour = 3600000;
              const expires =
                (Math.floor((yield* Clock.currentTimeMillis) / hour) + 1) *
                hour;
              const state = yield* sandbox(
                "workspace-" + id + "-" + expires,
              ).run(expires, action.value, revision.value, input, saved);
              if (typeof state === "number") return state;
              if (action.value !== "status")
                yield* client.workspace({
                  ...saved,
                  config: state.config,
                  protected: state.protected,
                  sendDraft: saved.sendDraft || action.value === "send",
                });
              return { ...state, url: urlOf(saved.address) };
            }
            const reader = Option.flatMap(
              bearerToken(request.headers["authorization"]),
              Schema.decodeUnknownOption(Reader),
            );
            if (Option.isNone(reader)) return 404;
            const id = yield* addressOf(reader.value);
            const expires = yield* lookup(id).activeUntil();
            if (expires === null) return 404;
            return yield* sandbox(id).run(
              expires,
              action.value,
              revision.value,
              input,
            );
          });
          if (typeof result === "number") return empty(result);
          return yield* HttpServerResponse.json(
            { ...result, next: Trial.next(result) },
            { headers },
          );
        }).pipe(
          Effect.catchTag("Unauthorized", () => Effect.succeed(empty(401))),
          Effect.catchTag("Forbidden", () => Effect.succeed(empty(403))),
          Effect.catch(() => Effect.succeed(empty(503))),
        ),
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
          const guest = lookup(id);
          const revision = input.value.revision;
          if (revision === undefined)
            return empty((yield* guest.claim(environmentId)) ? 204 : 404);
          const client = environment(environmentId);
          const existing = yield* client.workspace();
          if (existing && existing.address !== id) return empty(409);
          const expires = yield* guest.activeUntil();
          if (expires !== null) {
            const state = yield* sandbox(id).run(expires, "status", 0);
            if (typeof state === "number" || state.revision !== revision)
              return empty(409);
            if (
              !(yield* guest.claim(environmentId, {
                address: input.value.address,
                config: state.config,
                protected: state.protected,
                sendDraft: state.attempts.some((a) => a.app === "Subscriber"),
              }))
            )
              return empty(409);
          }
          const pending = yield* guest.pending(environmentId);
          if (!pending) return empty(existing?.address === id ? 204 : 404);
          return empty((yield* client.workspace(pending, true)) ? 204 : 409);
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
