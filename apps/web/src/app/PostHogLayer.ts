/**
 * The dashboard's product analytics and errors, sent to PostHog: the real
 * `Analytics` service, and a sink for Effect UI's message log that
 * reports Command runs and defects (`services/AnalyticsLog.ts`).
 *
 * `main.ts` loads this module only in a script built with a PostHog
 * project's token (`../Analytics.ts`). Any other script leaves it out,
 * and with it the SDK.
 *
 * The SDK is `posthog-js/no-external`, the build PostHog publishes for
 * sites with a strict content security policy: it loads no script from
 * anywhere. It sends only to this origin, under `Analytics.path`, which the
 * web Worker passes on to PostHog. Everything that would load code, ask
 * PostHog for settings or watch the page on its own is off: session
 * replay, autocapture, heatmaps, surveys, feature flags and remote
 * configuration. What it does send goes through `sanitize` last
 * (`domain/Analytics.ts`). It keeps its identifiers in `localStorage`,
 * never a cookie, which the browser would send with every request to this
 * origin. A person is a profile only once identified.
 *
 * Errors the page itself throws, or promises nobody handled, are reported
 * from the window's own events: the SDK's exception autocapture is one of
 * the scripts it would load.
 */
import { MessageLog } from "@effect/ui";
import { Context, Effect, Layer } from "effect";
import { posthog } from "posthog-js/no-external";
import * as Setting from "../Analytics.ts";
import { pathOfPage, sanitize } from "./domain/Analytics.ts";
import { Analytics } from "./services/Analytics.ts";
import { errorOf, makeReader, type Report } from "./services/AnalyticsLog.ts";

const send = (report: Report): void => {
  switch (report._tag) {
    case "CommandRan":
      posthog.capture("command ran", {
        command: report.command,
        outcome: report.outcome,
        result: report.result,
      });
      return;
    case "Defect":
      posthog.captureException(report.error, {
        ui_component: report.where.component,
        ui_failed_in: report.where.in,
        ui_path: report.where.path,
      });
      return;
  }
};

/** Starts the SDK, and stops it again with the page's scope. */
const start = (key: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      posthog.init(key, {
        api_host: `${globalThis.location.origin}${Setting.path}`,
        persistence: "localStorage",
        person_profiles: "identified_only",
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        capture_performance: false,
        capture_exceptions: false,
        rageclick: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_product_tours: true,
        disable_conversations: true,
        disable_web_experiments: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        disable_capture_url_hashes: true,
        save_referrer: false,
        save_campaign_params: false,
        mask_personal_data_properties: true,
        before_send: (event) => (event === null ? null : sanitize(event)),
      });
      const onError = (event: ErrorEvent) =>
        posthog.captureException(errorOf(event.error ?? event.message), {
          ui_failed_in: "window",
        });
      const onRejection = (event: PromiseRejectionEvent) =>
        posthog.captureException(errorOf(event.reason), {
          ui_failed_in: "unhandled rejection",
        });
      globalThis.addEventListener("error", onError);
      globalThis.addEventListener("unhandledrejection", onRejection);
      return { onError, onRejection };
    }),
    ({ onError, onRejection }) =>
      Effect.sync(() => {
        globalThis.removeEventListener("error", onError);
        globalThis.removeEventListener("unhandledrejection", onRejection);
      }),
  );

/**
 * The real service and the log's sink, for a project's token. `main.ts`
 * gives the sink to the runtime beside the devtools', if any.
 */
export const layer = (key: string) =>
  Layer.effectContext(
    Effect.gen(function* () {
      yield* start(key);
      const read = makeReader();
      const log: MessageLog.MessageLog = {
        enabled: true,
        // The runtime calls this synchronously, and it must not throw.
        record: (entry) => {
          try {
            for (const report of read(entry)) {
              send(report);
            }
          } catch {
            // Reporting never breaks the page it reports on.
          }
        },
      };
      return Context.make(MessageLog.MessageLog, log).pipe(
        Context.add(
          Analytics,
          Analytics.of({
            page: (page) =>
              Effect.sync(() => {
                // The page's own address, not the address bar's: a page
                // that sends the person on (the home page, to their
                // environment) is told once the address has moved.
                const path = pathOfPage(page);
                posthog.capture("$pageview", {
                  route: page.route,
                  route_pattern: page.pattern,
                  $current_url: `${globalThis.location.origin}${path}`,
                  $pathname: path,
                });
              }),
            identify: (personId) =>
              Effect.sync(() => posthog.identify(personId)),
            forget: Effect.sync(() => {
              // Only someone identified is forgotten: a reset makes a new
              // anonymous visitor, which every signed-out page would do.
              if (posthog.get_property("$user_state") === "identified") {
                posthog.reset();
              }
            }),
          }),
        ),
      );
    }),
  );
