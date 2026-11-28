/**
 * The Connections screen: where each source's webhooks are sent. It is
 * read-only: routing is applied from a config file with `dh apply`.
 */
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Card } from "#ui/card";
import { Code } from "#ui/code";
import {
  Flow,
  FlowAddress,
  FlowArrow,
  FlowEnd,
  FlowName,
  FlowSide,
} from "#ui/flow";
import * as Icons from "#ui/icons";
import { Page, PageHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as Format from "../../domain/Format.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { AppRoute } from "../../routes.ts";

const ConnectionsRoute = AppRoute.subset(["Connections"]);

/** The address without its scheme, as the mockup writes it. */
const bare = (address: string): string => address.replace(/^https?:\/\//, "");

export const ConnectionsPageNoDeps = Html.component({
  name: "ConnectionsPage",
  props: Schema.Struct({
    route: ConnectionsRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** Whether the stack runs with sign-in off, on its developer's machine. */
    local: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    routing: {
      query: GetRouting,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Connections")],
  view: (h) => {
    const { ingest, local, now } = h.props;

    /** A file or a command, named in a sentence. */
    const named = (text: string) =>
      Code(h, { class: cn("font-medium text-foreground") }).children(text);

    const banner = (applied: AppliedRouting) =>
      Banner(h).children(
        Icons.File(h),
        h.span.children(
          local
            ? [
                "This environment's routing comes from ",
                named("durablehooks.config.ts"),
                ". Edit the file and run ",
                named("dh apply"),
                ".",
              ]
            : [
                "Routing is read-only here for now. Set it from a config file with ",
                named("dh apply"),
                " and an API key for this environment.",
              ],
        ),
        h.span.class(cn("flex-1")),
        Badge(h).children(
          applied.appliedAt === null
            ? "Nothing applied yet"
            : `Version ${applied.version} · applied ${Format.ago(now, applied.appliedAt)}`,
        ),
      );

    const connections = (applied: AppliedRouting) => {
      const { definition } = applied;
      const bySource = new Map<string, Array<string>>();
      for (const connection of definition.connections) {
        bySource.set(connection.source, [
          ...(bySource.get(connection.source) ?? []),
          connection.destination,
        ]);
      }
      if (bySource.size === 0) {
        return State(h, {
          title: "No connections",
          text: "Received webhooks are stored and sent nowhere until a connection names a destination for their source.",
        });
      }
      return [...bySource].map(([source, destinations]) => {
        const address = `${ingest}/${source}`;
        return Flow(h)
          .key(source)
          .children(
            FlowSide(h).children(
              FlowName(h).children(source),
              FlowAddress(h).children(
                h.span.attr("title", address).children(bare(address)),
                CopyButton(h, {
                  key: `copy:${source}`,
                  props: {
                    text: address,
                    label: `Copy the address ${source} is sent to`,
                  },
                }),
              ),
            ),
            FlowArrow(h),
            FlowSide(h).children(
              destinations.map((name) => {
                const destination = definition.destinations[name];
                return FlowEnd(h)
                  .key(name)
                  .children(
                    FlowName(h).children(
                      name,
                      h.span.class(cn("flex-1")),
                      destination?.timeoutSeconds !== undefined &&
                        h.span
                          .class(cn("font-normal text-muted-foreground"))
                          .children(
                            `${destination.timeoutSeconds} s to answer`,
                          ),
                    ),
                    FlowAddress(h).children(
                      h.span
                        .attr("title", destination?.url ?? "")
                        .children(destination?.url ?? "?"),
                    ),
                  );
              }),
            ),
          );
      });
    };

    return Page(h).children(
      PageHeader(h, {
        title: "Connections",
        description: "Where each source's webhooks are sent.",
      }),
      AsyncResult.match(h.queries.routing, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: applied }) => [
          banner(applied),
          Card(h).children(connections(applied)),
        ],
      }),
    );
  },
});

export const ConnectionsPage = ConnectionsPageNoDeps.pipe(
  Component.provide(GetRouting.layer),
);
