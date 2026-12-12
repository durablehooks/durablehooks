/**
 * Connecting one source to one destination from the dashboard, as Get
 * started's second step does it (and Connections, in a dialog): the
 * source, how to check its signature and the address of the app.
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
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Predicate, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Code } from "#ui/code";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { field } from "../domain/Form.ts";
import * as Local from "../domain/Local.ts";
import * as Setup from "../domain/Setup.ts";
import { RoutingTag, unlessPushed, VerificationTag } from "../queries/tags.ts";
import { DashboardApi } from "../services/DashboardApi.ts";
import * as Failure from "../services/Failure.ts";

/** Which part of the form a refusal is about. */
const Field = Schema.Literals(["source", "url", "form"]);
type Field = typeof Field.Type;

const connected = {
  source: Schema.String,
  destination: Schema.String,
  url: Schema.String,
  verify: Schema.optionalKey(PresetName),
};
const isPreset = Schema.is(PresetName);

export const ConnectFormEvents = UiSchema.TaggedEnum({
  /** The source is connected to the destination, as routing now has it. */
  Connected: connected,
});

export const ConnectFormMessage = UiSchema.TaggedEnum({
  SubmittedConnect: {
    source: Schema.String,
    url: Schema.String,
    method: Schema.optionalKey(Schema.String),
  },
  SucceededConnect: connected,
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
      ...connected,
      via: Schema.NullOr(Schema.Literal("listen")),
      /** Routing has the destination already: it is named, not added. */
      existing: Schema.Boolean,
      /** The page is Live: the routing this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: ConnectFormMessage,
    invalidates: ({ pushed, verify }) =>
      verify === undefined
        ? unlessPushed(pushed, [RoutingTag])
        : [RoutingTag, VerificationTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({
        environmentId,
        source,
        destination,
        url,
        via,
        existing,
        verify,
      }) =>
        api.routing
          .connect({
            params: { environmentId },
            payload: {
              target: payloadOf({ source, destination, url, via, existing }),
              verify: verify ?? "none",
            },
          })
          .pipe(
            Effect.match({
              onSuccess: () =>
                ConnectFormMessage.SucceededConnect({
                  source,
                  destination,
                  url,
                  ...(verify === undefined ? {} : { verify }),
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
    /** Fixed for a known provider, chosen explicitly for a custom one.
     * Omitted for the sample and for routes already configured. */
    verify: Schema.optionalKey(
      Schema.Union([PresetName, Schema.Literal("choose")]),
    ),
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
    SubmittedConnect: ($, { source, url, method }) => {
      const verify = $.props.verify === "choose" ? method : $.props.verify;
      if (
        $.props.verify === "choose" &&
        verify !== "unsigned" &&
        !isPreset(verify)
      ) {
        return $.evolve({
          error: { field: "form", message: "Choose how to verify." },
        });
      }
      const typed = ($.props.source ?? source).trim();
      const address = url.trim();
      const destination = Setup.destinationName($.props.destinations, address);
      return $.evolve({ error: null }).run(
        ConnectDestination.make({
          environmentId: $.props.environmentId,
          source: typed,
          ...(isPreset(verify) ? { verify } : {}),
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
    SucceededConnect: ($, { source, destination, url, verify }) =>
      $.evolve({ error: null }).emit(
        ConnectFormEvents.Connected({
          source,
          destination,
          url,
          ...(verify === undefined ? {} : { verify }),
        }),
      ),
    FailedConnect: ($, { field: about, message }) =>
      $.evolve({ error: { field: about, message } }),
  },
  view: (h, model) => {
    const { source, via, verify } = h.props;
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
          ...(verify === "choose" ? { method: field(entries, "verify") } : {}),
        }),
      )
      .children(
        verify === "choose" &&
          h.div.class(cn("mb-4 grid gap-1.5")).children(
            h.label.class(cn("grid gap-1.5 text-sm font-medium")).children(
              "Verify with",
              h.select
                .class(inputVariants())
                .attrs({ name: "verify", required: "" })
                .children(
                  h.option.attr("value", "").children("Choose…"),
                  Setup.providers.map((preset) =>
                    h.option
                      .key(preset.name)
                      .attr("value", preset.name)
                      .children(preset.title),
                  ),
                  h.option.attr("value", "unsigned").children("Add no check"),
                ),
            ),
            Hint(h).children(
              "Existing checks stay in place. If you add no check to a new source, authenticate the sender in your app. ",
              TextLink(h, { href: "/docs/verifying-signatures" }).children(
                "Custom HMAC or token",
              ),
            ),
          ),
        h.div
          .class(
            cn(
              "flex flex-wrap items-end gap-3 max-sm:flex-col max-sm:items-stretch",
            ),
          )
          .children(
            source === null
              ? h.label
                  .class(
                    cn("grid w-40 gap-1.5 text-sm font-medium max-sm:w-full"),
                  )
                  .children(
                    "Source",
                    h.input.class(inputVariants()).attrs({
                      name: "source",
                      value: isPreset(verify) ? verify : undefined,
                      required: "",
                      placeholder: "billing",
                      "aria-invalid":
                        model.error?.field === "source" ? "true" : undefined,
                    }),
                  )
              : Code(h, { class: cn("self-center max-sm:self-start") })
                  .attr("data-slot", "connect-source")
                  .children(source),
            h.label
              .class(
                cn(
                  "grid min-w-0 gap-1.5 text-sm font-medium sm:flex-1 sm:basis-60",
                ),
              )
              .children(
                "Destination URL",
                h.input.class(inputVariants()).attrs({
                  name: "url",
                  required: "",
                  inputmode: "url",
                  placeholder:
                    via === "listen"
                      ? Local.exampleApp
                      : "https://example.com/webhooks",
                  autocomplete: "off",
                  "aria-invalid":
                    model.error?.field === "url" ? "true" : undefined,
                }),
              ),
            Button(h, {
              loading: connecting,
              props: { type: "submit" },
            }).children(
              connecting
                ? source === null && verify !== undefined
                  ? "Creating…"
                  : "Connecting…"
                : source === null && verify !== undefined
                  ? "Create source"
                  : "Connect",
            ),
          ),
        isPreset(verify) &&
          Hint(h, { class: cn("mt-2") }).children(
            "Webhooks are held until you set the signing secret.",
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
