/**
 * The dashboard's root. It holds the address and the time, asks who is
 * looking, and from the three decides what to show: the way in for someone
 * signed out, wherever they were going, and otherwise the screen the
 * address names.
 *
 * It is also the one place the dashboard tells product analytics anything
 * (`services/Analytics.ts`): each page shown, by its route, and who is
 * looking, by their user id. No page is told before who is looking is
 * known. Errors and the other Commands are read from
 * the message log, not told (`services/AnalyticsLog.ts`).
 */
import {
  Command,
  Component,
  Head,
  Router,
  Subscription,
  UiSchema,
} from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { DateTime, Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Opening } from "#ui/opening";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import {
  Centered,
  CenteredMark,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { isNewPage, Page, pageOf } from "./domain/Analytics.ts";
import { GetViewer } from "./queries/GetViewer.ts";
import { DevicePage } from "./pages/device/DevicePage.ts";
import { EnvironmentPage } from "./pages/EnvironmentPage.ts";
import { HomePage } from "./pages/home/HomePage.ts";
import { InvitationPage } from "./pages/invitations/InvitationPage.ts";
import { SignInPage } from "./pages/signin/SignInPage.ts";
import { AppRoute, href } from "./routes.ts";
import { Analytics } from "./services/Analytics.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },
  Ticked: { now: Schema.DateTimeUtc },
  /** Who is looking was asked, again or for the first time. */
  ChangedViewer: {},
});

/** Tells analytics a page was shown. */
export class RecordPage extends Command.Service<RecordPage>()(
  "analytics/RecordPage",
  { args: { page: Page } },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const analytics = yield* Analytics;
      return ({ page }) => analytics.page(page);
    }),
  );
}

/**
 * Tells analytics who is looking: a person's user id, and nothing else.
 * Then the page they are shown, when it has not been told yet: in one
 * Command, so the page is never recorded before the person is known.
 */
export class Identify extends Command.Service<Identify>()(
  "analytics/Identify",
  { args: { personId: Schema.String, page: Schema.optional(Page) } },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const analytics = yield* Analytics;
      return ({ personId, page }) =>
        page === undefined
          ? analytics.identify(personId)
          : Effect.andThen(analytics.identify(personId), analytics.page(page));
    }),
  );
}

/**
 * Tells analytics nobody is signed in: whoever was is forgotten. Then the
 * page shown, when it has not been told yet, so it is nobody's.
 */
export class Forget extends Command.Service<Forget>()("analytics/Forget", {
  args: { page: Schema.optional(Page) },
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const analytics = yield* Analytics;
      return ({ page }) =>
        page === undefined
          ? analytics.forget
          : Effect.andThen(analytics.forget, analytics.page(page));
    }),
  );
}

/** How often the screens' "5s ago" are brought up to date. */
const tick = "5 seconds";

export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({
    route: AppRoute,
    /** The time when the page was opened. Later times arrive as ticks. */
    startedAt: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({
    route: AppRoute,
    now: Schema.DateTimeUtc,
    /**
     * Whether analytics has been told the page shown. Not until who is
     * looking is known: a browser keeps the last person identified, and a
     * page told before the answer would be recorded as theirs.
     */
    told: Schema.Boolean,
  }),
  message: AppMessage,
  queries: {
    viewer: {
      query: GetViewer,
      args: (_) => ({}),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? AppMessage.ChangedViewer()
          : undefined,
    },
  },
}).make({
  init: ($) => ({
    route: $.props.route,
    now: $.props.startedAt,
    told: false,
  }),
  update: {
    ChangedRoute: ($, { route }) =>
      // Before who is looking is known, the page is told with the answer.
      $.model.told && isNewPage($.model.route, route)
        ? $.evolve({ route }).run(RecordPage.make({ page: pageOf(route) }))
        : $.evolve({ route }),
    Ticked: ($, { now }) => $.evolve({ now }),
    ChangedViewer: ($) => {
      const { viewer } = $.queries;
      if (!AsyncResult.isSuccess(viewer)) {
        return $.model;
      }
      // The page shown, the first time who is looking is answered.
      const page = $.model.told ? {} : { page: pageOf($.model.route) };
      const next = $.evolve({ told: true });
      switch (viewer.value._tag) {
        case "SignedIn":
          return next.run(
            Identify.make({ personId: viewer.value.person.id, ...page }),
          );
        case "SignedOut":
          return next.run(Forget.make(page));
        case "Local":
          // Sign-in is off: there is nobody to know.
          return page.page === undefined
            ? $.model
            : next.run(RecordPage.make({ page: page.page }));
      }
    },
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
                class: cn("w-full"),
              }),
            )
            .attr("href", href(AppRoute.Home()))
            .children(link),
      );

    return AsyncResult.match(h.queries.viewer, {
      onInitial: () => Opening(h),
      onFailure: () =>
        message(
          "Durablehooks could not be reached",
          "Check your connection, then reload this page.",
        ),
      onSuccess: ({ value: viewer }) => {
        if (viewer._tag === "SignedOut") {
          return SignInPage(h, {
            // One way in, kept while the address changes under it: its own
            // addresses name its steps, and any other is where the person
            // was going, kept for when they are in.
            key: "way-in",
            props: {
              route,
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
          case "ConfirmEmail":
          case "ForgotPassword":
          case "ResetPassword":
            return HomePage(h, { key: "home", props: { viewer } });
          // The link in an invitation's mail. With sign-in off there are no
          // accounts to invite, so no invitations: the address is not there.
          case "Invitation":
            return viewer._tag === "SignedIn"
              ? InvitationPage(h, {
                  key: `invitation:${route.params.invitationId}`,
                  props: { route, email: viewer.person.email },
                })
              : message(
                  "Page not found",
                  "There is nothing at this address.",
                  "Open the dashboard",
                );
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
              props: { route, viewer, now },
            });
        }
      },
    });
  },
});

export const App = AppNoDeps.pipe(
  Component.provide([
    GetViewer.layer,
    RecordPage.layer,
    Identify.layer,
    Forget.layer,
  ]),
);
