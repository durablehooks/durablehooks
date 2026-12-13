/** The dashboard shares a consenting browser's random ID with the public
 * site. Never identify an account or attach a raw error, URL or message.
 * Only the command and result tags from AnalyticsLog reach this sink. */
import { browserId, offerAnalytics } from "../AnalyticsChoice.ts";
import { milestone } from "../ProductEvents.ts";
import { MessageLog } from "@effect/ui";
import { Context, Effect, Layer } from "effect";
import { posthog } from "posthog-js/no-external";
import * as Setting from "../Analytics.ts";
import { type Page, outgoing } from "./domain/Analytics.ts";
import { Analytics } from "./services/Analytics.ts";
import { makeReader, type Report } from "./services/AnalyticsLog.ts";

const send = (report: Report): void => {
  switch (report._tag) {
    case "CommandRan": {
      posthog.capture("command ran", {
        command: report.command,
        outcome: report.outcome,
        result: report.result,
      });
      const name =
        report.outcome === "ended"
          ? milestone(report.command, report.result)
          : undefined;
      if (name) posthog.capture(name);
      return;
    }
    case "Defect":
      posthog.capture("dashboard defect", {
        ui_component: report.where.component,
        ui_failed_in: report.where.in,
      });
      return;
  }
};

/** Starts the SDK, and stops it again with the page's scope. */
const start = (key: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      let active = false;
      let current: Page | undefined;
      const page = (view: Page) => {
        current = view;
        if (active && browserId())
          posthog.capture("$pageview", {
            route: view.route,
            route_pattern: view.pattern,
          });
      };
      offerAnalytics((id) => {
        posthog.init(key, {
          bootstrap: { distinctID: id, isIdentifiedID: false },
          api_host: `${globalThis.location.origin}${Setting.path}`,
          persistence: "memory",
          person_profiles: "never",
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
          before_send: (event) =>
            event === null || browserId() !== id ? null : outgoing(event),
        });
        active = true;
        if (current) page(current);
      });
      const enabled = () => active && !!browserId();
      const onError = () => {
        if (enabled())
          posthog.capture("dashboard defect", { ui_failed_in: "window" });
      };
      const onRejection = () => {
        if (enabled())
          posthog.capture("dashboard defect", {
            ui_failed_in: "unhandled rejection",
          });
      };
      globalThis.addEventListener("error", onError);
      globalThis.addEventListener("unhandledrejection", onRejection);
      return { onError, onRejection, enabled, page };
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
      const { enabled, page } = yield* start(key);
      const read = makeReader();
      const log: MessageLog.MessageLog = {
        enabled: true,
        // The runtime calls this synchronously, and it must not throw.
        record: (entry) => {
          try {
            if (!enabled()) return;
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
            page: (view) => Effect.sync(() => page(view)),
          }),
        ),
      );
    }),
  );
