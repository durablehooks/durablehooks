/** Subscriber setup and publication share the outgoing history. Keep form
 * contents out of the model and redact URLs and JSON before dispatch. */
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Publication } from "@durablehooks/routing/domain/Publication";
import { Subscription } from "@durablehooks/routing/domain/RoutingDefinition";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Predicate, Redacted, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Card } from "#ui/card";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { TextLink } from "#ui/link";
import { field } from "../../domain/Form.ts";
import { DeliveriesTag, RoutingTag, unlessPushed } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";

const Draft = Schema.Struct({
  recipient: Schema.String,
  type: Schema.String,
  name: Schema.String,
  content: Schema.Redacted(Schema.String),
  publish: Schema.Boolean,
});
export const SendingMessage = UiSchema.TaggedEnum({
  Open: { publish: Schema.Boolean },
  Close: {},
  Unconfirmed: {},
  Submit: { draft: Draft },
  Failed: { message: Schema.String },
  Saved: { message: Schema.String, request: Schema.NullOr(RequestId) },
});
const decodeEvent = Schema.decodeUnknownEffect(
  Schema.Struct({
    ...Publication.fields,
    data: Schema.fromJsonString(Schema.Json),
  }),
);
const decodeSubscription = Schema.decodeUnknownEffect(Subscription);

export class SubmitSending extends Command.Service<SubmitSending>()(
  "requests/SubmitSending",
  {
    args: {
      environmentId: EnvironmentId,
      draft: Draft,
      pushed: Schema.Boolean,
    },
    success: SendingMessage,
    invalidates: ({ pushed, draft }) =>
      unlessPushed(pushed, [draft.publish ? DeliveriesTag : RoutingTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, draft }) =>
        Effect.gen(function* () {
          const { recipient, name, type, content, publish } = draft;
          const params = { environmentId };
          if (!publish) {
            const payload = yield* decodeSubscription({
              recipient,
              endpoint: name,
              url: Redacted.value(content),
              events: type.split(",").map((value) => value.trim()),
            });
            const { destination } = yield* api.routing.subscribe({
              params,
              payload,
            });
            return SendingMessage.Saved({
              message:
                destination +
                " is subscribed to " +
                payload.events.join(", ") +
                ".",
              request: null,
            });
          }
          const payload = yield* decodeEvent({
            recipient,
            id: name,
            type,
            data: Redacted.value(content),
          });
          const receipt = yield* api.requests.publish({ params, payload });
          return SendingMessage.Saved({
            message:
              (receipt.duplicate ? "Already published. " : "Event accepted. ") +
              (receipt.deliveries.length === 0
                ? "No matching subscribers. Check the recipient and event type, then use a new event ID."
                : "Open the event to check delivery and retry a failed endpoint."),
            request: receipt.id,
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              SendingMessage.Failed({
                message: Predicate.isTagged(error, "SchemaError")
                  ? draft.publish
                    ? "Check the recipient, event type, event ID and JSON data."
                    : "Use lowercase IDs, an HTTPS URL without credentials or query and comma-separated event types."
                  : Predicate.isTagged(error, "EventConflict")
                    ? "This ID already has different content. Use a new ID for a new event."
                    : Predicate.isTagged(error, "DestinationExists")
                      ? "This endpoint already exists. Choose another endpoint name."
                      : draft.publish
                        ? "Could not confirm publication. Check access and usage. Retry with the same ID and identical data."
                        : "Could not confirm subscription. Check access and the endpoint URL.",
              }),
            ),
          ),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const SendingNoDeps = Html.component({
  name: "Sending",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    environment: Schema.String,
    pushed: Schema.Boolean,
    subscribers: Schema.Array(
      Schema.Struct({
        destination: Schema.String,
        events: Schema.Array(Schema.String),
      }),
    ),
  }),
  model: Schema.Struct({
    mode: Schema.Literals(["closed", "subscribe", "publish"]),
    error: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
    request: Schema.NullOr(RequestId),
  }),
  message: SendingMessage,
  restore: false,
}).make({
  init: () => ({ mode: "closed", error: null, notice: null, request: null }),
  update: {
    Open: ($, { publish }) =>
      $.evolve({
        mode: publish ? "publish" : "subscribe",
        error: null,
        notice: null,
        request: null,
      }),
    Unconfirmed: ($) =>
      $.evolve({ error: "Confirm the destination before continuing." }),
    Close: ($) => $.evolve({ mode: "closed", error: null }),
    Submit: ($, { draft }) =>
      $.evolve({ error: null }).run(
        SubmitSending.make({
          draft,
          environmentId: $.props.environmentId,
          pushed: $.props.pushed,
        }),
      ),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Saved: ($, { message, request }) =>
      $.evolve({ mode: "closed", notice: message, request }),
  },
  view: (h, model) => {
    const { subscribers, environmentId, environment } = h.props;
    const publish = model.mode === "publish";
    const busy = h.isRunning(SubmitSending);
    const input = (
      name: string,
      label: string,
      placeholder: string,
      initial = "",
    ) =>
      Label(h).children(
        label,
        h.input
          .class(inputVariants())
          .attrs({
            name,
            placeholder,
            required: "",
            autocomplete: "off",
            type: name === "url" ? "url" : "text",
          })
          .prop("defaultValue", initial),
      );
    const hasSubscribers = subscribers.length > 0;
    return Card(h, { class: cn("mb-4 grid gap-3 p-4") }).children(
      h.div
        .class(cn("flex flex-wrap items-center justify-between gap-3"))
        .children(
          h.div
            .class(cn("grid gap-1"))
            .children(
              h.h2
                .class(cn("text-sm font-medium"))
                .children(
                  hasSubscribers
                    ? "Subscribers (" + subscribers.length + ")"
                    : "Send webhooks to customers",
                ),
              Hint(h).children(
                hasSubscribers
                  ? "Events go to every matching endpoint for the recipient. "
                  : "Add a subscriber, then publish a signed event. ",
                TextLink(h, { href: "/docs/sending" }).children(
                  "Sending guide",
                ),
              ),
            ),
          model.mode === "closed" &&
            h.div.class(cn("flex flex-wrap gap-2")).children(
              Button(h, {
                size: "sm",
                variant: hasSubscribers ? "outline" : "default",
                onPress: SendingMessage.Open({ publish: false }),
              }).children("Add subscriber"),
              hasSubscribers &&
                Button(h, {
                  size: "sm",
                  onPress: SendingMessage.Open({ publish: true }),
                }).children("Publish event"),
            ),
        ),
      hasSubscribers &&
        h.ul.class(cn("grid max-h-32 gap-1 overflow-auto text-xs")).children(
          subscribers.map(({ destination, events }) =>
            h.li
              .key(destination)
              .class(cn("flex flex-wrap gap-x-3 wrap-anywhere"))
              .children(
                h.code.children(destination),
                h.span
                  .class(cn("text-muted-foreground"))
                  .children(events.join(", ")),
              ),
          ),
        ),
      model.notice &&
        h.div
          .attr("role", "status")
          .class(cn("text-sm"))
          .children(
            model.notice,
            " ",
            model.request &&
              TextLink(h, {
                href: href(
                  AppRoute.Requests({
                    params: { environmentId },
                    search: { origin: "outgoing", request: model.request },
                  }),
                ),
              }).children("View event"),
          ),
      model.mode !== "closed" &&
        h.form
          .key(model.mode)
          .attr("data-slot", "sending-form")
          .class(cn("grid gap-3 border-t pt-3"))
          .on("submit", ({ entries }) =>
            field(entries, "confirmed") !== "yes"
              ? SendingMessage.Unconfirmed()
              : SendingMessage.Submit({
                  draft: {
                    publish,
                    recipient: field(entries, "recipient").trim(),
                    type: field(entries, "type").trim(),
                    name: field(entries, publish ? "id" : "endpoint").trim(),
                    content: Redacted.make(
                      field(entries, publish ? "data" : "url"),
                    ),
                  },
                }),
          )
          .children(
            h.div
              .class(cn("grid gap-3 sm:grid-cols-3"))
              .children(
                input("recipient", "Recipient ID", "acme"),
                publish
                  ? input("id", "Event ID", "inv_42")
                  : input("endpoint", "Endpoint name", "billing", "main"),
                input(
                  "type",
                  publish ? "Event type" : "Event types",
                  "invoice.paid" + (publish ? "" : ", invoice.refunded"),
                ),
              ),
            publish
              ? Label(h).children(
                  "Data (JSON)",
                  h.textarea
                    .class(
                      inputVariants({ class: cn("h-auto py-2 font-mono") }),
                    )
                    .attrs({
                      name: "data",
                      required: "",
                      rows: "3",
                      placeholder: '{"invoice":42}',
                    }),
                )
              : input(
                  "url",
                  "Endpoint URL",
                  "https://customer.example.com/events",
                ),
            Hint(h).children(
              publish
                ? "Use a stable event ID. Retry an uncertain result with the same ID and identical data."
                : "Use a stable customer ID. Keep secrets out of URLs. Adding a subscriber only affects future events.",
            ),
            h.label.class(cn("flex items-center gap-2 text-sm")).children(
              h.input.attrs({
                type: "checkbox",
                name: "confirmed",
                value: "yes",
                required: "",
              }),
              publish
                ? "Send real data to all matching endpoints in " +
                    environment +
                    "."
                : "Allow this URL to receive matching events in " +
                    environment +
                    ".",
            ),
            model.error &&
              Hint(h, { tone: "destructive" })
                .attr("role", "alert")
                .children(model.error),
            h.div.class(cn("flex gap-2")).children(
              Button(h, {
                loading: busy,
                props: { type: "submit" },
              }).children(publish ? "Publish event" : "Add subscriber"),
              Button(h, {
                variant: "outline",
                props: { disabled: busy },
                onPress: SendingMessage.Close(),
              }).children("Cancel"),
            ),
          ),
    );
  },
});
export const Sending = SendingNoDeps.pipe(
  Component.provide(SubmitSending.layer),
);
