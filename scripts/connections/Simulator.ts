/**
 * Stand in for the two external servers at the HTTP boundary. Check what
 * Distilled actually sent. Sign with the key the server saw, independently
 * of the key the connector installed in Durablehooks.
 */
import { createHmac } from "node:crypto";
import { Effect, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import type { Subscription } from "./Provider.ts";

const created = "2026-12-10T00:00:00Z";
const polarKey = Buffer.alloc(32, 42);
const parse = <S extends Schema.Codec<unknown, unknown>>(schema: S) =>
  Schema.decodeUnknownOption(Schema.fromJsonString(schema));

interface Sender {
  readonly body: string;
  readonly headers: Record<string, string>;
}

export const simulate = (subscription: Subscription) => {
  const { url, event } = subscription;
  const common = { events: Schema.Tuple([Schema.Literal(event)]) };
  const polar = parse(
    Schema.Struct({
      ...common,
      url: Schema.Literal(url),
      format: Schema.Literal("raw"),
      api_version: Schema.Literal("2026-10"),
    }),
  );
  const github = parse(
    Schema.Struct({
      ...common,
      name: Schema.Literal("web"),
      active: Schema.Literal(true),
      config: Schema.Struct({
        url: Schema.Literal(url),
        content_type: Schema.Literal("json"),
        insecure_ssl: Schema.Literal("0"),
        secret: Schema.RedactedFromValue(Schema.NonEmptyString),
      }),
    }),
  );
  let send: ((seconds: number) => Sender) | undefined;
  const client = HttpClient.make((request, target) => {
    const reply = (body: unknown, status = 201) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(request, Response.json(body, { status })),
      );
    const headers = request.headers;
    if (request.method !== "POST" || request.body._tag !== "Uint8Array")
      return reply({}, 400);
    const json = new TextDecoder().decode(request.body.body);
    if (
      target.href === "https://sandbox-api.polar.sh/v1/webhooks/endpoints" &&
      headers.authorization === "Bearer demo-polar" &&
      headers["polar-version"] === "2026-10"
    ) {
      const decoded = polar(json);
      if (Option.isSome(decoded)) {
        const body = JSON.stringify({
          type: event,
          api_version: "2026-10",
          data: { id: "sub_demo" },
        });
        const id = "msg_demo";
        send = (seconds) => ({
          body,
          headers: {
            "webhook-id": id,
            "webhook-timestamp": String(seconds),
            "webhook-signature":
              "v1," +
              createHmac("sha256", polarKey)
                .update(`${id}.${seconds}.${body}`)
                .digest("base64"),
          },
        });
        return reply({
          ...decoded.value,
          id: "endpoint_demo",
          organization_id: "org_demo",
          external_id: null,
          created_at: created,
          modified_at: null,
          secret: "whsec_" + polarKey.toString("base64"),
          enabled: true,
          uses_standard_webhook_signature: true,
        });
      }
    }
    if (
      target.href === "https://api.github.com/repos/example/demo/hooks" &&
      headers.authorization === "Bearer demo-github" &&
      headers["x-github-api-version"] === "2022-11-28"
    ) {
      const decoded = github(json);
      if (Option.isSome(decoded)) {
        const { secret, ...config } = decoded.value.config;
        const body = JSON.stringify({
          repository: { full_name: "example/demo" },
        });
        send = () => ({
          body,
          headers: {
            "x-github-event": event,
            "x-hub-signature-256":
              "sha256=" +
              createHmac("sha256", Redacted.value(secret))
                .update(body)
                .digest("hex"),
          },
        });
        return reply({
          ...decoded.value,
          config,
          type: "Repository",
          id: 101,
          created_at: created,
          updated_at: created,
          url: target.href + "/101",
          test_url: target.href + "/101/tests",
          ping_url: target.href + "/101/pings",
          last_response: { code: null, status: null, message: null },
        });
      }
    }
    return reply({ message: "Unexpected provider request" }, 400);
  });
  return { client, sender: () => send };
};
