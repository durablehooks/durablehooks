/**
 * The only part of the dashboard rendered in the Worker. Only public
 * deployment settings can enter its query cache. The subscription runs
 * in the browser, where the router, viewer and live screens belong.
 */
import { Component, Subscription, UiSchema, type View } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Opening } from "#ui/opening";
import { GetSignInMethods } from "./queries/GetSignInMethods.ts";

const Message = UiSchema.TaggedEnum({ Mounted: {}, Unavailable: {} });

export const launch = <R>(
  dashboard: (
    h: Html.H<typeof Message.Type>,
  ) => View.Content<typeof Message.Type, R>,
) =>
  Html.component({
    name: "Launch",
    model: Schema.Literals(["opening", "unavailable", "mounted"]),
    message: Message,
    restore: false,
    queries: {
      methods: {
        query: GetSignInMethods,
        args: (_) => ({}),
        onChange: (result) =>
          AsyncResult.isFailure(result) ? Message.Unavailable() : undefined,
      },
    },
  })
    .make({
      init: () => "opening" as const,
      update: {
        Mounted: () => "mounted" as const,
        Unavailable: ($) =>
          $.model === "mounted" ? $.model : ("unavailable" as const),
      },
      subscriptions: ({ model }) => [
        model !== "mounted" &&
          Subscription.make("browser", Stream.make(Message.Mounted())),
      ],
      view: (h, model) => (model === "mounted" ? dashboard(h) : Opening(h)),
    })
    .pipe(Component.provide(GetSignInMethods.layer));
