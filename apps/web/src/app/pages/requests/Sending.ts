/** Subscriber setup and publication share a confirmation form. Keep form
 * contents out of the model and redact URLs and JSON before dispatch. */
import { internal } from "@durablehooks/routing/domain/Actions";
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
import { CopyButton } from "../../components/CopyButton.ts";
import * as AgentPrompt from "../../domain/AgentPrompt.ts";
import { field } from "../../domain/Form.ts";
import { DeliveriesTag, RoutingTag, unlessPushed } from "../../queries/tags.ts";
import { AppRoute, href, sendingHref } from "../../routes.ts";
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
  Choose: { recipient: Schema.String, topic: Schema.String },
  Failed: {
    message: Schema.String,
    generated: Schema.optionalKey(Schema.String),
  },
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
      return ({ environmentId, draft }) => {
        const generated =
          draft.publish && !draft.name ? crypto.randomUUID() : draft.name;
        return Effect.gen(function* () {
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
            id: generated,
            type,
            data: Redacted.value(content),
          });
          const receipt = yield* api.requests.publish({ params, payload });
          return SendingMessage.Saved({
            message:
              (receipt.duplicate ? "Already published. " : "Event accepted. ") +
              (receipt.deliveries.length === 0
                ? "No matching subscribers. Check the recipient and event type, then use a new event ID."
                : ""),
            request: receipt.id,
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              SendingMessage.Failed({
                ...(draft.publish ? { generated } : {}),
                message: Predicate.isTagged(error, "SchemaError")
                  ? draft.publish
                    ? "Check the recipient, event type, event ID and JSON data."
                    : "Check the name and events. Use an HTTPS URL without credentials or a query."
                  : Predicate.isTagged(error, "EventConflict")
                    ? "This ID already has different content. Use a new ID for a new event."
                    : Predicate.isTagged(error, "DestinationExists")
                      ? "This endpoint already exists. Choose another endpoint name."
                      : draft.publish
                        ? "Could not confirm delivery. Retry here with unchanged data to reuse the event ID."
                        : "Could not confirm subscription. Check access and the endpoint URL.",
              }),
            ),
          ),
        );
      };
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const SendingNoDeps = Html.component({
  name: "Sending",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    environment: Schema.String,
    pushed: Schema.Boolean,
    manage: Schema.Boolean,
    draft: Schema.optional(Schema.Literal("invoice.paid")),
    subscribers: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        events: Schema.Array(Schema.String),
      }),
    ),
  }),
  model: Schema.Struct({
    recipient: Schema.String,
    topic: Schema.String,
    generated: Schema.String,
    mode: Schema.Literals(["closed", "subscribe", "publish"]),
    error: Schema.NullOr(Schema.String),
    notice: Schema.NullOr(Schema.String),
    request: Schema.NullOr(RequestId),
  }),
  message: SendingMessage,
  restore: false,
}).make({
  init: ($) => ({
    recipient: "",
    topic: "",
    generated: "",
    mode: $.props.draft ? "subscribe" : "closed",
    error: null,
    notice: null,
    request: null,
  }),
  update: {
    Open: ($, { publish }) =>
      $.evolve({
        generated: "",
        recipient: publish
          ? ($.props.subscribers[0]?.name.split(".")[0] ?? "")
          : "",
        topic: publish ? ($.props.subscribers[0]?.events[0] ?? "") : "",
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
    Choose: ($, { recipient, topic }) =>
      $.evolve({
        recipient,
        topic:
          topic ||
          $.props.subscribers.find((d) => d.name.startsWith(recipient + "."))
            ?.events[0] ||
          "",
        error: null,
      }),
    Failed: ($, { message, generated }) =>
      $.evolve({ error: message, generated: generated ?? "" }),
    Saved: ($, { message, request }) =>
      $.evolve({ mode: "closed", notice: message, request }),
  },
  view: (h, model) => {
    const { manage, subscribers, environmentId, environment } = h.props;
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
            ...(name === "type" ? { list: "subscriber-topics" } : {}),
            ...(name === "id" || name === "override" || name === "endpoint"
              ? {}
              : { required: "" }),
            autocomplete: "off",
            type: name === "url" ? "url" : "text",
          })
          .prop("defaultValue", initial),
      );
    const recipients = [
      ...new Set(subscribers.map((d) => d.name.split(".")[0] ?? "")),
    ];
    const recipient = model.recipient || recipients[0] || "";
    const endpoints = subscribers.filter((d) =>
      d.name.startsWith(recipient + "."),
    );
    const topics = [...new Set(endpoints.flatMap((d) => d.events))];
    const topic = model.topic || topics[0] || "";
    const matches = endpoints.filter((d) => d.events.includes(topic));
    const hasSubscribers = recipients.length > 0;
    return Card(h, { class: cn("mb-4 grid gap-3 p-4") }).children(
      h.div
        .class(cn("flex flex-wrap items-center justify-between gap-3"))
        .children(
          h.h2
            .class(cn("text-sm font-medium"))
            .children(
              model.mode === "subscribe"
                ? "Add subscriber"
                : publish
                  ? "Send event"
                  : manage
                    ? "Choose who receives your events"
                    : "Deliver events from your app to your customers.",
            ),
          model.mode === "closed" &&
            h.div.class(cn("flex flex-wrap items-center gap-2")).children(
              CopyButton(h, {
                key: "setup",
                props: {
                  text: AgentPrompt.setup(
                    environmentId,
                    manage ? "subscriber" : "send",
                  ),
                  label: "Copy setup for agent",
                  caption: "Copy setup for agent",
                },
              }),
              manage &&
                hasSubscribers &&
                TextLink(h, { href: sendingHref(environmentId) }).children(
                  "Outgoing events",
                ),
              Button(h, {
                size: "sm",
                onPress: SendingMessage.Open({
                  publish: !manage && hasSubscribers,
                }),
              }).children(
                manage
                  ? "Add subscriber"
                  : hasSubscribers
                    ? "Send event"
                    : "Set up manually",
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
                    recipient: publish
                      ? recipient
                      : field(entries, "override").trim() ||
                        field(entries, "recipient")
                          .trim()
                          .toLowerCase()
                          .replace(/[^a-z0-9_-]+/g, "-")
                          .replace(/^-+|-+$/g, ""),
                    type: publish ? topic : field(entries, "type").trim(),
                    name:
                      field(entries, publish ? "id" : "endpoint").trim() ||
                      (publish ? model.generated : "main"),
                    content: Redacted.make(
                      field(entries, publish ? "data" : "url"),
                    ),
                  },
                }),
          )
          .children(
            publish
              ? [
                  h.div.class(cn("grid gap-3 sm:grid-cols-2")).children(
                    Label(h).children(
                      "To",
                      h.select
                        .class(inputVariants())
                        .attr("name", "recipient")
                        .prop("value", recipient)
                        .on("input", ({ value }) =>
                          value === "+"
                            ? SendingMessage.Open({ publish: false })
                            : SendingMessage.Choose({
                                recipient: value,
                                topic: "",
                              }),
                        )
                        .children(
                          recipients.map((name) =>
                            h.option
                              .key(name)
                              .attr("value", name)
                              .children(name),
                          ),
                          h.option
                            .attr("value", "+")
                            .children("+ Add subscriber"),
                        ),
                    ),
                    Label(h).children(
                      "Event",
                      h.select
                        .class(inputVariants())
                        .attr("name", "type")
                        .prop("value", topic)
                        .on("input", ({ value }) =>
                          SendingMessage.Choose({ recipient, topic: value }),
                        )
                        .children(
                          topics.map((name) =>
                            h.option
                              .key(name)
                              .attr("value", name)
                              .children(name),
                          ),
                        ),
                    ),
                  ),
                  Label(h).children(
                    "Data (JSON)",
                    h.textarea
                      .class(
                        inputVariants({ class: cn("h-auto py-2 font-mono") }),
                      )
                      .attrs({ name: "data", required: "", rows: "4" })
                      .prop("defaultValue", '{\n  "example": true\n}'),
                  ),
                  h.details.children(
                    h.summary
                      .class(cn("cursor-pointer text-sm"))
                      .children("Advanced"),
                    input(
                      "id",
                      "Event ID",
                      "Generated automatically",
                      model.generated,
                    ),
                  ),
                  Hint(h).children(
                    "Will deliver to " +
                      matches.length +
                      (matches.length === 1 ? " endpoint" : " endpoints") +
                      " · " +
                      matches.map((d) => d.name).join(", "),
                  ),
                ]
              : [
                  input(
                    "recipient",
                    "Name",
                    "Acme",
                    h.props.draft ? "Acme" : "",
                  ),
                  input(
                    "url",
                    "Endpoint URL",
                    "https://customer.example.com/events",
                  ),
                  input(
                    "type",
                    "Events",
                    "invoice.paid, invoice.refunded",
                    h.props.draft,
                  ),
                  h.datalist
                    .attr("id", "subscriber-topics")
                    .children(
                      [...new Set(subscribers.flatMap((d) => d.events))].map(
                        (t) => h.option.key(t).attr("value", t),
                      ),
                    ),
                  h.details.children(
                    h.summary
                      .class(cn("cursor-pointer text-sm"))
                      .children("Advanced"),
                    input("override", "Recipient ID", "Derived from name"),
                    input("endpoint", "Endpoint name", "billing", "main"),
                  ),
                ],
            h.label
              .key(
                JSON.stringify([recipient, topic, matches.map((d) => d.name)]),
              )
              .class(cn("flex items-center gap-2 text-sm"))
              .children(
                h.input.attrs({
                  type: "checkbox",
                  name: "confirmed",
                  value: "yes",
                  required: "",
                }),
                publish
                  ? "Send to these endpoints in " + environment + "."
                  : "Allow future deliveries in " + environment + ".",
              ),
            model.error &&
              Hint(h, { tone: "destructive" })
                .attr("role", "alert")
                .children(model.error),
            h.div.class(cn("flex gap-2")).children(
              Button(h, {
                loading: busy,
                props: {
                  type: "submit",
                  disabled: publish && matches.length === 0,
                },
              }).children(publish ? "Send event" : "Add subscriber"),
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

/** No endpoint URLs or credentials enter the component model. */
export const subscribersOf = (
  destinations: Readonly<
    Record<
      string,
      { readonly url: string; readonly events?: readonly string[] }
    >
  >,
) => {
  const all = Object.entries(destinations);
  // A native Slack sink only accepts routed events. Hide even mixed topics.
  const native = new Set(
    all.flatMap(([name, d]) =>
      internal(d.url)
        ? (d.events?.map((t) => name.split(".")[0] + "/" + t) ?? [])
        : [],
    ),
  );
  return all.flatMap(([name, d]) => {
    const events = d.events?.filter(
      (t) => !native.has(name.split(".")[0] + "/" + t),
    );
    return events?.length ? [{ name, events }] : [];
  });
};
