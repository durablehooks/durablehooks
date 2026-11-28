/**
 * The environments section of Settings: the workspace's environments, and
 * the form that makes another. A new one is opened at once, since it is
 * what the person asked for.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { DisplayName, Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Code } from "#ui/code";
import { Section, SectionHeader } from "#ui/page";
import {
  RowLink,
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { field } from "../../domain/Form.ts";
import * as Format from "../../domain/Format.ts";
import { PlacesTag } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { badName, FormProblem, isDisplayName, NameFields } from "./NameForm.ts";

export const EnvironmentsSectionMessage = UiSchema.TaggedEnum({
  SubmittedEnvironmentForm: { name: Schema.String },
  SucceededCreateEnvironment: { environmentId: EnvironmentId },
  FailedCreateEnvironment: { message: Schema.String },
});

export class CreateEnvironment extends Command.Service<CreateEnvironment>()(
  "places/CreateEnvironment",
  {
    args: { workspaceId: Workspace.fields.id, name: DisplayName },
    success: EnvironmentsSectionMessage,
    invalidates: () => [PlacesTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ workspaceId, name }) =>
        api.environments
          .create({ params: { workspaceId }, payload: { name } })
          .pipe(
            Effect.match({
              onSuccess: (environment) =>
                EnvironmentsSectionMessage.SucceededCreateEnvironment({
                  environmentId: environment.id,
                }),
              onFailure: (error) =>
                EnvironmentsSectionMessage.FailedCreateEnvironment({
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const EnvironmentsSectionNoDeps = Html.component({
  name: "EnvironmentsSection",
  props: Schema.Struct({
    workspace: Workspace,
    /** The environment Settings is open in, marked in the list. */
    environmentId: EnvironmentId,
    environments: Schema.Array(Environment),
  }),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: EnvironmentsSectionMessage,
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    SubmittedEnvironmentForm: ($, { name }) => {
      const trimmed = name.trim();
      return isDisplayName(trimmed)
        ? $.evolve({ error: null }).run(
            CreateEnvironment.make({
              workspaceId: $.props.workspace.id,
              name: trimmed,
            }),
          )
        : $.evolve({ error: badName });
    },
    SucceededCreateEnvironment: ($, { environmentId }) =>
      $.run(
        Router.push(
          AppRoute,
          AppRoute.Overview({ params: { environmentId } }),
        ).pipe(Command.asNoop),
      ),
    FailedCreateEnvironment: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { workspace, environmentId, environments } = h.props;
    return Section(h).children(
      SectionHeader(h, {
        title: "Environments",
        description: `Each environment of ${workspace.name} has its own webhook data, routing, keys and ingest address.`,
      }),
      h.form
        .attr("data-slot", "new-environment-form")
        .class(cn("mb-3 flex max-w-130 gap-2"))
        .on("submit", ({ entries }) =>
          EnvironmentsSectionMessage.SubmittedEnvironmentForm({
            name: field(entries, "name"),
          }),
        )
        .children(
          NameFields(h, {
            placeholder: "Name, such as staging",
            label: "Name of the new environment",
            busy: h.isRunning(CreateEnvironment),
            submit: "Create environment",
          }),
        ),
      FormProblem(h, model.error),
      TableFrame(h).children(
        Table(h).children(
          TableHeader(h).children(
            h.tr.children(
              TableHead(h).children("Name"),
              TableHead(h, { hideBelow: "md" }).children("Identifier"),
              TableHead(h, { align: "end", hideBelow: "sm" }).children(
                "Created",
              ),
            ),
          ),
          TableBody(h).children(
            environments.map((environment) =>
              TableRow(h, { link: true })
                .key(environment.id)
                .children(
                  TableCell(h).children(
                    RowLink(h, {
                      href: href(
                        AppRoute.Overview({
                          params: { environmentId: environment.id },
                        }),
                      ),
                      class: cn("font-medium"),
                    }).children(environment.name),
                    environment.id === environmentId && [
                      " ",
                      Badge(h, { class: cn("ml-1.5 align-middle") }).children(
                        "This one",
                      ),
                    ],
                  ),
                  TableCell(h, {
                    hideBelow: "md",
                    class: cn("text-muted-foreground"),
                  }).children(Code(h).children(environment.id)),
                  TableCell(h, {
                    align: "end",
                    hideBelow: "sm",
                    class: cn("text-muted-foreground"),
                  }).children(Format.day(environment.createdAt)),
                ),
            ),
          ),
        ),
      ),
    );
  },
});

export const EnvironmentsSection = EnvironmentsSectionNoDeps.pipe(
  Component.provide(CreateEnvironment.layer),
);
