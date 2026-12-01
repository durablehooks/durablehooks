/**
 * The use cases of alerts inside an environment: choosing who is told,
 * hearing its issues open and resolve, deciding by the rate rule what to
 * tell (`RateRule.ts`), and handing each alert off to be sent, one message
 * per channel (`AlertQueue`). Nothing here sends: the alerter Worker does,
 * from the queue.
 *
 * **Never in the way.** `heard` is told of issues after the attempt that
 * opened or resolved them is stored, and `due` runs on the object's alarm.
 * Neither fails, whatever fails inside: a setting, a record or a hand-off
 * that cannot be made is logged at warning level and the alert is not
 * sent. The hand-off is bounded (`handOffTimeout`), so a queue in trouble
 * costs an attempt a second at most.
 *
 * **The webhook** is a secret: given `Redacted`, checked (`WebhookUrl`),
 * encrypted with this context's `Cipher` under the environment's own key,
 * and decrypted only for the alerter, at send time (`webhookUrl`). What is
 * kept beside it, and shown, is its host and last four. Re-encrypting it
 * under the secrets key now in use is `reseal`, which the object runs with
 * the signatures context's own, for a rotation of that key.
 *
 * **Recorded, then handed off.** What was told is recorded before the
 * alert goes on the queue, so a hand-off that fails leaves the rate rule as
 * if it was sent: a destination is never told twice for want of a queue.
 */
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import {
  Array as Arr,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Result,
} from "effect";
import { SecureRandom } from "effect/crypto";
import {
  type Alert,
  type AlertIssue,
  AlertMessage,
  type IssueChange,
} from "../domain/Alert.ts";
import * as AlertId from "../domain/AlertId.ts";
import type { AlertSettings, Channel } from "../domain/AlertSettings.ts";
import * as RateRule from "../domain/RateRule.ts";
import * as WebhookUrl from "../domain/WebhookUrl.ts";
import { AlertQueue } from "./AlertQueue.ts";
import { AlertSettingsRepository } from "./AlertSettingsRepository.ts";
import { AlertState } from "./AlertState.ts";
import { AlertsWakeup } from "./AlertsWakeup.ts";
import {
  type AlertsKeyUnavailable,
  Cipher,
  type WebhookUnreadable,
} from "./Cipher.ts";
import { LiveIssues } from "./LiveIssues.ts";
import { NothingToAlert } from "./NothingToAlert.ts";

/** How long a hand-off may take before the alerts are given up on. */
export const handOffTimeout = Duration.seconds(1);

/** What re-encrypting the webhook did: counts, as `Secrets.reseal` says. */
export interface Resealed {
  readonly resealed: number;
  readonly unreadable: number;
}

/** What a change of the webhook says. */
export interface WebhookSetting {
  readonly environmentId: EnvironmentId;
  readonly url: Redacted.Redacted<string>;
  /** A short label of who asked, as a secret's setter is labelled. */
  readonly setBy: string;
}

export class Alerts extends Context.Service<
  Alerts,
  {
    /** Who is told now: never the webhook's address. */
    readonly settings: Effect.Effect<AlertSettings, PersistenceError>;

    /** Mails the workspace's members, or stops; answers the settings. */
    readonly setMail: (
      on: boolean,
    ) => Effect.Effect<AlertSettings, PersistenceError>;

    /** Sets the webhook, in place of any; answers the settings. */
    readonly setWebhook: (
      setting: WebhookSetting,
    ) => Effect.Effect<
      AlertSettings,
      WebhookUrl.InvalidWebhookUrl | AlertsKeyUnavailable | PersistenceError
    >;

    /** Removes the webhook, if one is set; answers the settings. */
    readonly removeWebhook: Effect.Effect<AlertSettings, PersistenceError>;

    /** The webhook's address, decrypted, for the alerter alone. */
    readonly webhookUrl: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      Option.Option<Redacted.Redacted<string>>,
      AlertsKeyUnavailable | WebhookUnreadable | PersistenceError
    >;

    /** Hears issues open and resolve. Never fails. */
    readonly heard: (
      environmentId: EnvironmentId,
      changes: ReadonlyArray<IssueChange>,
    ) => Effect.Effect<void>;

    /**
     * Tells the issues held whose window is over, and asks to be woken for
     * the next. For the alarm. Never fails.
     */
    readonly due: (environmentId: EnvironmentId) => Effect.Effect<void>;

    /** Asks to be woken for the issues held, if any. Never fails. */
    readonly schedule: Effect.Effect<void>;

    /**
     * Hands off a test alert to everyone who is told; answers how it
     * leaves. With nobody to tell, `NothingToAlert`.
     */
    readonly test: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<
      ReadonlyArray<Channel>,
      NothingToAlert | PersistenceError
    >;

    /** Re-encrypts the webhook under the key the cipher now seals with. */
    readonly reseal: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<Resealed, AlertsKeyUnavailable | PersistenceError>;
  }
>()("@durablehooks/alerts/application/Alerts") {
  static readonly layer = Layer.effect(
    Alerts,
    Effect.gen(function* () {
      const repository = yield* AlertSettingsRepository;
      const state = yield* AlertState;
      const cipher = yield* Cipher;
      const queue = yield* AlertQueue;
      const wakeup = yield* AlertsWakeup;
      const live = yield* LiveIssues;
      const random = yield* SecureRandom.SecureRandom;

      const settings = repository.get;

      /** One message per channel, each with an identifier of its own. */
      const messagesOf = (
        environmentId: EnvironmentId,
        alert: Alert,
        channels: ReadonlyArray<Channel>,
        at: DateTime.Utc,
      ) =>
        Effect.forEach(channels, (channel) =>
          Effect.map(
            AlertId.generate.pipe(
              Effect.provideService(SecureRandom.SecureRandom, random),
            ),
            (id) => new AlertMessage({ id, environmentId, channel, at, alert }),
          ),
        );

      /** Puts messages on the queue, bounded; never fails. */
      const handOff = (messages: ReadonlyArray<AlertMessage>) =>
        messages.length === 0
          ? Effect.void
          : queue.send(messages).pipe(
              Effect.timeoutOrElse({
                duration: handOffTimeout,
                orElse: () => Effect.fail("the queue did not take it in time"),
              }),
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "alerts could not be handed off; they are not sent",
                  cause,
                ),
              ),
              Effect.annotateLogs("durablehooks.alert.count", messages.length),
            );

      /**
       * Tells `issues` of one destination at `now`, if its window allows:
       * with every issue of the destination held and still live. Answers the
       * messages, and records what was told; or holds them until the window
       * is over, and asks to be woken then.
       */
      const open = (
        environmentId: EnvironmentId,
        destination: string,
        issues: ReadonlyArray<AlertIssue>,
        channels: ReadonlyArray<Channel>,
        now: DateTime.Utc,
      ) =>
        Effect.gen(function* () {
          const earlier = yield* state.claimOpening(
            destination,
            now,
            DateTime.subtractDuration(now, RateRule.window),
          );
          if (Option.isSome(earlier)) {
            const until = RateRule.windowEnds(earlier.value);
            for (const issue of issues) {
              yield* state.hold(issue, until);
            }
            yield* wakeup.noLaterThan(until);
            return [];
          }
          // Issues of the destination held from before: their window is
          // over too, or this one could not have been claimed.
          const held = (yield* state.held).filter(
            (row) =>
              row.issue.destination === destination &&
              !issues.some((issue) => issue.issueId === row.issue.issueId),
          );
          const stillLive: Array<AlertIssue> = [];
          for (const row of held) {
            const found = yield* live.find(row.issue.issueId);
            if (Option.isSome(found)) {
              stillLive.push(found.value);
            }
          }
          const told = [...issues, ...stillLive];
          yield* state.forget(
            held
              .filter(
                (row) =>
                  !stillLive.some(
                    (issue) => issue.issueId === row.issue.issueId,
                  ),
              )
              .map((row) => row.issue.issueId),
          );
          yield* state.told(told);
          if (!Arr.isArrayNonEmpty(told)) {
            return [];
          }
          return yield* messagesOf(
            environmentId,
            { _tag: "Opened", issues: told },
            channels,
            now,
          );
        });

      const heard = Effect.fn("Alerts.heard")(
        function* (
          environmentId: EnvironmentId,
          changes: ReadonlyArray<IssueChange>,
        ) {
          if (changes.length === 0) {
            return;
          }
          const { channels } = yield* settings;
          const now = yield* DateTime.now;
          const out: Array<AlertMessage> = [];
          for (const change of changes) {
            const issue = change.issue;
            if (change._tag === "IssueOpened") {
              // Nobody to tell: nothing is recorded, and its resolving is
              // told to nobody either.
              if (channels.length === 0) {
                continue;
              }
              out.push(
                ...(yield* open(
                  environmentId,
                  issue.destination,
                  [issue],
                  channels,
                  now,
                )),
              );
              continue;
            }
            const standing = yield* state.standing(issue.issueId);
            if (Option.isNone(standing)) {
              continue;
            }
            yield* state.forget([issue.issueId]);
            if (standing.value.standing === "told" && channels.length > 0) {
              out.push(
                ...(yield* messagesOf(
                  environmentId,
                  {
                    _tag: "Resolved",
                    // Its counts as it was resolved, and when it started as
                    // it was heard open.
                    issue: {
                      ...issue,
                      startedAt: standing.value.issue.startedAt,
                    },
                    resolvedAt: change.resolvedAt,
                    byHand: change.byHand,
                  },
                  channels,
                  now,
                )),
              );
            }
          }
          yield* Effect.annotateCurrentSpan(
            "durablehooks.alert.count",
            out.length,
          );
          yield* handOff(out);
        },
        Effect.catchCause((cause) =>
          Effect.logWarning("issues could not be alerted", cause),
        ),
      );

      const schedule = Effect.gen(function* () {
        const next = RateRule.nextWake(
          (yield* state.held).map((row) => row.until),
        );
        if (next !== null) {
          yield* wakeup.noLaterThan(next);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not ask to be woken for alerts", cause),
        ),
      );

      const due = Effect.fn("Alerts.due")(
        function* (environmentId: EnvironmentId) {
          const held = yield* state.held;
          if (held.length === 0) {
            return;
          }
          const { channels } = yield* settings;
          const now = yield* DateTime.now;
          const destinations = new Map<string, Array<AlertIssue>>();
          const later: Array<DateTime.Utc> = [];
          for (const row of held) {
            if (DateTime.isLessThan(now, row.until)) {
              later.push(row.until);
              continue;
            }
            const issues = destinations.get(row.issue.destination) ?? [];
            issues.push(row.issue);
            destinations.set(row.issue.destination, issues);
          }
          const out: Array<AlertMessage> = [];
          for (const [destination, issues] of destinations) {
            // Each as it stands now; one resolved meanwhile is dropped.
            const stillLive: Array<AlertIssue> = [];
            for (const issue of issues) {
              const found = yield* live.find(issue.issueId);
              if (Option.isSome(found)) {
                stillLive.push(found.value);
              }
            }
            yield* state.forget(issues.map((issue) => issue.issueId));
            if (stillLive.length === 0 || channels.length === 0) {
              continue;
            }
            out.push(
              ...(yield* open(
                environmentId,
                destination,
                stillLive,
                channels,
                now,
              )),
            );
          }
          const next = RateRule.nextWake(later);
          if (next !== null) {
            yield* wakeup.noLaterThan(next);
          }
          yield* handOff(out);
        },
        Effect.catchCause((cause) =>
          Effect.logWarning("held alerts could not be told", cause),
        ),
      );

      const setMail = Effect.fn("Alerts.setMail")(function* (on: boolean) {
        yield* repository.setMail(on);
        return yield* settings;
      });

      const setWebhook = Effect.fn("Alerts.setWebhook")(function* (
        setting: WebhookSetting,
      ) {
        const read = WebhookUrl.read(setting.url);
        if (Result.isFailure(read)) {
          return yield* read.failure;
        }
        const sealed = yield* cipher.encrypt(
          setting.environmentId,
          read.success.url,
        );
        yield* repository.setWebhook(sealed, {
          ...read.success.shown,
          setAt: yield* DateTime.now,
          setBy: setting.setBy,
        });
        return yield* settings;
      });

      const removeWebhook = Effect.gen(function* () {
        yield* repository.removeWebhook;
        return yield* settings;
      }).pipe(Effect.withSpan("Alerts.removeWebhook"));

      // Not a span of its own: nothing of the address is to be traced.
      const webhookUrl = (environmentId: EnvironmentId) =>
        Effect.gen(function* () {
          const sealed = yield* repository.sealedWebhook;
          if (Option.isNone(sealed)) {
            return Option.none<Redacted.Redacted<string>>();
          }
          return Option.some(
            yield* cipher.decrypt(environmentId, sealed.value),
          );
        });

      const test = Effect.fn("Alerts.test")(function* (
        environmentId: EnvironmentId,
      ) {
        const { channels } = yield* settings;
        if (channels.length === 0) {
          return yield* new NothingToAlert({});
        }
        const messages = yield* messagesOf(
          environmentId,
          { _tag: "Test" },
          channels,
          yield* DateTime.now,
        );
        // A person is waiting on this one: a queue that does not take it
        // is a failure they are told of.
        yield* queue.send(messages).pipe(
          Effect.mapError(
            (error) =>
              new PersistenceError({
                operation: "Alerts.test",
                cause: `the alerts queue did not take the test: ${String(error.cause)}`,
              }),
          ),
        );
        return channels;
      });

      const reseal = Effect.fn("Alerts.reseal")(function* (
        environmentId: EnvironmentId,
      ) {
        const sealed = yield* repository.sealedWebhook;
        if (
          Option.isNone(sealed) ||
          sealed.value.keyVersion === cipher.sealingVersion
        ) {
          return { resealed: 0, unreadable: 0 };
        }
        const opened = yield* cipher
          .decrypt(environmentId, sealed.value)
          .pipe(Effect.result);
        if (Result.isFailure(opened)) {
          if (opened.failure._tag === "WebhookUnreadable") {
            return { resealed: 0, unreadable: 1 };
          }
          return yield* opened.failure;
        }
        const next = yield* cipher.encrypt(environmentId, opened.success);
        const wrote = yield* repository.replaceSealed(sealed.value, next);
        return { resealed: wrote ? 1 : 0, unreadable: 0 };
      });

      return Alerts.of({
        settings,
        setMail,
        setWebhook,
        removeWebhook,
        webhookUrl,
        heard,
        due,
        schedule,
        test,
        reseal,
      });
    }),
  );
}
