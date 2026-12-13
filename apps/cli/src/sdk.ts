/** Server-side entry point. Keep the CLI, Node builtins and credentials store out of edge bundles. */
import { Schema } from "effect";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Publication } from "@durablehooks/routing/domain/Publication";
import { Subscription } from "@durablehooks/routing/domain/RoutingDefinition";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { DestinationName } from "@durablehooks/routing/domain/Names";

export type EventOf<Events> = {
  [K in keyof Events & string]: { id: string; type: K; data: Events[K] };
}[keyof Events & string];

export interface Receipt {
  readonly id: string;
  readonly duplicate: boolean;
  readonly deliveries: readonly string[];
}
export interface Subscriber {
  readonly destination: string;
  readonly version: number;
}
export interface Client<Events> {
  publish(
    event: EventOf<Events> & { recipient: string },
    signal?: AbortSignal,
  ): Promise<Receipt>;
  subscribe(
    input: {
      recipient: string;
      endpoint?: string;
      url: string;
      events: readonly (keyof Events & string)[];
    },
    signal?: AbortSignal,
  ): Promise<Subscriber>;
}

export class DurablehooksError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.name = "DurablehooksError";
    this.code = code;
    this.status = status;
  }
}

const messages = {
  EventConflict:
    "This ID is already in use. Retry with the original data or choose a new event ID.",
  EnvironmentPaused: "Resume the environment before publishing.",
  AllowanceReached: "Wait for capacity and retry with the same event ID.",
  HeldNotKept: "Check environment capacity before retrying.",
  PayloadTooLarge: "Reduce the event payload.",
  InvalidDestination: "Check the subscriber URL and destination policy.",
  DestinationExists:
    "This endpoint already exists. Inspect routing before changing it.",
  Unauthorized: "Check the API key.",
  Forbidden: "Check access to this environment.",
} as const;
const failure = Schema.Struct({ _tag: Schema.String });
const receipt = Schema.Struct({
  id: RequestId,
  duplicate: Schema.Boolean,
  deliveries: Schema.Array(DeliveryId),
});
const subscriber = Schema.Struct({
  destination: DestinationName,
  version: Schema.Int,
});

/** A publish has no implicit retries. Persist the input before sending it. */
export function createClient<Events = Record<string, unknown>>(options: {
  apiKey: string;
  environmentId: string;
  baseUrl?: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}): Client<Events> {
  const base = options.baseUrl ?? "https://api.durablehooks.com";
  const origin = URL.canParse(base) ? new URL(base) : undefined;
  if (
    !origin ||
    origin.username ||
    origin.password ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    !(
      origin.protocol === "https:" ||
      (origin.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
    ) ||
    !Schema.is(EnvironmentId)(options.environmentId) ||
    !options.apiKey?.trim()
  )
    throw new DurablehooksError(
      "InvalidConfig",
      "Provide an API key, environment ID and HTTPS API origin (HTTP allowed on loopback).",
    );
  const prefix =
    origin.origin + "/v1/environments/" + options.environmentId + "/";
  const post = async <A>(
    path: string,
    body: string,
    schema: Schema.Schema<A>,
    signal?: AbortSignal,
  ) => {
    let response: Response;
    try {
      const send = options.fetch ?? globalThis.fetch.bind(globalThis);
      response = await send(prefix + path, {
        method: "POST",
        redirect: "error",
        credentials: "omit",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer " + options.apiKey,
        },
        body,
        ...(signal ? { signal } : {}),
      });
    } catch {
      if (signal?.aborted) throw signal.reason;
      throw new DurablehooksError(
        "TransportError",
        "Outcome unknown. Retry the same event ID or inspect subscriptions before retrying.",
      );
    }
    const value: unknown = await response.json().catch(() => {
      if (signal?.aborted) throw signal.reason;
      return null;
    });
    if (!response.ok) {
      const tag = Schema.is(failure)(value) ? value._tag : "";
      if (Object.hasOwn(messages, tag))
        throw new DurablehooksError(
          tag,
          messages[tag as keyof typeof messages],
          response.status,
        );
      throw new DurablehooksError(
        "HttpError",
        "HTTP " +
          response.status +
          ". Check the target, credentials and request.",
        response.status,
      );
    }
    if (!Schema.is(schema)(value))
      throw new DurablehooksError(
        "InvalidResponse",
        "Unexpected receipt. Check the API version and confirm the outcome.",
        response.status,
      );
    return value;
  };
  return {
    async publish({ recipient, type, id, data }, signal) {
      const input = { recipient, type, id, data };
      if (!Schema.is(Publication)(input))
        throw new DurablehooksError(
          "InvalidEvent",
          "Check recipient, type, id and JSON data.",
        );
      return post("events", JSON.stringify(input), receipt, signal);
    },
    async subscribe({ recipient, endpoint = "main", url, events }, signal) {
      const input = { recipient, endpoint, url, events };
      if (!Schema.is(Subscription)(input))
        throw new DurablehooksError(
          "InvalidSubscription",
          "Check recipient, endpoint, URL and event names.",
        );
      return post("subscriptions", JSON.stringify(input), subscriber, signal);
    },
  };
}

/** Verify original bytes before parsing. Return the signed delivery ID for deduplication. */
export async function verifyWebhook(input: {
  headers: Headers;
  body: Uint8Array | string;
  secret: string;
  now?: Date;
}): Promise<string> {
  const { headers, body, secret } = input;
  const id = headers.get("webhook-id");
  const timestamp = headers.get("webhook-timestamp");
  const rejected = () =>
    new DurablehooksError(
      "InvalidSignature",
      "Check the raw request body, destination secret and clock.",
    );
  const now = (input.now ?? new Date()).getTime() / 1000;
  if (
    !id ||
    !timestamp ||
    !/^\d{1,12}$/.test(timestamp) ||
    !Number.isFinite(now) ||
    Math.abs(Math.floor(now) - Number(timestamp)) > 300
  )
    throw rejected();
  const decode = (s: string) =>
    Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  if (!secret?.startsWith("whsec_")) throw rejected();
  const encoder = new TextEncoder();
  const head = encoder.encode(id + "." + timestamp + ".");
  const bytes = typeof body === "string" ? encoder.encode(body) : body;
  const content = new Uint8Array(head.length + bytes.length);
  content.set(head);
  content.set(bytes, head.length);
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "raw",
      decode(secret.slice(6)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
  } catch {
    throw rejected();
  }
  for (const part of (headers.get("webhook-signature") ?? "").split(" ")) {
    if (!part.startsWith("v1,")) continue;
    try {
      if (
        await crypto.subtle.verify("HMAC", key, decode(part.slice(3)), content)
      )
        return id;
    } catch {
      continue;
    }
  }
  throw rejected();
}
