/** One form for the provider catalogue. The provider handles sign-in.
 * Only a manual setup stays here to show its endpoint.
 *
 * "Sign in with …" names only the submit button that starts the provider's
 * approval. Choosing between that and manual setup is a separate control
 * labelled by method, because a toggle that read "Sign in with Polar" was
 * already selected and pressing it did nothing. */
import {
  type Catalogue,
  ConnectionResult,
  Provider,
  providers,
  Intent,
  OAuthApp,
  problem,
} from "@durablehooks/api/Providers";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Button, buttonVariants } from "#ui/button";
import { inputVariants } from "#ui/input";
import { Hint } from "#ui/label";
import { Segmented, SegmentedButton } from "#ui/segmented";
import { Copyable } from "../../components/Copyable.ts";
import { payloadOf } from "../../components/ConnectForm.ts";
import { ProviderName } from "../../components/Provider.ts";
import { field } from "../../domain/Form.ts";
import * as Local from "../../domain/Local.ts";
import { destinationName } from "../../domain/Setup.ts";
import { RoutingTag, VerificationTag } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

export const ProviderMessage = UiSchema.TaggedEnum({
  ChoseMode: { automatic: Schema.Boolean },
  Submitted: { payload: Intent, automatic: Schema.Boolean },
  Redirecting: {},
  Connected: { result: ConnectionResult },
  Failed: { message: Schema.String },
});

const navigationFailed = ProviderMessage.Failed({
  message: "If sign-in didn’t open, try again or choose Manual.",
});

// A navigation can be cancelled or leave this page in the back/forward
// cache. The form must also recover when the browser never unloads it.
export const AwaitProviderNavigation = Command.make(
  "routing/AwaitProviderNavigation",
  { mode: "switch" },
  () => Effect.as(Effect.sleep("5 seconds"), navigationFailed),
);

export class SetupProvider extends Command.Service<SetupProvider>()(
  "routing/SetupProvider",
  {
    args: {
      environmentId: EnvironmentId,
      payload: Intent,
      automatic: Schema.Boolean,
    },
    success: ProviderMessage,
    // A failed provider request can still have added a protected route.
    invalidates: () => [RoutingTag, VerificationTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, payload, automatic }) =>
        automatic
          ? api.routing.authorize({ params: { environmentId }, payload }).pipe(
              Effect.match({
                onSuccess: (link) => {
                  try {
                    globalThis.location.assign(link.url);
                    return ProviderMessage.Redirecting();
                  } catch {
                    return navigationFailed;
                  }
                },
                onFailure: (error) =>
                  ProviderMessage.Failed({
                    message: Failure.from(error).message,
                  }),
              }),
            )
          : api.routing.setup({ params: { environmentId }, payload }).pipe(
              Effect.match({
                onSuccess: (result) => ProviderMessage.Connected({ result }),
                onFailure: (error) =>
                  ProviderMessage.Failed({
                    message: Failure.from(error).message,
                  }),
              }),
            );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const ProviderFormNoDeps = Html.component({
  name: "ProviderForm",
  props: Schema.Struct({
    provider: Provider,
    environmentId: EnvironmentId,
    oauth: Schema.Union([
      Schema.Array(OAuthApp),
      Schema.Literals(["pending", "failed"]),
    ]),
    via: Schema.NullOr(Schema.Literal("listen")),
    destinations: Schema.Array(
      Schema.Struct({ name: Schema.String, url: Schema.String }),
    ),
  }),
  model: Schema.Struct({
    automatic: Schema.Boolean,
    result: Schema.NullOr(ConnectionResult),
    error: Schema.NullOr(Schema.String),
  }),
  message: ProviderMessage,
  restore: false,
}).make({
  init: () => ({
    automatic: true,
    result: null,
    error: null,
  }),
  update: {
    ChoseMode: ($, { automatic }) => $.evolve({ automatic, error: null }),
    Redirecting: ($) =>
      $.evolve({ error: null }).run(AwaitProviderNavigation.make()),
    Submitted: ($, { payload, automatic }) => {
      const error = problem(payload, automatic);
      // Keep a manual submission manual even if the automatic setup lookup
      // completes while the form is in flight or waiting for a correction.
      if (error) return $.evolve({ automatic, error });
      return $.evolve({ automatic, error: null }).run(
        SetupProvider.make({
          environmentId: $.props.environmentId,
          payload,
          automatic,
        }),
      );
    },
    Connected: ($, { result }) => $.evolve({ result, error: null }),
    Failed: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { provider, environmentId, destinations, via } = h.props;
    const { result } = model;
    const options = h.props.oauth;
    const oauth = typeof options === "string" ? [] : options;
    const automatic = model.automatic && oauth.length > 0;
    const info = providers[provider];
    const busy =
      h.isRunning(SetupProvider) || h.isRunning(AwaitProviderNavigation);
    const line = cn("grid min-w-0 gap-1.5 text-sm font-medium");
    const hint = cn("text-xs leading-relaxed text-muted-foreground");
    const docs = h.a
      .attrs({ href: info.docs, target: "_blank", rel: "noreferrer" })
      .class(cn("underline underline-offset-2"))
      .children(info.title + " guide ↗");
    if (result) {
      const link = href(
        AppRoute.Source({ params: { environmentId, source: result.source } }),
      );
      return h.div
        .class(cn("grid min-w-0 gap-3"))
        .attr("data-slot", "provider-result")
        .children(
          ProviderName(
            h,
            {
              name: provider,
              title:
                info.title +
                (result.registered ? " webhook registered" : " endpoint ready"),
            },
            { caption: result.source + " → " + result.destination },
          ),
          Copyable(h, {
            key: "endpoint",
            label: "Copy webhook URL",
            text: result.endpoint,
            class: cn("mt-0"),
          }),
          !result.registered &&
            h.p.class(cn("text-sm")).children(result.instructions, " · ", docs),
          h.details
            .class(cn("text-sm"))
            .children(
              h.summary
                .class(cn("cursor-pointer font-medium"))
                .children(
                  result.events.length === 1
                    ? result.events[0]
                    : result.events.length + " events",
                ),
              h.p
                .class(
                  cn(
                    "mt-1 max-h-32 overflow-y-auto break-words font-mono text-xs text-muted-foreground",
                  ),
                )
                .children(result.events.join(", ")),
            ),
          h.p
            .class(hint)
            .children(
              result.registered
                ? "Signature checks are on. Send a signed event to check delivery."
                : "Add this URL and the selected events at " +
                    info.title +
                    ". We hold webhooks until you save the signing secret.",
            ),
          h.a
            .class(buttonVariants())
            .attr(
              "href",
              link + (result.registered ? "#test-event" : "#secret"),
            )
            .children(
              result.registered ? "Send a test event" : "Set signing secret",
            ),
        );
    }
    return h.form
      .attr("data-slot", "provider-form")
      .class(cn("grid min-w-0 gap-4"))
      .on("submit", ({ entries }) => {
        const url = field(entries, "url").trim();
        const destination = destinationName(destinations, url);
        return ProviderMessage.Submitted({
          automatic,
          payload: {
            ...payloadOf({
              source: field(entries, "source").trim(),
              url,
              destination,
              existing: destinations.some((d) => d.name === destination),
              via,
            }),
            provider,
            events: entries
              .filter(([key]) => key === "event")
              .map(([, value]) => value),
            ...(automatic
              ? {
                  ...(provider === "github"
                    ? { repository: field(entries, "repo").trim() }
                    : { sandbox: field(entries, "mode") === "sandbox" }),
                }
              : {}),
          },
        });
      })
      .children(
        h.div.class(cn("grid gap-3")).children(
          h.label.class(line).children(
            "Source",
            h.input.class(inputVariants()).attrs({
              name: "source",
              value: provider,
              required: "",
              autocomplete: "off",
            }),
          ),
          h.label.class(line).children(
            via ? "Your local app’s URL" : "Your app’s URL",
            h.input.class(inputVariants()).attrs({
              name: "url",
              type: "url",
              required: "",
              placeholder: via
                ? Local.exampleApp
                : "https://example.com/webhooks",
              autocomplete: "off",
              list: "provider-destinations",
            }),
          ),
          h.datalist
            .attr("id", "provider-destinations")
            .children(
              destinations.map((d) =>
                h.option.key(d.name).attr("value", d.url).children(d.name),
              ),
            ),
        ),
        h.details.class(cn("rounded-md border text-sm")).children(
          h.summary
            .class(cn("cursor-pointer px-3 py-2 font-medium"))
            .children(
              "Events",
              h.span
                .class(cn("ml-2 text-xs font-normal text-muted-foreground"))
                .children(
                  provider === "polar"
                    ? "Subscriptions by default"
                    : "Push, pull requests and issues by default",
                ),
            ),
          h.div
            .class(
              cn(
                "grid max-h-44 gap-1 overflow-y-auto border-t p-2 sm:grid-cols-2",
              ),
            )
            .children(
              [
                ...info.defaults,
                ...info.events.filter(
                  (event) => !info.defaults.some((d) => d === event),
                ),
              ].map((event) =>
                h.label
                  .key(event)
                  .class(
                    cn(
                      "flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 font-mono text-xs hover:bg-muted has-checked:bg-accent",
                    ),
                  )
                  .children(
                    h.input.attrs({
                      name: "event",
                      type: "checkbox",
                      value: event,
                      checked: info.defaults.some((e) => e === event)
                        ? ""
                        : undefined,
                    }),
                    event,
                  ),
              ),
            ),
        ),
        h.div.class(cn("grid gap-3 rounded-lg bg-muted/50 p-3")).children(
          oauth.length > 0
            ? Segmented(h, { label: "Setup" }).children(
                [true, false].map((auto) =>
                  SegmentedButton(h, { current: auto === automatic })
                    .key(auto ? "automatic" : "manual")
                    .attr("disabled", busy ? "" : undefined)
                    .on("click", () =>
                      ProviderMessage.ChoseMode({ automatic: auto }),
                    )
                    .children(auto ? "Automatic" : "Manual"),
                ),
              )
            : options === "pending"
              ? h.p
                  .class(hint)
                  .attr("role", "status")
                  .children("Checking sign-in options…")
              : options === "failed"
                ? h.p
                    .class(hint)
                    .attr("role", "alert")
                    .children(
                      "Could not load sign-in options. Set up manually or reload to try again.",
                    )
                : h.p
                    .class(hint)
                    .children(info.title + " sign-in is unavailable here."),
          automatic
            ? h.div.class(cn("grid gap-3")).children(
                provider === "github"
                  ? h.label.class(line).children(
                      "Repository",
                      h.input.class(inputVariants()).attrs({
                        name: "repo",
                        placeholder: "owner/repo",
                        required: "",
                      }),
                    )
                  : h.label.class(line).children(
                      "Polar environment",
                      h.select
                        .class(inputVariants())
                        .attr("name", "mode")
                        .children(
                          oauth.includes("polar-sandbox") &&
                            h.option
                              .attr("value", "sandbox")
                              .children("Sandbox"),
                          oauth.includes("polar") &&
                            h.option
                              .attr("value", "production")
                              .children("Production"),
                        ),
                    ),
              )
            : h.p
                .class(cn("text-sm"))
                .children(
                  "Add the webhook in " +
                    info.title +
                    ", then save its signing secret here.",
                ),
          h.p
            .class(hint)
            .children(
              automatic
                ? "Approve webhook access on " +
                    info.title +
                    ". We create the webhook and save only its signing secret. "
                : "We’ll give you the URL and hold incoming events until the secret is set. ",
              docs,
            ),
        ),
        model.error !== null &&
          Hint(h, { tone: "destructive" })
            .attr("role", "alert")
            .children(model.error),
        Button(h, { loading: busy, props: { type: "submit" } }).children(
          automatic
            ? busy
              ? "Opening " + info.title + "…"
              : "Sign in with " + info.title
            : busy
              ? "Creating…"
              : "Create protected endpoint",
        ),
      );
  },
});
export const ProviderForm = ProviderFormNoDeps.pipe(
  Component.provide(SetupProvider.layer),
);

/** An empty catalogue is meaningful only after a successful lookup. A
 * stack without sign-in always supports manual setup. */
export const ProviderSetup = <M>(
  h: Html.H<M>,
  props: Omit<Component.Props<typeof ProviderFormNoDeps>, "oauth">,
  lookup:
    AsyncResult.AsyncResult<typeof Catalogue.Type, Failure.Failure> | undefined,
) => {
  const oauth = !lookup
    ? []
    : AsyncResult.isInitial(lookup)
      ? "pending"
      : AsyncResult.isFailure(lookup)
        ? "failed"
        : (lookup.value.find((item) => item.name === props.provider)?.oauth ??
          []);
  return ProviderForm(h, { key: props.provider, props: { ...props, oauth } });
};
