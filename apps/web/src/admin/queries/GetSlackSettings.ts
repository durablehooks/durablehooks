import { OperatorSlackSettings } from "@durablehooks/api/AdminApi";
import { Query } from "@effect/ui";
import { Effect, Layer } from "effect";
import { AdminClient } from "../services/AdminClient.ts";
import * as Failure from "../services/Failure.ts";
import { SlackSettingsTag } from "./tags.ts";

/**
 * Slack, as the Settings screen shows it: which workspace and bot the app's
 * token is, or why Slack could not say; the channels it can see; and the
 * channels chosen. Slack is asked each time the Worker answers, so a
 * channel made or the app invited there shows once this is read again:
 * when it is stale, or when asked.
 */
export class GetSlackSettings extends Query.Service<GetSlackSettings>()(
  "settings/GetSlackSettings",
  {
    args: {},
    success: OperatorSlackSettings,
    error: Failure.Failure,
    staleTime: "10 seconds",
    tags: [SlackSettingsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return () => api.settings.slack().pipe(Effect.mapError(Failure.from));
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}
