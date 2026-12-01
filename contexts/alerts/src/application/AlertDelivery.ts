/**
 * The alerter's use case: sends one alert message by its channel.
 *
 * - **Mail**: to each member the directory has for the environment now
 *   (`Audience`), one mail each, worded for them (`Wording.mail`). With no
 *   mailer (a deployment that sends no mail), no members, or an
 *   environment the directory no longer has, nothing is sent and the
 *   message is done. A mail not taken fails the message, which is tried
 *   again whole: a member already mailed may be mailed again then.
 * - **Webhook**: the address is asked of the environment now
 *   (`WebhookUrls`), so a webhook removed since is posted nothing and one
 *   replaced is posted at its new address; then posted (`WebhookPoster`).
 *
 * The links in an alert are to the dashboard, at the web origin the stack
 * binds; with none (while the stack is planned), an alert links nowhere.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Context, Effect, Layer, Option } from "effect";
import type { AlertMessage } from "../domain/Alert.ts";
import * as Wording from "../domain/Wording.ts";
import { AlertMailer } from "./AlertMailer.ts";
import { Audience } from "./Audience.ts";
import { NotSentNow, type Refused } from "./SendFailures.ts";
import { WebhookPoster } from "./WebhookPoster.ts";
import { WebhookUrls } from "./WebhookUrls.ts";

/** Where an environment's issue and alert settings are in the dashboard. */
export const links = (
  webOrigin: Option.Option<string>,
  environmentId: EnvironmentId,
) =>
  Option.match(webOrigin, {
    onNone: () => ({
      issueLink: () => null,
      settingsLink: null,
    }),
    onSome: (origin) => {
      const environment = `${origin}/app/env/${encodeURIComponent(environmentId)}`;
      return {
        issueLink: (issueId: string) =>
          `${environment}/issues?issue=${encodeURIComponent(issueId)}`,
        settingsLink: `${environment}/settings?section=alerts`,
      };
    },
  });

export class AlertDelivery extends Context.Service<
  AlertDelivery,
  {
    readonly deliver: (
      message: AlertMessage,
    ) => Effect.Effect<void, NotSentNow | Refused>;
  }
>()("@durablehooks/alerts/application/AlertDelivery") {
  /** With the web origin the dashboard is at, if the stack bound one. */
  static readonly layer = (webOrigin: Option.Option<string>) =>
    Layer.effect(
      AlertDelivery,
      Effect.gen(function* () {
        const audience = yield* Audience;
        const urls = yield* WebhookUrls;
        const poster = yield* WebhookPoster;
        const mailer = yield* Effect.serviceOption(AlertMailer);

        const deliver = Effect.fn("AlertDelivery.deliver")(function* (
          message: AlertMessage,
        ) {
          yield* Effect.annotateCurrentSpan({
            "durablehooks.alert.id": message.id,
            "durablehooks.alert.channel": message.channel,
            "durablehooks.alert.kind": message.alert._tag,
            "durablehooks.environment.id": message.environmentId,
          });
          const found = yield* audience.of(message.environmentId);
          if (Option.isNone(found)) {
            yield* Effect.logInfo(
              "an alert's environment is no longer in the directory; it is dropped",
            );
            return;
          }
          const context: Wording.Context = {
            environment: found.value.environment,
            workspace: found.value.workspace,
            ...links(webOrigin, message.environmentId),
          };
          if (message.channel === "webhook") {
            const url = yield* urls.of(message.environmentId);
            if (Option.isNone(url)) {
              yield* Effect.logInfo(
                "an alert's webhook was removed before it was sent",
              );
              return;
            }
            yield* poster.post(
              url.value,
              Wording.webhook(message.alert, context),
            );
            return;
          }
          if (Option.isNone(mailer)) {
            yield* Effect.logInfo(
              "an alert by mail on a deployment that sends no mail; it is dropped",
            );
            return;
          }
          const members = found.value.members;
          yield* Effect.annotateCurrentSpan(
            "durablehooks.alert.recipients",
            members.length,
          );
          let failed = 0;
          for (const to of members) {
            yield* mailer.value
              .send({ to, ...Wording.mail(message.alert, context, to) })
              .pipe(
                Effect.catch((error) =>
                  Effect.logWarning(
                    "an alert could not be mailed to a member",
                    error.reason,
                  ).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        failed += 1;
                      }),
                    ),
                  ),
                ),
              );
          }
          if (failed > 0) {
            return yield* new NotSentNow({
              reason: `${failed} of ${members.length} mails were not taken`,
            });
          }
        });

        return AlertDelivery.of({ deliver });
      }),
    );
}
