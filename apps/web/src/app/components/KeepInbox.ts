/** The HttpOnly reader stays on /inbox. The dashboard only sees the public
 * address and asks the user to choose an environment before enabling billing
 * and routing for future requests. */
import { Address, Offer, offer, sourceOf } from "@durablehooks/api/GuestInbox";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, Query, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { AppRoute, href } from "../routes.ts";
import { TextLink } from "#ui/link";
import { Button } from "#ui/button";

class GetOffer extends Query.Service<GetOffer>()("inbox/GetOffer", {
  success: Schema.NullOr(Offer),
  error: Schema.Never,
  staleTime: "0 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return () =>
        client.get(offer).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? response.json.pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(Offer)),
                )
              : Effect.succeed(null),
          ),
          Effect.orElseSucceed(() => null),
        );
    }),
  );
}

const Message = UiSchema.TaggedEnum({
  ClickedKeep: {},
  Kept: { source: Schema.String },
  Failed: {},
  Dismissed: {},
});
class Claim extends Command.Service<Claim>()("inbox/Claim", {
  args: { environmentId: EnvironmentId, address: Address },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return ({ environmentId, address }) =>
        client
          .execute(
            HttpClientRequest.post(offer).pipe(
              HttpClientRequest.setHeaders({
                "x-inbox-address": address,
                "x-environment-id": environmentId,
              }),
            ),
          )
          .pipe(
            Effect.map((response) =>
              response.status === 204
                ? Message.Kept({ source: sourceOf(address) })
                : Message.Failed(),
            ),
            Effect.orElseSucceed(() => Message.Failed()),
          );
    }),
  );
}

export const KeepInboxNoDeps = Html.component({
  name: "KeepInbox",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    environment: Schema.String,
  }),
  model: Schema.Struct({
    dismissed: Schema.Boolean,
    failed: Schema.Boolean,
    source: Schema.NullOr(Schema.String),
  }),
  restore: false,
  message: Message,
  queries: { offer: { query: GetOffer, args: (_) => ({}) } },
}).make({
  init: () => ({ dismissed: false, failed: false, source: null }),
  update: {
    ClickedKeep: ($) => {
      const inbox = $.queries.offer;
      return AsyncResult.isSuccess(inbox) && inbox.value && !$.model.source
        ? $.evolve({ failed: false }).run(
            Claim.make({
              environmentId: $.props.environmentId,
              address: inbox.value.address,
            }),
          )
        : $.model;
    },
    Kept: ($, { source }) => $.evolve({ source }),
    Failed: ($) => $.evolve({ failed: true }),
    Dismissed: ($) => $.evolve({ dismissed: true }),
  },
  view: (h, model) => {
    const inbox = h.queries.offer;
    if (
      model.dismissed ||
      (!model.source && (!AsyncResult.isSuccess(inbox) || !inbox.value))
    )
      return h.div.attr("hidden", "");
    return h.div
      .class(
        cn(
          "mb-4 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-4 text-sm",
        ),
      )
      .children(
        h.div.class(cn("min-w-0 flex-1 basis-64 space-y-1")).children(
          h.p
            .class(cn("font-medium"))
            .children(
              model.source
                ? "Your URL is now permanent"
                : "Keep your test URL in " + h.props.environment + "?",
            ),
          AsyncResult.isSuccess(inbox) &&
            inbox.value &&
            h.code
              .class(cn("select-all text-xs break-all"))
              .children(inbox.value.url),
          h.p
            .class(cn("text-muted-foreground"))
            .children(
              model.source
                ? "New webhooks appear here under " +
                    model.source +
                    ". Your sender needs no changes."
                : "New requests will be stored in this environment and count toward usage. Test history stays private and expires as scheduled.",
            ),
          AsyncResult.isSuccess(inbox) &&
            inbox.value?.sendDraft &&
            TextLink(h, {
              href: href(
                AppRoute.Connections({
                  params: { environmentId: h.props.environmentId },
                  search: { section: "subscribers", draft: "invoice.paid" },
                }),
              ),
            }).children("Review invoice.paid subscriber"),
          model.failed &&
            h.p
              .attr("role", "alert")
              .children(
                "Couldn’t keep this URL. Check your inbox and try again before it expires.",
              ),
        ),
        Button(h, {
          variant: "ghost",
          size: "sm",
          onPress: Message.Dismissed(),
        }).children(model.source ? "Done" : "Dismiss"),
        !model.source &&
          Button(h, {
            size: "sm",
            loading: h.isRunning(Claim),
            onPress: Message.ClickedKeep(),
          }).children("Keep this URL"),
      );
  },
});
export const KeepInbox = KeepInboxNoDeps.pipe(
  Component.provide([GetOffer.layer, Claim.layer]),
);
