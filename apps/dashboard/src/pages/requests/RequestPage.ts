/**
 * One request: what was received, exactly as it arrived, and what became
 * of each delivery it was given.
 */
import type { DeliveryDetail } from "@durablehooks/delivery/application/Deliveries";
import type { Attempt } from "@durablehooks/delivery/domain/Attempt";
import type { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CopyButton } from "../../components/CopyButton.ts";
import {
  DeliverySummary,
  Dot,
  failureOf,
  Loading,
  Problem,
} from "../../components/Parts.ts";
import * as Curl from "../../domain/Curl.ts";
import * as Format from "../../domain/Format.ts";
import * as Json from "../../domain/Json.ts";
import { GetRequest, GetRequestDeliveries } from "../../queries/GetRequest.ts";
import { AppRoute, href } from "../../routes.ts";

const RequestRoute = AppRoute.subset(["Request"]);

const Pane = Schema.Literals(["body", "headers"]);

export const RequestPageMessage = UiSchema.TaggedEnum({
  ClickedPane: { pane: Pane },
});

const tokenClass = {
  key: "k",
  string: "s",
  number: "n",
  punctuation: "p",
  space: undefined,
} as const;

/** What a destination's answer says about why an attempt failed. */
const why = (attempt: Attempt): string | null => {
  switch (attempt.outcome._tag) {
    case "Responded": {
      if (attempt.outcome.status >= 200 && attempt.outcome.status < 300) {
        return null;
      }
      const said = Json.text(attempt.outcome.bodyExcerpt)?.trim() ?? "";
      const reason = Format.reason(attempt.outcome.status);
      // The first line of what the destination said is usually the error.
      const line = said.split("\n")[0]?.slice(0, 160) ?? "";
      return [reason, line].filter((part) => part !== "").join(" · ") || null;
    }
    case "Unreachable":
      return attempt.outcome.reason;
    case "TimedOut":
      return `No answer after ${Format.duration(attempt.outcome.afterMillis)}`;
  }
};

export const RequestPageNoDeps = Html.component({
  name: "RequestPage",
  props: Schema.Struct({
    route: RequestRoute,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
  }),
  model: Schema.Struct({ pane: Pane }),
  message: RequestPageMessage,
  queries: {
    request: { query: GetRequest, args: ({ props }) => props.route.params },
    deliveries: {
      query: GetRequestDeliveries,
      args: ({ props }) => props.route.params,
    },
  },
}).make({
  init: () => ({ pane: "body" as const }),
  update: {
    ClickedPane: ($, { pane }) => $.evolve({ pane }),
  },
  head: ({ props }) => [Head.title(props.route.params.requestId)],
  view: (h, model) => {
    const { route, ingest } = h.props;
    const { environmentId, requestId } = route.params;
    const requests = href(AppRoute.Requests({ params: { environmentId } }));

    const attemptLine = (attempt: Attempt) => {
      const explained = why(attempt);
      return h.li
        .key(attempt.id)
        .class(explained === null ? "ok" : "bad")
        .children(
          h.span.children(`Attempt ${attempt.number}`),
          attempt.outcome._tag === "Responded" &&
            h.span.class("code").children(String(attempt.outcome.status)),
          h.span
            .class("muted")
            .children(Format.duration(attempt.durationMillis)),
          h.span.class("spacer"),
          h.span
            .class("faint mono")
            .attr("title", Format.moment(attempt.startedAt))
            .children(Format.clock(attempt.startedAt)),
          explained !== null && h.span.class("why").children(explained),
        );
    };

    const deliveryCard = ({ delivery, attempts }: DeliveryDetail) =>
      h.div
        .key(delivery.id)
        .class("delivery")
        .children(
          h.div
            .class("row")
            .children(
              Dot(h, delivery.status),
              h.b.class("strong").children(delivery.destination),
              h.span.class("spacer"),
              h.span
                .class("muted")
                .children(
                  delivery.status === "pending"
                    ? "Pending"
                    : delivery.status === "delivered"
                      ? attempts.length > 1
                        ? `Delivered on attempt ${attempts.length}`
                        : "Delivered"
                      : "Failed",
                ),
            ),
          h.div.class("url mono").children(delivery.url),
          attempts.length === 0
            ? h.p.class("muted small").children("No attempt has been made yet.")
            : h.ol.class("attempts").children(attempts.map(attemptLine)),
        );

    const body = (request: ReceivedRequest) => {
      const shown = Json.show(request.body);
      switch (shown._tag) {
        case "Empty":
          return h.p.class("state").children("The request had no body.");
        case "Binary":
          return h.p
            .class("state")
            .children(
              `${Format.bytes(shown.size)} that are not text. The CLI prints them as base64: dh requests get ${request.id} --json`,
            );
        case "Json":
          return h.pre.children(
            shown.tokens.map((token, index) =>
              tokenClass[token.kind] === undefined
                ? token.text
                : h.span
                    .key(String(index))
                    .class(tokenClass[token.kind])
                    .children(token.text),
            ),
          );
        case "Text":
          return [
            h.pre.children(shown.text),
            shown.cut &&
              h.p
                .class("state")
                .children(
                  `Only the first ${Format.count(Json.maxShown)} characters are shown.`,
                ),
          ];
      }
    };

    const headers = (request: ReceivedRequest) =>
      h.dl.class("kv").children(
        Object.entries(request.headers)
          .sort(([a], [b]) => a.localeCompare(b))
          .flatMap(([name, value]) => [
            h.dt.key(`${name}:name`).children(name),
            h.dd.key(`${name}:value`).attr("title", value).children(value),
          ]),
      );

    const paneButton = (
      pane: typeof Pane.Type,
      label: string,
      count?: number,
    ) =>
      h.button
        .attrs({
          type: "button",
          "aria-pressed": String(model.pane === pane),
        })
        .class(model.pane === pane && "on")
        .on("click", RequestPageMessage.ClickedPane({ pane }))
        .children(
          label,
          count !== undefined && [
            " ",
            h.span.class("faint").children(String(count)),
          ],
        );

    return h.div.class("page").children(
      h.nav
        .class("crumbs")
        .attr("aria-label", "Breadcrumb")
        .children(
          h.a.attr("href", requests).children("Requests"),
          h.span.class("faint").children("/"),
          h.span.class("mono strong").children(requestId),
          CopyButton(h, {
            key: "id",
            props: { text: requestId, label: "Copy the identifier" },
          }),
        ),
      AsyncResult.match(h.queries.request, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: request }) => {
          const path =
            request.query === ""
              ? request.path
              : `${request.path}?${request.query}`;
          const owed = AsyncResult.isSuccess(h.queries.deliveries)
            ? h.queries.deliveries.value
            : undefined;
          const counts = { pending: 0, delivered: 0, failed: 0 };
          for (const { delivery } of owed ?? []) counts[delivery.status] += 1;

          return [
            h.div.class("head").children(
              h.h1.children(
                h.span.class("method").children(request.method),
                path,
              ),
              request.source !== null &&
                h.span.class("tag").children(request.source),
              h.span.class("spacer"),
              CopyButton(h, {
                key: "curl",
                props: {
                  text: Curl.command(`${ingest}${path}`, request),
                  label: "Copy this request as a curl command",
                  caption: "Copy as cURL",
                },
              }),
            ),
            h.dl
              .class("meta")
              .children(
                h.div.children(
                  h.dt.children("Received"),
                  h.dd.children(Format.moment(request.receivedAt)),
                ),
                h.div.children(
                  h.dt.children("Deliveries"),
                  h.dd.children(
                    owed === undefined ? "…" : DeliverySummary(h, counts),
                  ),
                ),
                h.div.children(
                  h.dt.children("Size"),
                  h.dd.children(
                    [
                      Format.bytes(request.body.byteLength),
                      request.headers["content-type"],
                    ]
                      .filter((part) => part !== undefined)
                      .join(" · "),
                  ),
                ),
                h.div.children(
                  h.dt.children("Source"),
                  h.dd.children(request.source ?? "None"),
                ),
              ),
            h.div.class("detail").children(
              h.section.class("card").children(
                h.header.children(h.h2.children("Deliveries")),
                AsyncResult.match(h.queries.deliveries, {
                  onInitial: () => Loading(h),
                  onFailure: (failed) => Problem(h, failureOf(failed)),
                  onSuccess: ({ value }) =>
                    value.length === 0
                      ? h.div.class("state").children(
                          h.strong.children("Sent nowhere"),
                          h.p.children(
                            request.source === null
                              ? "The path names no source, so no connection could match it."
                              : `No connection sent "${request.source}" anywhere when this arrived.`,
                          ),
                          h.a
                            .class("btn")
                            .attr(
                              "href",
                              href(
                                AppRoute.Connections({
                                  params: { environmentId },
                                }),
                              ),
                            )
                            .children("See connections"),
                        )
                      : value.map(deliveryCard),
                }),
              ),
              h.section.class("card").children(
                h.header.children(
                  h.div
                    .class("subtabs")
                    .children(
                      paneButton("body", "Body"),
                      paneButton(
                        "headers",
                        "Headers",
                        Object.keys(request.headers).length,
                      ),
                    ),
                  model.pane === "body" &&
                    Json.text(request.body) !== null &&
                    request.body.byteLength > 0 &&
                    CopyButton(h, {
                      key: "body",
                      props: {
                        text: Json.text(request.body) ?? "",
                        label: "Copy the body",
                      },
                    }),
                ),
                model.pane === "body" ? body(request) : headers(request),
              ),
            ),
          ];
        },
      }),
    );
  },
});

export const RequestPage = RequestPageNoDeps.pipe(
  Component.provide([GetRequest.layer, GetRequestDeliveries.layer]),
);
