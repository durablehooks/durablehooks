/** Install both halves of a route in one reviewed routing write. Pass
 * only names to the view and re-read routing before saving. */
import { preview } from "../../domain/RouteSample.ts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import * as Actions from "@durablehooks/routing/domain/Actions";
import { matchesPreset } from "@durablehooks/routing/domain/Added";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { SourceName, Recipient } from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Card } from "#ui/card";
import { inputVariants } from "#ui/input";
import { Label, Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { CopyButton } from "../../components/CopyButton.ts";
import * as AgentPrompt from "../../domain/AgentPrompt.ts";
import { field } from "../../domain/Form.ts";
import { RoutingTag } from "../../queries/tags.ts";
import { directoryHref, sendingHref } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";

const options = Schema.Struct({
  source: SourceName,
  filter: Actions.filters,
  recipient: Recipient,
  slack: Schema.Boolean,
});
export const RouteMessage = UiSchema.TaggedEnum({
  Preview: { draft: options },
  Edit: {},
  Save: {},
  Done: {},
  Failed: {},
});
const labels = {
  all: "All supported activity",
  workflow_run: "CI and deployment updates",
  failures: "CI and deployment failures",
  pull_request: "Pull requests",
  pull_request_review: "Reviews",
  release: "Releases",
  issues: "Issues",
  star: "Stars",
  fork: "Forks",
};
export const summary = (current: AppliedRouting) => {
  const { definition, version, slackAction } = current;
  const routes = definition.connections.flatMap((c) => {
    const route = Actions.publication(
      definition.destinations[c.destination]?.url ?? "",
    );
    return route
      ? [
          {
            source: c.source,
            ...route,
            name: c.destination,
            targets: definition
              .subscribers(route.recipient, "github.notice")
              .map((t) =>
                Actions.internal(t.url)
                  ? Actions.describe(t.url)
                  : t.destination,
              ),
          },
        ]
      : [];
  });
  const recipients = [
    ...new Set(
      Object.entries(definition.destinations).flatMap(([name, d]) =>
        d.events?.includes("github.notice") && !Actions.internal(d.url)
          ? [name.split(".")[0] ?? ""]
          : [],
      ),
    ),
  ];
  return {
    version,
    routes,
    recipients,
    slackAction,
    sources: definition.sourceNames.filter((name) =>
      matchesPreset(definition.verifyOf(name), "github"),
    ),
  };
};
export const plan = (current: AppliedRouting, draft: typeof options.Type) => {
  const { definition, slackAction } = current;
  const { source, filter, recipient, slack } = draft;
  if (!matchesPreset(definition.verifyOf(source), "github")) return undefined;
  const destination = "github-notice-" + (current.version + 1);
  const targets = definition.subscribers(recipient, "github.notice");
  if (
    Object.hasOwn(definition.destinations, destination) ||
    summary(current).routes.some(
      (r) => r.source === source && r.recipient === recipient,
    )
  )
    return undefined;
  if (slack) {
    if (
      !slackAction ||
      source !== slackAction.source ||
      recipient !== "team" ||
      targets.length ||
      Object.hasOwn(definition.destinations, "team.slack")
    )
      return undefined;
  } else if (!targets.length || targets.some((t) => Actions.internal(t.url)))
    return undefined;
  return Schema.decodeUnknownSync(RoutingDefinition)({
    ...definition,
    destinations: {
      ...definition.destinations,
      [destination]: { url: Actions.publish(recipient, filter) },
      ...(slack && slackAction
        ? {
            "team.slack": {
              url: Actions.slack(slackAction),
              events: ["github.notice"],
            },
          }
        : {}),
    },
    connections: [...definition.connections, { source, destination }],
  });
};
export class Install extends Command.Service<Install>()("routes/Install", {
  args: {
    environmentId: EnvironmentId,
    version: Schema.Int,
    draft: options,
    action: Schema.optional(Actions.Action),
  },
  success: RouteMessage,
  invalidates: () => [RoutingTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, version, draft, action }) =>
        Effect.gen(function* () {
          const params = { environmentId };
          const current = yield* api.routing.get({ params });
          if (
            current.version !== version ||
            (draft.slack &&
              (!action ||
                !current.slackAction ||
                Actions.slack(action) !== Actions.slack(current.slackAction)))
          )
            return RouteMessage.Failed();
          const definition = plan(current, draft);
          if (!definition) return RouteMessage.Failed();
          yield* api.routing.apply({
            params,
            query: {},
            payload: {
              definition,
              expectedVersion: version,
              protectAdditions: true,
            },
          });
          return RouteMessage.Done();
        }).pipe(Effect.catch(() => Effect.succeed(RouteMessage.Failed())));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}
export const RoutesNoDeps = Html.component({
  name: "Routes",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    version: Schema.Int,
    initial: Schema.String,
    slackAction: Schema.optional(Actions.Action),
    sources: Schema.Array(SourceName),
    recipients: Schema.Array(Schema.String),
    routes: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        targets: Schema.Array(Schema.String),
        source: SourceName,
        filter: Actions.filters,
        recipient: Recipient,
      }),
    ),
  }),
  model: Schema.Struct({
    draft: Schema.NullOr(options),
    notice: Schema.String,
  }),
  message: RouteMessage,
  restore: false,
}).make({
  init: () => ({ draft: null, notice: "" }),
  update: {
    Preview: ($, { draft }) =>
      draft.slack &&
      $.props.slackAction &&
      draft.source !== $.props.slackAction.source
        ? $.evolve({
            draft: null,
            notice:
              "Select " + $.props.slackAction.source + " to send to Slack.",
          })
        : $.evolve({ draft, notice: "" }),
    Edit: ($) => $.evolve({ draft: null, notice: "" }),
    Save: ($) =>
      $.model.draft
        ? $.run(
            Install.make({
              environmentId: $.props.environmentId,
              version: $.props.version,
              draft: $.model.draft,
              action: $.props.slackAction,
            }),
          )
        : $.model,
    Done: ($) => $.evolve({ draft: null, notice: "Route created." }),
    Failed: ($) =>
      $.evolve({
        draft: null,
        notice:
          "Route not saved. Check for an existing route, signing secrets or a routing change.",
      }),
  },
  view: (h, { draft, notice }) => {
    const { environmentId, initial, sources, recipients, routes, slackAction } =
      h.props;
    const slack =
      slackAction &&
      sources.includes(slackAction.source) &&
      !routes.some((r) => r.recipient === "team") &&
      !recipients.includes("team")
        ? slackAction
        : undefined;
    const busy = h.isRunning(Install);
    return h.div.class(cn("grid max-w-2xl gap-4")).children(
      routes.map((r) =>
        Card(h, { class: cn("grid gap-2 p-4") })
          .key(r.source + ":" + r.name)
          .children(
            h.strong.children(
              r.source +
                " → " +
                (r.targets.join(", ") || "No active subscriber"),
            ),
            labels[r.filter],
            TextLink(h, { href: sendingHref(environmentId) }).children(
              "View outgoing events",
            ),
          ),
      ),
      Card(h, { class: cn("grid gap-4 p-4") }).children(
        h.div
          .class(cn("flex flex-wrap items-center justify-between gap-2"))
          .children(
            h.h2.class(cn("font-medium")).children("Route GitHub activity"),
            CopyButton(h, {
              props: {
                text: AgentPrompt.setup(environmentId, "route"),
                label: "Copy setup for agent",
                caption: "Copy setup for agent",
              },
            }),
          ),
        notice && h.p.attr("role", "status").children(notice),
        !sources.length
          ? TextLink(h, {
              href: directoryHref(environmentId, "sources"),
            }).children("Connect a verified GitHub source")
          : !slack && !recipients.length
            ? TextLink(h, {
                href: directoryHref(environmentId, "subscribers"),
              }).children("Add a subscriber for github.notice")
            : draft
              ? [
                  h.p.children(
                    draft.source +
                      " · " +
                      labels[draft.filter] +
                      " → github.notice → " +
                      (draft.slack
                        ? "Slack " + slackAction?.channel
                        : draft.recipient),
                  ),
                  h.div
                    .class(cn("rounded-md border p-3"))
                    .children(
                      Hint(h).children("Test with sample data · nothing sent"),
                      h.p.children(
                        preview(
                          draft.filter,
                          draft.slack ? slackAction?.repository : undefined,
                        ),
                      ),
                    ),
                  Hint(h).children(
                    draft.slack
                      ? "Existing destinations stay active. Disable any previous Slack sender before enabling this route."
                      : "Future verified events will go to every matching endpoint.",
                  ),
                  h.div.class(cn("flex gap-2")).children(
                    Button(h, {
                      onPress: RouteMessage.Save(),
                      loading: busy,
                    }).children("Create route"),
                    Button(h, {
                      variant: "outline",
                      props: { disabled: busy },
                      onPress: RouteMessage.Edit(),
                    }).children("Back"),
                  ),
                ]
              : h.form
                  .class(cn("grid gap-3"))
                  .on("submit", ({ entries }) => {
                    const target = field(entries, "target");
                    return RouteMessage.Preview({
                      draft: Schema.decodeUnknownSync(options)({
                        source: field(entries, "source"),
                        filter: field(entries, "filter"),
                        slack: target === "+",
                        recipient: target === "+" ? "team" : target,
                      }),
                    });
                  })
                  .children(
                    Label(h).children(
                      "From",
                      h.select
                        .class(inputVariants())
                        .attr("name", "source")
                        .children(
                          [...sources]
                            .sort(
                              (a, b) =>
                                Number(b === (slack?.source ?? initial)) -
                                Number(a === (slack?.source ?? initial)),
                            )
                            .map((s) =>
                              h.option.key(s).attr("value", s).children(s),
                            ),
                        ),
                    ),
                    Label(h).children(
                      "When",
                      h.select
                        .class(inputVariants())
                        .attr("name", "filter")
                        .children(
                          Object.entries(labels).map(([value, label]) =>
                            h.option
                              .key(value)
                              .attr("value", value)
                              .children(label),
                          ),
                        ),
                    ),
                    Label(h).children(
                      "Send to",
                      h.select
                        .class(inputVariants())
                        .attr("name", "target")
                        .children(
                          slack &&
                            h.option
                              .attr("value", "+")
                              .children(
                                "Slack · " +
                                  slack.channel +
                                  " · " +
                                  slack.repository,
                              ),
                          recipients.map((r) =>
                            h.option
                              .key(r)
                              .attr("value", r)
                              .children("Publish to " + r),
                          ),
                        ),
                    ),
                    Button(h, { props: { type: "submit" } }).children(
                      "Preview route",
                    ),
                  ),
      ),
    );
  },
});
export const Routes = RoutesNoDeps.pipe(Component.provide(Install.layer));
