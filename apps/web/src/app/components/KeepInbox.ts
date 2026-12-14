/** The HttpOnly reader stays on /inbox. The dashboard only sees the public
 * address. An explicit Keep click carries across sign-in in the same tab.
 * Multiple environments still require the person to choose where it goes. */
import { Address, Offer, offer, sourceOf } from "@durablehooks/api/GuestInbox";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, Query, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";

const Events = UiSchema.TaggedEnum({ Preferred: { address: Address } });
const preference = (id: string) => "dh.capture." + id;
const readPreference = (id: string) => {
  try {
    return Schema.decodeUnknownOption(Address)(
      sessionStorage.getItem(preference(id)),
    );
  } catch {
    return Option.none<typeof Address.Type>();
  }
};
const requested = (url: string) => {
  try {
    return sessionStorage.getItem("dh.keep") === url;
  } catch {
    return false;
  }
};
class GetOffer extends Query.Service<GetOffer>()("inbox/GetOffer", {
  args: { environmentId: EnvironmentId },
  success: Schema.Struct({
    inbox: Schema.NullOr(Offer),
    preferred: Schema.NullOr(Address),
    requested: Schema.Boolean,
  }),
  error: Schema.Never,
  staleTime: "0 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return ({ environmentId }) =>
        client.get(offer).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? response.json.pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(Offer)),
                )
              : Effect.succeed(null),
          ),
          Effect.orElseSucceed(() => null),
          Effect.map((inbox) => ({
            inbox,
            preferred: Option.getOrNull(readPreference(environmentId)),
            requested: !!inbox && requested(inbox.url),
          })),
        );
    }),
  );
}

export const Message = UiSchema.TaggedEnum({
  ClickedKeep: {},
  Loaded: {},
  Kept: { address: Address },
  Failed: {},
  Dismissed: {},
});
export class Claim extends Command.Service<Claim>()("inbox/Claim", {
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
            Effect.map((response) => {
              if (response.status !== 204) return Message.Failed();
              try {
                sessionStorage.removeItem("dh.keep");
                sessionStorage.setItem(preference(environmentId), address);
              } catch {
                /* The server binding is permanent regardless of this tab's display preference. */
              }
              return Message.Kept({ address });
            }),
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
    single: Schema.Boolean,
  }),
  model: Schema.Struct({
    attempted: Schema.Boolean,
    dismissed: Schema.Boolean,
    failed: Schema.Boolean,
    source: Schema.NullOr(Schema.String),
  }),
  restore: false,
  message: Message,
  events: Events,
  queries: {
    offer: {
      query: GetOffer,
      args: ({ props }) => ({ environmentId: props.environmentId }),
      onChange: () => Message.Loaded(),
    },
  },
}).make({
  init: () => ({
    attempted: false,
    dismissed: false,
    failed: false,
    source: null,
  }),
  update: {
    Loaded: ($) => {
      const offer = $.queries.offer;
      if (!AsyncResult.isSuccess(offer) || offer.waiting || $.model.source)
        return $.model;
      const { preferred, inbox, requested } = offer.value;
      if (
        $.props.single &&
        inbox &&
        requested &&
        !$.model.attempted &&
        !$.model.dismissed
      )
        return $.evolve({ attempted: true }).run(
          Claim.make({
            environmentId: $.props.environmentId,
            address: inbox.address,
          }),
        );
      return preferred
        ? $.emit(Events.Preferred({ address: preferred }))
        : $.model;
    },
    ClickedKeep: ($) => {
      const inbox = $.queries.offer;
      return AsyncResult.isSuccess(inbox) &&
        inbox.value.inbox &&
        !$.model.source
        ? $.evolve({ failed: false }).run(
            Claim.make({
              environmentId: $.props.environmentId,
              address: inbox.value.inbox.address,
            }),
          )
        : $.model;
    },
    Kept: ($, { address }) =>
      $.evolve({ source: sourceOf(address) }).emit(
        Events.Preferred({ address }),
      ),
    Failed: ($) => $.evolve({ failed: true }),
    Dismissed: ($) => $.evolve({ dismissed: true }),
  },
  view: (h, model) => {
    const result = h.queries.offer;
    const inbox = AsyncResult.isSuccess(result) ? result.value.inbox : null;
    if (
      !model.failed &&
      !model.source &&
      h.props.single &&
      AsyncResult.isSuccess(result) &&
      result.value.requested
    )
      return h.div.attr("hidden", "");
    if (model.dismissed || (!model.source && !inbox))
      return h.div.attr("hidden", "");
    return h.div
      .class(
        cn(
          "mb-4 flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-4 text-sm",
        ),
      )
      .children(
        h.div
          .class(cn("min-w-0 flex-1 basis-64 space-y-1"))
          .children(
            h.p
              .class(cn("font-medium"))
              .children(
                model.source
                  ? "Your URL is now permanent"
                  : "Keep your test URL in " + h.props.environment + "?",
              ),
            !model.source &&
              inbox &&
              h.code
                .class(cn("select-all text-xs break-all"))
                .children(inbox.url),
            h.p
              .class(cn("text-muted-foreground"))
              .children(
                model.source
                  ? "New webhooks appear here under " +
                      model.source +
                      ". Your sender needs no changes."
                  : "New requests will be stored in this environment and count toward usage. Test history stays private and expires as scheduled.",
              ),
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
