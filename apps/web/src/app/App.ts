/**
 * The dashboard's root. It holds the address and the time, asks who is
 * looking, and from the three decides what to show: the way in for someone
 * signed out, wherever they were going, and otherwise the screen the
 * address names.
 */
import { Component, Head, Router, Subscription, UiSchema } from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { DateTime, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import {
  Centered,
  CenteredMark,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { GetViewer } from "./queries/GetViewer.ts";
import { DevicePage } from "./pages/device/DevicePage.ts";
import { EnvironmentPage } from "./pages/EnvironmentPage.ts";
import { HomePage } from "./pages/home/HomePage.ts";
import { SignInPage } from "./pages/signin/SignInPage.ts";
import { AppRoute, href } from "./routes.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  Ticked: { now: Schema.DateTimeUtc },
});

/** How often the screens' "5s ago" are brought up to date. */
const tick = "5 seconds";

export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({
    route: AppRoute,
    /** The time when the page was opened. Later times arrive as ticks. */
    startedAt: Schema.DateTimeUtc,
    /** Where the ingest Worker is served, when the page was told. */
    ingestOrigin: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ route: AppRoute, now: Schema.DateTimeUtc }),
  message: AppMessage,
  queries: { viewer: { query: GetViewer, args: () => ({}) } },
}).make({
  init: ($) => ({ route: $.props.route, now: $.props.startedAt }),
  update: {
    ChangedRoute: ($, { route }) => $.evolve({ route }),
    Ticked: ($, { now }) => $.evolve({ now }),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route }),
    ),
    Subscription.make(
      "clock",
      Stream.tick(tick).pipe(
        Stream.mapEffect(() => DateTime.now),
        Stream.map((now) => AppMessage.Ticked({ now })),
      ),
    ),
  ],
  head: () => [
    Head.titleTemplate((title) => `${title} · Durablehooks`),
    HtmlHead.lang("en"),
  ],
  view: (h, { route, now }) => {
    const { ingestOrigin } = h.props;

    const message = (title: string, text: string, link?: string) =>
      Centered(h).children(
        CenteredMark(h),
        CenteredTitle(h).children(title),
        CenteredText(h).children(text),
        link !== undefined &&
          h.a
            .class(
              buttonVariants({
                variant: "outline",
                size: "lg",
                class: "w-full",
              }),
            )
            .attr("href", href(AppRoute.Home()))
            .children(link),
      );

    return AsyncResult.match(h.queries.viewer, {
      onInitial: () =>
        h.div.class(cn("min-h-screen bg-background")).attr("aria-busy", "true"),
      onFailure: () =>
        message(
          "Durablehooks could not be reached",
          "Check your connection, then reload this page.",
        ),
      onSuccess: ({ value: viewer }) => {
        if (viewer._tag === "SignedOut") {
          return SignInPage(h, {
            // One way in, kept while the address changes under it. The
            // address says which form to start on, and no more than that.
            key: "way-in",
            props: {
              initialMode: route._tag === "SignUp" ? "sign-up" : "sign-in",
              ...(route._tag === "Device"
                ? { reason: "Sign in to approve the code from your terminal." }
                : {}),
            },
          });
        }
        switch (route._tag) {
          // Someone signed in has no use for the way in: they are taken to
          // their environment, as from the root.
          case "Home":
          case "SignIn":
          case "SignUp":
            return HomePage(h, { key: "home", props: { viewer } });
          case "Device":
            return viewer._tag === "SignedIn"
              ? DevicePage(h, {
                  key: `device:${route.search.user_code ?? ""}`,
                  props: { route, email: viewer.person.email },
                })
              : message(
                  "Nothing to approve",
                  "This stack runs with sign-in off, so dh needs no login: use it with --local.",
                  "Open the dashboard",
                );
          case "NotFound":
            return message(
              "Page not found",
              "There is nothing at this address.",
              "Open the dashboard",
            );
          default:
            return EnvironmentPage(h, {
              // One shell per environment: its menus and its find box start
              // over in another, and stay as they are from tab to tab.
              key: route.params.environmentId,
              props: { route, viewer, now, ingestOrigin },
            });
        }
      },
    });
  },
});

export const App = AppNoDeps.pipe(Component.provide(GetViewer.layer));
