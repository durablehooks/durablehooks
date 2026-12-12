/**
 * Give both browser clients the origin serving their page. Keeping this at
 * the edge lets the same queries run over a Worker binding or a test client.
 */
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

export const layer = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    HttpClient.mapRequest(
      client,
      HttpClientRequest.prependUrl(globalThis.location.origin),
    ),
  ),
).pipe(Layer.provide(FetchHttpClient.layer));
