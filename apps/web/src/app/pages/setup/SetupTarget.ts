/**
 * Get started's way to the person's own machine: a shortcut on
 * a hosted environment, for a developer whose app runs on `localhost`.
 * A destination there is out of the cloud's reach, and on a hosted
 * environment the connect form cannot send through a machine, so the
 * address they paste is refused with nothing to do about it. **On my
 * machine** opens their own local environment instead, where Get started
 * connects `localhost` through `dh listen`, and names `dh dev`, which
 * simulates webhooks offline with no account, so neither needs a public
 * URL.
 *
 * It opens the environment as the environment menu does (`OpenLocal` in
 * `components/EnvironmentShell.ts`): made the first time, the same one
 * after, and answered once the places are read again, so the page it
 * opens finds it. It lands on that environment's Get started, keeping
 * how the first webhook is sent and which provider, and only those: a
 * way the route already decoded and a preset's name, never an address or
 * a secret. Nothing of this environment changes, and the environment menu
 * leads back to it.
 *
 * Shown by `SetupPage` only where `EnvironmentPage` offers it: a shared
 * environment of a signed-in person, never the person's own local one,
 * another member's, or a stack with sign-in off, whose one environment is
 * already local.
 */
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Banner } from "#ui/banner";
import { Button } from "#ui/button";
import { Code } from "#ui/code";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { InfoTip } from "#ui/tooltip";
import * as Setup from "../../domain/Setup.ts";
import { PlacesTag } from "../../queries/tags.ts";
import { AppRoute } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

/** Where `dh dev` and `dh listen` are explained, for a person new to both. */
export const docsPage = "/docs/local-development";

/**
 * The search the local environment's Get started opens with: the way, if
 * the address named one, and the provider only when it names a preset, so
 * nothing typed into the address is carried over. A kept provider implies
 * the provider way, so that way is left out, as `setupLink` does.
 */
export const searchOf = (
  way: Setup.Way | undefined,
  provider: string | undefined,
): { readonly way?: Setup.Way; readonly provider?: string } => {
  const how = way === undefined ? {} : { way };
  const kept =
    provider === "other" ? provider : Setup.providerOf(provider)?.name;
  if (kept === undefined) return how;
  return way === "provider" ? { provider: kept } : { ...how, provider: kept };
};

export const SetupTargetMessage = UiSchema.TaggedEnum({
  ClickedOnMyMachine: {},
  OpenedLocal: { environmentId: EnvironmentId.EnvironmentId },
  FailedOpenLocal: { message: Schema.String },
});

/**
 * Opens the person's own local environment in a workspace, making it the
 * first time. Asked twice, it answers the same one.
 */
export class OpenLocalSetup extends Command.Service<OpenLocalSetup>()(
  "setup/OpenLocal",
  {
    args: { workspaceId: WorkspaceId },
    success: SetupTargetMessage,
    invalidates: () => [PlacesTag],
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId }) =>
        api.environments.local({ params: { workspaceId } }).pipe(
          Effect.match({
            onSuccess: (environment) =>
              SetupTargetMessage.OpenedLocal({
                environmentId: environment.id,
              }),
            onFailure: (error) =>
              SetupTargetMessage.FailedOpenLocal({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const SetupTargetNoDeps = Html.component({
  name: "SetupTarget",
  props: Schema.Struct({
    /** The workspace of the environment shown, where theirs is opened. */
    workspaceId: WorkspaceId,
    /** How the first webhook is sent, from the address, if it says. */
    way: Schema.optional(Setup.Way),
    /** The provider the address names, if any: kept only when known. */
    provider: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    /** Why the local environment could not be opened. */
    error: Schema.NullOr(Schema.String),
  }),
  message: SetupTargetMessage,
  // An old complaint is not worth restoring.
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    ClickedOnMyMachine: ($) =>
      $.evolve({ error: null }).run(
        OpenLocalSetup.make({ workspaceId: $.props.workspaceId }).pipe(
          Command.afterRefetch("10 seconds"),
        ),
      ),
    OpenedLocal: ($, { environmentId }) =>
      $.evolve({ error: null }).run(
        Router.push(
          AppRoute,
          AppRoute.Setup({
            params: { environmentId },
            search: searchOf($.props.way, $.props.provider),
          }),
        ).pipe(Command.asNoop),
      ),
    FailedOpenLocal: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const opening = h.isRunning(OpenLocalSetup);
    return Banner(h, { class: cn("gap-x-3 gap-y-2") })
      .attr("data-slot", "setup-target")
      .children(
        h.div.class(cn("min-w-0 flex-1 basis-60")).children(
          h.div.class(cn("flex items-center gap-1.5")).children(
            h.strong
              .class(cn("font-medium text-foreground"))
              .children("App on localhost?"),
            InfoTip(h, {
              props: {
                text: "Opens your own local environment. The environment menu leads back.",
                label: "About On my machine",
              },
            }),
          ),
          h.p.class(cn("mt-0.5")).children(
            "Forward with ",
            Code(h, {
              class: cn("whitespace-nowrap text-foreground"),
            }).children("dh listen"),
            ", or test offline with ",
            TextLink(h, { href: docsPage }).children(
              Code(h, { class: cn("whitespace-nowrap") }).children("dh dev"),
            ),
            ".",
          ),
        ),
        Button(h, {
          variant: "outline",
          size: "sm",
          loading: opening,
          onPress: SetupTargetMessage.ClickedOnMyMachine(),
        })
          .attr("data-slot", "on-my-machine")
          .children(opening ? "Opening…" : "On my machine"),
        model.error !== null &&
          Hint(h, { tone: "destructive", class: cn("basis-full") })
            .attr("role", "alert")
            .children(`Couldn’t open your local environment. ${model.error}`),
      );
  },
});

export const SetupTarget = SetupTargetNoDeps.pipe(
  Component.provide([OpenLocalSetup.layer]),
);
