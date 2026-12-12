/**
 * The provider's side of Acme: sends a webhook to an address it is given,
 * and reports what was sent and how the other side answered.
 *
 * The answer is reported as it came, whatever its status. A send that got no
 * answer at all is reported too, as an error, so a caller sees the same thing
 * a provider would.
 */
import { Effect, Schedule, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpMethod,
} from "effect/http";
import type { Webhook } from "./Providers.ts";
import type { Answer, Emit, Emitted } from "./Wire.ts";

const encoder = new TextEncoder();

/** Why a webhook could not be built from what was asked. */
export class EmitRefused extends Schema.TaggedError<EmitRefused>()(
  "EmitRefused",
  { message: Schema.String },
) {}

/** The webhook a plain `POST /emit` describes. */
export const webhookOf = (emit: Emit): Effect.Effect<Webhook, EmitRefused> =>
  Effect.gen(function* () {
    const given = [emit.json, emit.text, emit.base64, emit.size].filter(
      (part) => part !== undefined,
    );
    if (given.length > 1) {
      return yield* Effect.fail(
        new EmitRefused({
          message: "Give at most one of json, text, base64 and size.",
        }),
      );
    }
    // Header names are case-insensitive: keep one spelling of each.
    const headers: Record<string, string> = Object.fromEntries(
      Object.entries(emit.headers ?? {}).map(([name, value]) => [
        name.toLowerCase(),
        value,
      ]),
    );
    const contentType = (type: string) => {
      headers["content-type"] ??= type;
    };
    if (emit.json !== undefined) {
      contentType("application/json");
      return { headers, body: encoder.encode(JSON.stringify(emit.json)) };
    }
    if (emit.text !== undefined) {
      contentType("text/plain; charset=utf-8");
      return { headers, body: encoder.encode(emit.text) };
    }
    if (emit.base64 !== undefined) {
      contentType("application/octet-stream");
      return {
        headers,
        body: new Uint8Array(Buffer.from(emit.base64, "base64")),
      };
    }
    if (emit.size !== undefined) {
      contentType("text/plain; charset=utf-8");
      return { headers, body: new Uint8Array(emit.size).fill(0x61) };
    }
    return { headers, body: new Uint8Array() };
  });

const sendOnce = (method: string, url: string, webhook: Webhook) =>
  HttpClient.execute(
    HttpClientRequest.make(method.toUpperCase() as HttpMethod.HttpMethod)(
      url,
    ).pipe(
      HttpClientRequest.setHeaders(webhook.headers),
      method === "GET" || method === "HEAD"
        ? (request) => request
        : HttpClientRequest.bodyUint8Array(
            webhook.body,
            webhook.headers["content-type"] ?? "application/octet-stream",
          ),
    ),
  ).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.text, (body): Answer => ({
        status: response.status,
        headers: response.headers,
        body,
      })),
    ),
    Effect.catch((error) => Effect.succeed<Answer>({ error: error.message })),
    // Bun can reuse a socket just as local ingest closes it after 15s idle.
    // Start fresh because retrying a reset POST could store it twice.
    Effect.provideService(FetchHttpClient.RequestInit, { keepalive: false }),
    // A provider sends no trace headers of Acme's: what arrives is only what
    // the webhook carries.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  );

/**
 * Sends once, and again while the answer is 503, up to five times, as
 * Stripe and GitHub send again a webhook that was not acknowledged.
 * Durablehooks answers 503 for a webhook it could not store.
 */
const sendUntilStored = (
  method: string,
  url: string,
  webhook: Webhook,
  resent: { count: number },
) =>
  sendOnce(method, url, webhook).pipe(
    Effect.repeat({
      while: (answer) => {
        const again = "status" in answer && answer.status === 503;
        if (again) resent.count += 1;
        return again;
      },
      times: 5,
      schedule: Schedule.spaced("100 millis"),
    }),
  );

/** Sends one webhook `count` times, `concurrency` at once. */
export const send = Effect.fn("Emit.send")(function* (options: {
  readonly to: string;
  readonly method: string;
  readonly webhook: Webhook;
  readonly count: number;
  readonly concurrency: number;
}) {
  const resent = { count: 0 };
  const answers = yield* Effect.forEach(
    Array.from({ length: Math.max(1, options.count) }),
    () => sendUntilStored(options.method, options.to, options.webhook, resent),
    { concurrency: Math.max(1, options.concurrency) },
  );
  const emitted: Emitted = {
    sent: {
      method: options.method,
      url: options.to,
      headers: { ...options.webhook.headers },
      bodyBase64: Buffer.from(options.webhook.body).toString("base64"),
    },
    answers,
    resent: resent.count,
  };
  return emitted;
});
