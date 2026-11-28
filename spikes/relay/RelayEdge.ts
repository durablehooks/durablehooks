/**
 * The spike's edge Worker: it stands in for both the API Worker (the upgrade,
 * `presence`, `stats`) and ingest (`POST /in/<name>`). It binds to the relay
 * object in another Worker with `RelayObject.from(RelayHost)`, the shape
 * `IngestWorker` uses for the environment object.
 *
 * The upgrade route checks the bearer token before the object is called, so
 * a refused caller never wakes one, and passes who it let in to the object
 * in a header it sets itself (overwriting any the caller sent). With a token
 * of `forbidden` it answers 403 instead of 401, so the spike can see whether
 * a client can tell the two apart.
 *
 * `/admin/...` routes exist only so `run.ts` can make the object close a
 * socket, set an alarm, or keep a value in memory.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import { Config, Effect, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { RelayHost } from "./RelayHost.ts";
import { principalHeader, RelayObject } from "./RelayObject.ts";

/** The one credential the spike accepts. */
export const spikeToken = "spike-token";

/** The port this Worker is served on locally. `run.ts` picks a free one. */
const devPort = Config.Number("RELAY_SPIKE_EDGE_PORT").pipe(
  Config.withDefault(4790),
);

const route = (pathname: string) => {
  const [, first, name, action] = pathname.split("/");
  return { first, name, action };
};

const decodeInt = Schema.decodeUnknownOption(Schema.NumberFromString);

const json = (body: unknown, status = 200) =>
  HttpServerResponse.json(body, { status });

export default class RelayEdge extends Cloudflare.Worker<RelayEdge>()(
  "RelayEdge",
  { main: import.meta.url, dev: { port: devPort } },
  Effect.gen(function* () {
    const relays = yield* RelayObject.from(RelayHost);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const url = new URL(request.url, "http://edge");
        const { first, name, action } = route(url.pathname);
        if (name === undefined || name === "") {
          return yield* json({ ready: true });
        }
        const relay = relays.getByName(name);

        if (first === "relay" && request.method === "GET") {
          const authorization = request.headers["authorization"];
          if (authorization === "Bearer forbidden") {
            return yield* json({ error: "Not your environment" }, 403);
          }
          if (authorization !== `Bearer ${spikeToken}`) {
            return yield* json({ error: "Sign in first" }, 401);
          }
          return yield* relay.fetch(
            request.modify({
              headers: {
                ...request.headers,
                [principalHeader]: "spike-user",
              },
            }),
          );
        }

        if (first === "in" && request.method === "POST") {
          const to = url.searchParams.get("to");
          if (to === null)
            return yield* json({ error: "?to= is required" }, 400);
          const body = new Uint8Array(yield* request.arrayBuffer);
          const headers: Record<string, string> = {};
          for (const [key, value] of Object.entries(request.headers)) {
            if (key.startsWith("x-") || key === "content-type") {
              headers[key] = value;
            }
          }
          const received = yield* relay.receive({
            url: to,
            method: "POST",
            headers,
            body,
          });
          return yield* json(received);
        }

        if (first === "presence") return yield* json(yield* relay.presence());
        if (first === "stats") return yield* json(yield* relay.stats());

        if (first === "admin" && request.method === "POST") {
          const number = (key: string, fallback: number) =>
            Option.getOrElse(
              decodeInt(url.searchParams.get(key) ?? ""),
              () => fallback,
            );
          switch (action) {
            case "close":
              return yield* json({
                closed: yield* relay.closeListeners(
                  number("code", 1000),
                  url.searchParams.get("reason") ?? "",
                ),
              });
            case "alarm":
              return yield* json({
                at: yield* relay.alarmIn(number("ms", 1000)),
              });
            case "remember":
              return yield* json({
                boots: yield* relay.remember(
                  url.searchParams.get("marker") ?? "",
                ),
              });
            case "autoresponse":
              return yield* json({
                enabled: yield* relay.setAutoResponse(
                  url.searchParams.get("on") !== "false",
                ),
              });
          }
        }
        return yield* json({ error: "Not a spike route" }, 404);
      }).pipe(
        Effect.catch((error) =>
          json(
            { error: "The object could not be reached", cause: String(error) },
            503,
          ),
        ),
      ),
    };
  }),
) {}
