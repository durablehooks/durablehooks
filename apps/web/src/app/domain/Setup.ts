/**
 * The rules of **Get started** (`pages/setup/SetupPage.ts`), the screen
 * that takes a new environment to its first delivered webhook: which steps
 * it has and which is done, the one to work on now, the name a destination
 * is given, whether a request is replayed once its source is connected, and
 * what each step says once it is done.
 *
 * Nothing here is stored: every step's state is read off what the
 * environment holds (a request, routing, a delivery, who is listening), so
 * the screen ticks as the watcher reads them again, and a reload says the
 * same. Pure, so every case is a row in a table of tests.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import type { DateTime } from "effect";
import { Schema } from "effect";
import * as Format from "#lib/format";
import * as Curl from "./Curl.ts";
import * as DeliveryState from "./DeliveryState.ts";

// Sending the first webhook.

/** How the first webhook is sent: a command, a test event, a provider. */
export const Way = Schema.Literals(["curl", "test", "provider"]);
export type Way = typeof Way.Type;

/** The choices of `Way`, as the segmented control names them. */
export const ways: ReadonlyArray<{
  readonly way: Way;
  readonly label: string;
}> = [
  { way: "curl", label: "curl" },
  { way: "test", label: "Test event" },
  { way: "provider", label: "Provider" },
];

/** The source a webhook from the command or a test event names. */
export const firstSource = "hello";

/** What the command sends: a JSON body whose `type` names its event. */
const firstBody = '{"type":"hello.sent"}';

/** The command that posts the first webhook to `<ingest>/hello`. */
export const curlCommand = (ingest: string): string =>
  Curl.command(`${ingest}/${firstSource}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: new TextEncoder().encode(firstBody),
  });

/** A provider the chooser offers: its preset, by the registry's order. */
export interface Provider {
  readonly name: Presets.PresetName;
  readonly title: string;
  /** Where at the provider its address goes, if one place says it. */
  readonly addressAt: string | null;
}

/** Every preset of the registry, as the chooser lists them. */
export const providers: ReadonlyArray<Provider> = Presets.presetNames.map(
  (name) => {
    const preset = Presets.presetOf(name);
    return {
      name,
      title: preset.title,
      addressAt: preset.addressAt ?? null,
    };
  },
);

/** Only a known choice can determine how an endpoint verifies. */
export const providerOf = (name: string | undefined): Provider | undefined =>
  providers.find((each) => each.name === name);

/** A source that already belongs to routing keeps its own check. */
export const verificationFor = (
  routing: AppliedRouting | undefined,
  source: string | null,
): Presets.PresetName | "choose" | undefined => {
  if (source === null) return "choose";
  const definition = routing?.definition;
  if (
    Object.hasOwn(definition?.sources ?? {}, source) ||
    definition?.connections.some((route) => route.source === source)
  )
    return undefined;
  return providerOf(source)?.name ?? "choose";
};

// The steps.

/** A step, by what it is about: stable, for a key, the Model and a test. */
export const StepId = Schema.Literals(["send", "connect", "listen", "deliver"]);
export type StepId = typeof StepId.Type;

/** What the environment holds, as far as setting it up is concerned. */
export interface Facts {
  /** Any request ever received, a test event's included. */
  readonly received: boolean;
  /**
   * Routing sends the newest request's source somewhere (`connectionOf`):
   * a webhook from a source not yet connected has the step to do again.
   */
  readonly connected: boolean;
  /**
   * Whether a machine must listen: `null` where none is called for, else
   * whether one is online now.
   */
  readonly listening: boolean | null;
  /** Any delivery ever delivered. */
  readonly delivered: boolean;
}

export interface Step {
  readonly id: StepId;
  readonly title: string;
  readonly done: boolean;
}

/** The steps, in order, each with whether it is done. */
export const steps = (facts: Facts): ReadonlyArray<Step> => [
  { id: "send", title: "Send a webhook", done: facts.received },
  { id: "connect", title: "Send it to your app", done: facts.connected },
  ...(facts.listening === null
    ? []
    : [
        {
          id: "listen" as const,
          title: "Start listening",
          done: facts.listening,
        },
      ]),
  { id: "deliver", title: "See it delivered", done: facts.delivered },
];

/** The step to work on now: the first not done, or none once all are. */
export const current = (all: ReadonlyArray<Step>): StepId | undefined =>
  all.find((step) => !step.done)?.id;

/**
 * Whether a step shows its control: the one to work on now, or a done one
 * the person opened again (`Send another`, `Add destination`).
 */
export const isOpen = (
  step: Step,
  now: StepId | undefined,
  reopened: StepId | null,
): boolean => step.id === now || (step.done && step.id === reopened);

/**
 * Whether a machine is called for, and whether one is online: on a
 * member's own local environment on a hosted stack always (its
 * destinations are added `via: "listen"`); with sign-in off only once
 * routing sends something through one, since there the dispatcher reaches
 * `localhost` itself; on any other environment never.
 */
export const listeningOf = (input: {
  /** `own` when this is the person's local environment, else `other`. */
  readonly whose: "own" | "other";
  readonly signIn: boolean;
  readonly routing: AppliedRouting | undefined;
  readonly online: boolean;
}): boolean | null => {
  if (input.whose !== "own") {
    return null;
  }
  if (input.signIn) {
    return input.online;
  }
  const through =
    input.routing === undefined
      ? []
      : Object.values(input.routing.definition.destinations).filter(
          (destination) => destination.via === "listen",
        );
  return through.length > 0 ? input.online : null;
};

// Connecting.

/**
 * How a destination added from the dashboard is sent: through a machine
 * (`listen`) on a member's own local environment on a hosted stack, which
 * the cloud cannot reach; otherwise as usual (`null`), with sign-in off
 * too, where the dispatcher reaches `localhost` itself. `local` is the
 * person's own local environment, as the screens are given it, or `null`.
 */
export const viaOf = (
  local: { readonly signIn: boolean } | null,
): "listen" | null => (local !== null && local.signIn ? "listen" : null);

/** What a destination is first called, and after it `app-2`, `app-3`. */
export const destinationBase = "app";

/**
 * The name the destination given `url` is connected as: one routing has
 * at that URL already, so connecting twice adds nothing; otherwise `app`,
 * or the first of `app-2`, `app-3`… routing does not use.
 */
export const destinationName = (
  destinations: ReadonlyArray<{ readonly name: string; readonly url: string }>,
  url: string,
): string => {
  const same = destinations.find((each) => each.url === url.trim());
  if (same !== undefined) {
    return same.name;
  }
  const taken = new Set(destinations.map((each) => each.name));
  if (!taken.has(destinationBase)) {
    return destinationBase;
  }
  for (let n = 2; ; n++) {
    const name = `${destinationBase}-${n}`;
    if (!taken.has(name)) {
      return name;
    }
  }
};

/** Routing's destinations as a list of names and URLs. */
export const destinationsOf = (
  routing: AppliedRouting | undefined,
): ReadonlyArray<{ readonly name: string; readonly url: string }> =>
  routing === undefined
    ? []
    : Object.entries(routing.definition.destinations).map(
        ([name, destination]) => ({ name, url: destination.url }),
      );

/**
 * Whether the newest request is replayed once `source` is connected, so its
 * delivery to the new destination appears without sending again: only a
 * request of that source, only one with no delivery yet (a replay sends
 * every delivery of a request again, so one that has any is left alone),
 * and never a held one, which a replay would deliver round its check.
 * `latest` is the newest delivery: a request received after it has none.
 */
export const replayAfterConnect = (input: {
  readonly source: string;
  readonly newest:
    | {
        readonly id: string;
        readonly source: string | null;
        readonly held: boolean;
      }
    | undefined;
  readonly latest: { readonly requestId: string } | undefined;
}): boolean =>
  input.newest !== undefined &&
  input.newest.source === input.source &&
  !input.newest.held &&
  input.latest?.requestId !== input.newest.id;

/**
 * Where `source` is connected now, `hello → app`: its first connection.
 * With no source to go by (nothing received yet, or a request whose path
 * named none), routing's first connection.
 */
export const connectionOf = (
  routing: AppliedRouting | undefined,
  source: string | null,
):
  | {
      readonly source: string;
      readonly destination: string;
      readonly url: string;
    }
  | undefined => {
  if (routing === undefined) {
    return undefined;
  }
  const { connections, destinations } = routing.definition;
  const connection =
    source === null
      ? connections[0]
      : connections.find((each) => each.source === source);
  if (connection === undefined) {
    return undefined;
  }
  return {
    source: connection.source,
    destination: connection.destination,
    url: destinations[connection.destination]?.url ?? "",
  };
};

// What a done step says.

/** A request as its row names it: its event type, or its method and path. */
export const requestTitle = (request: {
  readonly eventType: string | null;
  readonly method: string;
  readonly path: string;
}): string => request.eventType ?? `${request.method} ${request.path}`;

/**
 * What a delivery last came to, in the timeline's words: `200 OK · 84 ms`,
 * `503 Service Unavailable · Retrying, next attempt in 4 min`, `Timed out
 * · Failed`, or `Pending` before any attempt.
 */
export const answerLine = (
  delivery: Pick<
    Delivery,
    | "status"
    | "attemptCount"
    | "readyAt"
    | "lastOutcome"
    | "lastDurationMillis"
    | "responseStatus"
  >,
  now: DateTime.Utc,
): string => {
  const state = DeliveryState.of(delivery, now);
  const answered =
    delivery.lastOutcome === null
      ? null
      : delivery.lastOutcome === "Responded"
        ? [
            String(delivery.responseStatus ?? ""),
            Format.reason(delivery.responseStatus ?? 0),
          ]
            .filter(Boolean)
            .join(" ")
        : delivery.lastOutcome === "TimedOut"
          ? "Timed out"
          : "Could not connect";
  if (answered === null) {
    return DeliveryState.headline(state);
  }
  switch (state._tag) {
    case "Delivered":
      return delivery.lastDurationMillis === null
        ? answered
        : `${answered} · ${Format.duration(delivery.lastDurationMillis)}`;
    case "Retrying":
      return `${answered} · Retrying, ${DeliveryState.nextAttempt(now, state.nextAttemptAt)}`;
    default:
      return `${answered} · ${DeliveryState.headline(state)}`;
  }
};

/** The tone of a delivery's dot: delivered, failed, or waiting. */
export const answerTone = (
  delivery: Pick<Delivery, "status">,
): "success" | "destructive" | "warning" | "none" =>
  delivery.status === "delivered"
    ? "success"
    : delivery.status === "failed"
      ? "destructive"
      : delivery.status === "cancelled"
        ? "none"
        : "warning";
