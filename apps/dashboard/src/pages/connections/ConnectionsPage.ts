/**
 * The Connections screen: where each source's webhooks are sent. It is
 * read-only: routing is applied from a config file with `dh apply`.
 */
import type { AppliedRouting } from "@durablehooks/routing/application/Routing";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CopyButton } from "../../components/CopyButton.ts";
import * as Icons from "../../components/Icons.ts";
import { Empty, failureOf, Loading, Problem } from "../../components/Parts.ts";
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

    const banner = (applied: AppliedRouting) =>
      h.div
        .class("banner")
        .children(
          Icons.File(h),
          h.span.children(
            local
              ? [
                  "This environment's routing comes from ",
                  h.span
                    .class("mono strong")
                    .children("durablehooks.config.ts"),
                  ". Edit the file and run ",
                  h.span.class("mono strong").children("dh apply"),
                  ".",
                ]
              : [
                  "Routing is read-only here for now. Set it from a config file with ",
                  h.span.class("mono strong").children("dh apply"),
                  " and an API key for this environment.",
                ],
          ),
          h.span.class("spacer"),
          h.span
            .class("tag")
            .children(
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
        return Empty(
          h,
          "No connections",
          "Received webhooks are stored and sent nowhere until a connection names a destination for their source.",
        );
      }
      return [...bySource].map(([source, destinations]) => {
        const address = `${ingest}/${source}`;
        return h.div
          .key(source)
          .class("conn")
          .children(
            h.div.children(
              h.div.class("name").children(source),
              h.div.class("addr mono").children(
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
            h.div.class("wire").children(Icons.Arrow(h)),
            h.div.children(
              destinations.map((name) => {
                const destination = definition.destinations[name];
                return h.div
                  .key(name)
                  .class("dest")
                  .children(
                    h.div
                      .class("name")
                      .children(
                        name,
                        h.span.class("spacer"),
                        destination?.timeoutSeconds !== undefined &&
                          h.span
                            .class("muted normal")
                            .children(
                              `${destination.timeoutSeconds} s to answer`,
                            ),
                      ),
                    h.div
                      .class("addr mono")
                      .children(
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

    return h.div.class("page").children(
      h.div
        .class("head")
        .children(
          h.div.children(
            h.h1.children("Connections"),
            h.p.children("Where each source's webhooks are sent."),
          ),
        ),
      AsyncResult.match(h.queries.routing, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: applied }) => [
          banner(applied),
          h.div.class("card").children(connections(applied)),
        ],
      }),
    );
  },
});

export const ConnectionsPage = ConnectionsPageNoDeps.pipe(
  Component.provide(GetRouting.layer),
);
