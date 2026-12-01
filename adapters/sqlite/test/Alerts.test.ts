/**
 * Alerts inside an environment, run for real against SQLite in memory and
 * the real cipher (`AlertsCipher`) on test keys: only the queue, the
 * wake-up and the delivery context's live issues are stand-ins.
 *
 * - who is told: mail, the webhook (stored sealed, shown by its host and
 *   last four, decrypted only by `webhookUrl`), a refused address;
 * - nobody to tell: nothing handed off, nothing recorded, and its
 *   resolving told to nobody either;
 * - an issue opened and resolved: a message per channel, each;
 * - the rate rule: a second issue of a destination within 15 minutes is
 *   held, and told when the window is over as it stands then; one resolved
 *   while held is never told; a destination that recovers and fails again
 *   within the window is told once the window is over; another destination
 *   is told at once;
 * - a queue that does not take them: nothing fails, and what was told is
 *   recorded as told;
 * - a test alert; a rotation of the secrets key re-encrypts the webhook.
 */
import { describe, expect } from "bun:test";
import {
  AlertQueue,
  AlertQueueError,
} from "@durablehooks/alerts/application/AlertQueue";
import { Alerts } from "@durablehooks/alerts/application/Alerts";
import { AlertsWakeup } from "@durablehooks/alerts/application/AlertsWakeup";
import { Cipher } from "@durablehooks/alerts/application/Cipher";
import { LiveIssues } from "@durablehooks/alerts/application/LiveIssues";
import type {
  AlertIssue,
  AlertMessage,
  IssueChange,
} from "@durablehooks/alerts/domain/Alert";
import { SecretsKeyUnavailable } from "@durablehooks/signatures/application/Cipher";
import * as AlertsCipher from "@durablehooks/secrets-store/AlertsCipher";
import { CryptoAtOnce } from "@durablehooks/testing/CryptoAtOnce";
import { it } from "@durablehooks/testing/it";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
} from "effect";
import { TestClock } from "effect/testing";
import * as AlertSettingsRepositorySqlite from "../src/AlertSettingsRepositorySqlite.ts";
import * as AlertStateSqlite from "../src/AlertStateSqlite.ts";
import * as BunDatabase from "../src/BunDatabase.ts";
import { Database } from "../src/Database.ts";
import { alertSettings } from "../src/schema.ts";
import { environmentId, testKeyOf } from "./support.ts";

/** What was handed off, and a switch to break the queue. */
class TestAlertQueue extends Context.Service<
  TestAlertQueue,
  {
    readonly sent: Ref.Ref<ReadonlyArray<AlertMessage>>;
    readonly broken: Ref.Ref<boolean>;
  }
>()("@durablehooks/sqlite/test/TestAlertQueue") {
  static readonly layer = Layer.effect(
    TestAlertQueue,
    Effect.all({
      sent: Ref.make<ReadonlyArray<AlertMessage>>([]),
      broken: Ref.make(false),
    }),
  );
}

/** The wake-up asked for, the earliest kept, and the issues still live. */
class TestAlertsWorld extends Context.Service<
  TestAlertsWorld,
  {
    readonly wake: Ref.Ref<Option.Option<DateTime.Utc>>;
    readonly live: Ref.Ref<ReadonlyMap<string, AlertIssue>>;
  }
>()("@durablehooks/sqlite/test/TestAlertsWorld") {
  static readonly layer = Layer.effect(
    TestAlertsWorld,
    Effect.all({
      wake: Ref.make(Option.none<DateTime.Utc>()),
      live: Ref.make<ReadonlyMap<string, AlertIssue>>(new Map()),
    }),
  );
}

const Stand = Layer.mergeAll(
  Layer.effect(
    AlertQueue,
    Effect.map(Effect.service(TestAlertQueue), (queue) =>
      AlertQueue.of({
        send: (messages) =>
          Effect.gen(function* () {
            if (yield* Ref.get(queue.broken)) {
              return yield* new AlertQueueError({ cause: "queue is down" });
            }
            yield* Ref.update(queue.sent, (all) => [...all, ...messages]);
          }),
      }),
    ),
  ),
  Layer.effect(
    AlertsWakeup,
    Effect.map(Effect.service(TestAlertsWorld), (world) =>
      AlertsWakeup.of({
        noLaterThan: (time) =>
          Ref.update(world.wake, (set) =>
            Option.isSome(set) && DateTime.isLessThanOrEqualTo(set.value, time)
              ? set
              : Option.some(time),
          ),
      }),
    ),
  ),
  Layer.effect(
    LiveIssues,
    Effect.map(Effect.service(TestAlertsWorld), (world) =>
      LiveIssues.of({
        find: (issueId) =>
          Effect.map(Ref.get(world.live), (live) =>
            Option.fromNullishOr(live.get(issueId)),
          ),
      }),
    ),
  ),
);

/** The real cipher on the test's keys, `versions` bound. */
const cipherOn = (versions: ReadonlyArray<number>, sealing: number) =>
  Layer.effect(
    Cipher,
    AlertsCipher.make({
      sealing,
      reads: new Map(
        versions.map((version) => [
          version,
          version < 0
            ? Effect.fail(new SecretsKeyUnavailable({ message: "unreadable" }))
            : Effect.succeed(Redacted.make(testKeyOf(version))),
        ]),
      ),
    }),
  );

/**
 * `Alerts` on whatever database is around, with this cipher: fresh, so a
 * test that rotates the key is not given the instance already built.
 */
const alertsWith = <R>(cipher: Layer.Layer<Cipher, never, R>) =>
  Layer.fresh(Alerts.layer).pipe(
    Layer.provide(AlertSettingsRepositorySqlite.layer),
    Layer.provide(AlertStateSqlite.layer),
    Layer.provide(cipher),
    Layer.provide(Stand),
  );

const TestLayer = alertsWith(cipherOn([1], 1)).pipe(
  Layer.provideMerge(TestAlertQueue.layer),
  Layer.provideMerge(TestAlertsWorld.layer),
  Layer.provideMerge(BunDatabase.layer({ filename: ":memory:" })),
  Layer.provideMerge(CryptoAtOnce),
);

const slack = "https://hooks.slack.com/services/T000/B000/abcdefghijklWXYZ";

const issue = (n: number, more: Partial<AlertIssue> = {}): AlertIssue => ({
  issueId: `iss_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`,
  destination: "billing",
  kind: "503",
  attemptsFailed: 1,
  deliveriesAffected: 1,
  startedAt: DateTime.makeUnsafe(0),
  ...more,
});

const opened = (of: AlertIssue): IssueChange => ({
  _tag: "IssueOpened",
  issue: of,
});

const resolved = (of: AlertIssue, byHand = false): IssueChange => ({
  _tag: "IssueResolved",
  issue: of,
  resolvedAt: DateTime.makeUnsafe(0),
  byHand,
});

/** Everyone is told: mail and a webhook. */
const tellEveryone = Effect.gen(function* () {
  const alerts = yield* Alerts;
  yield* alerts.setMail(true);
  yield* alerts.setWebhook({
    environmentId,
    url: Redacted.make(slack),
    setBy: "usr_test",
  });
});

/** What was handed off since the last look, as `[channel, tag, issues]`. */
const handedOff = Effect.gen(function* () {
  const queue = yield* TestAlertQueue;
  const sent = yield* Ref.getAndSet(queue.sent, []);
  return sent.map((message) => [
    message.channel,
    message.alert._tag,
    message.alert._tag === "Opened"
      ? message.alert.issues.map((one) => one.issueId.slice(-1))
      : message.alert._tag === "Resolved"
        ? [message.alert.issue.issueId.slice(-1)]
        : [],
  ]);
});

const setLive = (...issues: ReadonlyArray<AlertIssue>) =>
  Effect.flatMap(Effect.service(TestAlertsWorld), (world) =>
    Ref.set(world.live, new Map(issues.map((one) => [one.issueId, one]))),
  );

const minutes = (n: number) => TestClock.adjust(`${n} minutes`);

describe("Alerts", () => {
  it.effect(
    "keeps who is told, the webhook sealed and shown by its host and last four",
    () =>
      Effect.gen(function* () {
        const alerts = yield* Alerts;
        expect(yield* alerts.settings).toMatchObject({
          mail: false,
          webhook: null,
        });

        yield* alerts.setMail(true);
        const set = yield* alerts.setWebhook({
          environmentId,
          url: Redacted.make(slack),
          setBy: "usr_test",
        });
        expect(set.mail).toBe(true);
        expect(set.webhook).toMatchObject({
          host: "hooks.slack.com",
          lastFour: "WXYZ",
          setBy: "usr_test",
        });
        expect(set.channels).toEqual(["mail", "webhook"]);

        // Nothing of the address is in the row but its host and last four.
        const db = yield* Database;
        const rows = yield* db.select().from(alertSettings);
        const stored = JSON.stringify(rows, (_key, value: unknown) =>
          value instanceof Uint8Array ? new TextDecoder().decode(value) : value,
        );
        expect(stored).not.toContain("abcdefghijkl");
        expect(stored).not.toContain("services/T000");

        const url = yield* alerts.webhookUrl(environmentId);
        expect(Option.map(url, Redacted.value)).toEqual(Option.some(slack));

        const removed = yield* alerts.removeWebhook;
        expect(removed.webhook).toBeNull();
        expect(removed.mail).toBe(true);
        expect(yield* alerts.webhookUrl(environmentId)).toEqual(Option.none());
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("refuses an address that is not one, storing nothing", () =>
    Effect.gen(function* () {
      const alerts = yield* Alerts;
      const refused = yield* alerts
        .setWebhook({
          environmentId,
          url: Redacted.make("hooks.slack.com/services/secret-part"),
          setBy: "usr_test",
        })
        .pipe(Effect.flip);
      expect(refused._tag).toBe("InvalidWebhookUrl");
      expect(JSON.stringify(refused)).not.toContain("secret-part");
      expect((yield* alerts.settings).webhook).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("with nobody to tell, hands off and records nothing", () =>
    Effect.gen(function* () {
      const alerts = yield* Alerts;
      yield* alerts.heard(environmentId, [opened(issue(1))]);
      expect(yield* handedOff).toEqual([]);

      // Told nothing of its opening, its resolving is told to nobody even
      // once someone is to be told.
      yield* tellEveryone;
      yield* alerts.heard(environmentId, [resolved(issue(1))]);
      expect(yield* handedOff).toEqual([]);

      const test = yield* Alerts;
      yield* test.removeWebhook;
      yield* test.setMail(false);
      const nothing = yield* test.test(environmentId).pipe(Effect.flip);
      expect(nothing._tag).toBe("NothingToAlert");
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "tells an issue's opening and its resolving, a message per channel",
    () =>
      Effect.gen(function* () {
        const alerts = yield* Alerts;
        yield* tellEveryone;
        yield* alerts.heard(environmentId, [opened(issue(1))]);
        expect(yield* handedOff).toEqual([
          ["mail", "Opened", ["1"]],
          ["webhook", "Opened", ["1"]],
        ]);
        yield* minutes(3);
        yield* alerts.heard(environmentId, [resolved(issue(1), true)]);
        expect(yield* handedOff).toEqual([
          ["mail", "Resolved", ["1"]],
          ["webhook", "Resolved", ["1"]],
        ]);
        // Resolved once is told once.
        yield* alerts.heard(environmentId, [resolved(issue(1))]);
        expect(yield* handedOff).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "holds a destination's next issue for 15 minutes, then tells it as it stands",
    () =>
      Effect.gen(function* () {
        const alerts = yield* Alerts;
        const world = yield* TestAlertsWorld;
        yield* alerts.setMail(true);

        yield* alerts.heard(environmentId, [opened(issue(1))]);
        expect(yield* handedOff).toEqual([["mail", "Opened", ["1"]]]);

        yield* minutes(2);
        const timeout = issue(2, { kind: "timeout" });
        yield* alerts.heard(environmentId, [opened(timeout)]);
        expect(yield* handedOff).toEqual([]);
        // Woken when the first alert's window is over.
        expect(yield* Ref.get(world.wake)).toEqual(
          Option.some(DateTime.makeUnsafe(15 * 60 * 1000)),
        );

        // Another destination is told at once.
        yield* alerts.heard(environmentId, [
          opened(issue(3, { destination: "crm" })),
        ]);
        expect(yield* handedOff).toEqual([["mail", "Opened", ["3"]]]);

        // Too early: nothing.
        yield* minutes(5);
        yield* alerts.due(environmentId);
        expect(yield* handedOff).toEqual([]);

        // The window is over: told as it stands now.
        yield* setLive({
          ...timeout,
          attemptsFailed: 7,
          deliveriesAffected: 3,
        });
        yield* minutes(8);
        yield* alerts.due(environmentId);
        const queue = yield* TestAlertQueue;
        const [message] = yield* Ref.get(queue.sent);
        expect(message?.alert).toMatchObject({
          _tag: "Opened",
          issues: [{ issueId: timeout.issueId, attemptsFailed: 7 }],
        });
        expect(yield* handedOff).toEqual([["mail", "Opened", ["2"]]]);

        // Its opening was told, so its resolving is.
        yield* alerts.heard(environmentId, [resolved(timeout)]);
        expect(yield* handedOff).toEqual([["mail", "Resolved", ["2"]]]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("never tells an issue resolved while it was held", () =>
    Effect.gen(function* () {
      const alerts = yield* Alerts;
      yield* alerts.setMail(true);
      yield* alerts.heard(environmentId, [opened(issue(1))]);
      yield* minutes(1);
      yield* alerts.heard(environmentId, [opened(issue(2, { kind: "500" }))]);
      yield* minutes(1);
      // A delivery succeeds: both resolve. Only the one told is told.
      yield* alerts.heard(environmentId, [
        resolved(issue(1)),
        resolved(issue(2, { kind: "500" })),
      ]);
      yield* minutes(20);
      yield* alerts.due(environmentId);
      expect(yield* handedOff).toEqual([
        ["mail", "Opened", ["1"]],
        ["mail", "Resolved", ["1"]],
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "tells a destination that failed again soon after it recovered, once the window is over",
    () =>
      Effect.gen(function* () {
        const alerts = yield* Alerts;
        yield* alerts.setMail(true);
        yield* alerts.heard(environmentId, [opened(issue(1))]);
        yield* minutes(1);
        yield* alerts.heard(environmentId, [resolved(issue(1))]);
        yield* minutes(2);
        const again = issue(2);
        yield* alerts.heard(environmentId, [opened(again)]);
        expect(yield* handedOff).toEqual([
          ["mail", "Opened", ["1"]],
          ["mail", "Resolved", ["1"]],
        ]);

        // It is still failing when the window is over.
        yield* setLive(again);
        yield* minutes(12);
        yield* alerts.due(environmentId);
        expect(yield* handedOff).toEqual([["mail", "Opened", ["2"]]]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "an opening after the window also tells what is held of its destination",
    () =>
      Effect.gen(function* () {
        const alerts = yield* Alerts;
        yield* alerts.setMail(true);
        yield* alerts.heard(environmentId, [opened(issue(1))]);
        yield* minutes(1);
        const held = issue(2, { kind: "timeout" });
        yield* alerts.heard(environmentId, [opened(held)]);
        yield* setLive(held);
        // The alarm was late: another issue opens first.
        yield* minutes(20);
        yield* alerts.heard(environmentId, [opened(issue(3, { kind: "502" }))]);
        expect(yield* handedOff).toEqual([
          ["mail", "Opened", ["1"]],
          ["mail", "Opened", ["3", "2"]],
        ]);
        yield* alerts.due(environmentId);
        expect(yield* handedOff).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a queue that does not take them fails nothing, and what was told stays told",
    () =>
      Effect.gen(function* () {
        const alerts = yield* Alerts;
        const queue = yield* TestAlertQueue;
        yield* alerts.setMail(true);
        yield* Ref.set(queue.broken, true);
        yield* alerts.heard(environmentId, [opened(issue(1))]);
        yield* Ref.set(queue.broken, false);
        yield* alerts.heard(environmentId, [resolved(issue(1))]);
        expect(yield* handedOff).toEqual([["mail", "Resolved", ["1"]]]);

        // A test is a person waiting: it fails.
        yield* Ref.set(queue.broken, true);
        const failed = yield* alerts.test(environmentId).pipe(Effect.flip);
        expect(failed._tag).toBe("PersistenceError");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("hands off a test to each channel", () =>
    Effect.gen(function* () {
      const alerts = yield* Alerts;
      yield* tellEveryone;
      expect(yield* alerts.test(environmentId)).toEqual(["mail", "webhook"]);
      expect(yield* handedOff).toEqual([
        ["mail", "Test", []],
        ["webhook", "Test", []],
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("re-encrypts the webhook under the sealing version, once", () =>
    Effect.gen(function* () {
      yield* tellEveryone;
      const rotated = alertsWith(cipherOn([1, 2], 2));
      const resealed = yield* Effect.flatMap(Effect.service(Alerts), (alerts) =>
        Effect.all([
          alerts.reseal(environmentId),
          alerts.reseal(environmentId),
        ]),
      ).pipe(Effect.provide(rotated));
      expect(resealed).toEqual([
        { resealed: 1, unreadable: 0 },
        { resealed: 0, unreadable: 0 },
      ]);
      // Key 2 alone reads it now; key 1 alone does not.
      const url = yield* Effect.flatMap(Effect.service(Alerts), (alerts) =>
        alerts.webhookUrl(environmentId),
      ).pipe(Effect.provide(alertsWith(cipherOn([2], 2))));
      expect(Option.map(url, Redacted.value)).toEqual(Option.some(slack));
      const old = yield* Effect.flatMap(Effect.service(Alerts), (alerts) =>
        alerts.webhookUrl(environmentId),
      ).pipe(Effect.provide(alertsWith(cipherOn([1], 1))), Effect.flip);
      expect(old._tag).toBe("WebhookUnreadable");

      // Under a keyring that cannot open it, it is counted and left.
      const lost = yield* Effect.flatMap(Effect.service(Alerts), (alerts) =>
        alerts.reseal(environmentId),
      ).pipe(Effect.provide(alertsWith(cipherOn([1, 3], 3))));
      expect(lost).toEqual({ resealed: 0, unreadable: 1 });
    }).pipe(Effect.provide(TestLayer)),
  );
});
