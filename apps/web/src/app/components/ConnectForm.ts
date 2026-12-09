/**
 * Connecting one source to one destination from the dashboard, as Get
 * started's second step does it (and Connections, in a dialog): the
 * source (fixed, or a field), `→`, the address of the app, and **Connect**.
 * It calls the API's connect endpoint (`api.routing.connect`), which adds
 * the destination when it is new and connects the source to it, merged
 * into the routing in force.
 *
 * The destination's name is derived here, never asked for
 * (`Setup.destinationName`): one routing has at the same address is
 * reused, so connecting twice adds nothing, and a new one is `app`, then
 * `app-2`, `app-3`. A destination for a machine (`via: "listen"`) is added
 * so, and its field suggests where an app listens on the machine.
 *
 * The form is read when it is sent, as every form here is. A refusal's
 * message, which the API writes for a person, is shown as it is, by the
 * field it is about. What was connected is told to the screen (`Connected`),
 * which decides what follows; the routing it changed is pushed while the
 * page is Live, and otherwise read again by what this invalidates.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Predicate, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Code } from "#ui/code";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { field } from "../domain/Form.ts";
import * as Local from "../domain/Local.ts";
import * as Setup from "../domain/Setup.ts";
import { RoutingTag, unlessPushed } from "../queries/tags.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

/** Which part of the form a refusal is about. */
const Field = Schema.Literals(["source", "url", "form"]);
type Field = typeof Field.Type;

export const ConnectFormEvents = UiSchema.TaggedEnum({
  /** The source is connected to the destination, as routing now has it. */
  Connected: {
    source: Schema.String,
    destination: Schema.String,
    url: Schema.String,
  },
});

export const ConnectFormMessage = UiSchema.TaggedEnum({
  SubmittedConnect: { source: Schema.String, url: Schema.String },
  SucceededConnect: {
    source: Schema.String,
    destination: Schema.String,
    url: Schema.String,
  },
  FailedConnect: { field: Field, message: Schema.String },
});

/** Which field an error of the connect endpoint is about. */
export const fieldOf = (error: unknown): Field => {
  if (Predicate.isTagged(error, "InvalidDestination")) {
    return "url";
  }
  if (
    Predicate.isTagged(error, "InvalidConnection") &&
    Predicate.hasProperty(error, "field") &&
    error.field === "source"
  ) {
    return "source";
  }
  return "form";
};

/**
 * What the connect endpoint is sent. A destination routing already has is
 * named alone: sent its address and how this screen would send it, one
 * that is sent another way (a config file's `via: "listen"`, connected
 * to from a screen that adds none) would be refused as another
 * destination of that name, and connecting never changes one.
 */
export const payloadOf = (input: {
  readonly source: string;
  readonly destination: string;
  readonly url: string;
  readonly via: "listen" | null;
  readonly existing: boolean;
}) =>
  input.existing
    ? { source: input.source, destination: input.destination }
    : {
        source: input.source,
        destination: input.destination,
        url: input.url,
        ...(input.via === null ? {} : { via: input.via }),
      };

/**
 * Connects `source` to the destination `destination` at `url`, adding it
 * when routing has none of that name.
 */
export class ConnectDestination extends Command.Service<ConnectDestination>()(
  "routing/ConnectDestination",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      destination: Schema.String,
      url: Schema.String,
      via: Schema.NullOr(Schema.Literal("listen")),
      /** Routing has the destination already: it is named, not added. */
      existing: Schema.Boolean,
      /** The page is Live: the routing this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: ConnectFormMessage,
    invalidates: ({ pushed }) => unlessPushed(pushed, [RoutingTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source, destination, url, via, existing }) =>
        api.routing
          .connect({
            params: { environmentId },
            payload: payloadOf({ source, destination, url, via, existing }),
          })
          .pipe(
            Effect.match({
              onSuccess: () =>
                ConnectFormMessage.SucceededConnect({
                  source,
                  destination,
                  url,
                }),
              onFailure: (error) =>
                ConnectFormMessage.FailedConnect({
                  field: fieldOf(error),
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const ConnectFormNoDeps = Html.component({
  name: "ConnectForm",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    /** The source to connect, fixed; `null` for a field to type it in. */
    source: Schema.NullOr(Schema.String),
    /** `listen`: the destination is added for a machine running `dh listen`. */
    via: Schema.NullOr(Schema.Literal("listen")),
    /** Routing's destinations now, so a name is reused or not taken. */
    destinations: Schema.Array(
      Schema.Struct({ name: Schema.String, url: Schema.String }),
    ),
    /** The page is Live: the routing this changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** Why the last connect was refused, and by which field. */
    error: Schema.NullOr(
      Schema.Struct({ field: Field, message: Schema.String }),
    ),
  }),
  message: ConnectFormMessage,
  events: ConnectFormEvents,
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    SubmittedConnect: ($, { source, url }) => {
      const typed = ($.props.source ?? source).trim();
      const address = url.trim();
      const destination = Setup.destinationName($.props.destinations, address);
      return $.evolve({ error: null }).run(
        ConnectDestination.make({
          environmentId: $.props.environmentId,
          source: typed,
          destination,
          url: address,
          via: $.props.via,
          existing: $.props.destinations.some(
            (each) => each.name === destination,
          ),
          pushed: $.props.pushed,
        }),
      );
    },
    SucceededConnect: ($, connected) =>
      $.evolve({ error: null }).emit(
        ConnectFormEvents.Connected({
          source: connected.source,
          destination: connected.destination,
          url: connected.url,
        }),
      ),
    FailedConnect: ($, { field: about, message }) =>
      $.evolve({ error: { field: about, message } }),
  },
  view: (h, model) => {
    const { source, via } = h.props;
    const connecting = h.isRunning(ConnectDestination);
    const errorOf = (about: Field) =>
      model.error !== null &&
      model.error.field === about &&
      Hint(h, { tone: "destructive", class: cn("mt-1.5") })
        .attrs({ role: "alert", "data-slot": `connect-error-${about}` })
        .children(model.error.message);
    return h.form
      .attr("data-slot", "connect-form")
      .on("submit", ({ entries }) =>
        ConnectFormMessage.SubmittedConnect({
          source: field(entries, "source"),
          url: field(entries, "url"),
        }),
      )
      .children(
        h.div
          .class(
            cn(
              "flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch",
            ),
          )
          .children(
            source === null
              ? h.input
                  .class(inputVariants({ class: cn("w-40 max-sm:w-full") }))
                  .attrs({
                    name: "source",
                    "aria-label": "Source",
                    placeholder: "stripe",
                    "aria-invalid":
                      model.error?.field === "source" ? "true" : undefined,
                  })
              : Code(h).attr("data-slot", "connect-source").children(source),
            h.span
              .attr("aria-hidden", "true")
              .class(cn("text-muted-foreground max-sm:hidden"))
              .children("→"),
            h.input
              .class(inputVariants({ class: cn("min-w-0 flex-1 basis-64") }))
              .attrs({
                name: "url",
                inputmode: "url",
                "aria-label": "Your app's URL",
                placeholder:
                  via === "listen"
                    ? Local.exampleApp
                    : "https://example.com/webhooks",
                autocomplete: "off",
                "aria-invalid":
                  model.error?.field === "url" ? "true" : undefined,
              }),
            Button(h, {
              loading: connecting,
              props: { type: "submit" },
            }).children(connecting ? "Connecting…" : "Connect"),
          ),
        errorOf("source"),
        errorOf("url"),
        errorOf("form"),
      );
  },
});

export const ConnectForm = ConnectFormNoDeps.pipe(
  Component.provide(ConnectDestination.layer),
);
