/**
 * Acme's use cases wired as the Worker wires them, but against the
 * in-memory model of the service (`FakeService.ts`), the ledger on
 * SQLite in memory, and a stand-in for Slack that keeps what it is
 * posted: what the loop and the served API are tested on.
 */
import { Effect, Layer } from "effect";
import * as ToldD1 from "../src/adapters/ToldD1.ts";
import * as Heard from "../src/application/Heard.ts";
import { DestinationSecrets } from "../src/application/DestinationSecrets.ts";
import type { Ledger } from "../src/application/Ledger.ts";
import { Slack } from "../src/application/Slack.ts";
import type { SettingsShape } from "../src/application/Settings.ts";
import { Target } from "../src/application/Target.ts";
import type { Webhook } from "../src/domain/Webhook.ts";
import { type Faults, FakeService } from "./FakeService.ts";
import {
  CryptoAtOnce,
  RandomInOrder,
  settingsLayer,
  TestDatabase,
  TestLedger,
} from "./support.ts";

/** A Slack that takes every post and keeps nothing. */
export const QuietSlack = Layer.succeed(
  Slack,
  Slack.of({ post: () => Effect.succeed("posted" as const) }),
);

export const worldOf = (options: {
  readonly waits: ReadonlyArray<number>;
  readonly faults?: Faults;
  /** A service from before sources verified (`FakeService`). */
  readonly before?: boolean;
  /** A service that refuses routing with `sources`. */
  readonly refuseSources?: boolean;
  /** A service that refuses the first routings applied (`FakeService`). */
  readonly refuseRouting?: { readonly status: number; readonly times: number };
  readonly settings?: Partial<SettingsShape>;
  readonly onSend?: (url: string, webhook: Webhook) => void;
  readonly onReplay?: (deliveryId: string) => void;
  readonly beforeRead?: () => Effect.Effect<void>;
  readonly onCall?: (method: string) => void;
  /** The ledger in its place, made from the real one: to make it fail or wait. */
  readonly ledger?: Layer.Layer<Ledger, never, Ledger>;
  /** Slack in its place: `QuietSlack` unless given. */
  readonly slack?: Layer.Layer<Slack>;
}) =>
  Target.layer.pipe(
    Layer.provideMerge(DestinationSecrets.layer),
    Layer.provideMerge(
      Heard.listening.pipe(
        Layer.provide(
          FakeService.layer({
            waits: options.waits,
            ...(options.before === undefined ? {} : { before: options.before }),
            ...(options.refuseSources === undefined
              ? {}
              : { refuseSources: options.refuseSources }),
            ...(options.refuseRouting === undefined
              ? {}
              : { refuseRouting: options.refuseRouting }),
            ...(options.faults === undefined ? {} : { faults: options.faults }),
            ...(options.onSend === undefined ? {} : { onSend: options.onSend }),
            ...(options.onReplay === undefined
              ? {}
              : { onReplay: options.onReplay }),
            ...(options.beforeRead === undefined
              ? {}
              : { beforeRead: options.beforeRead }),
            ...(options.onCall === undefined ? {} : { onCall: options.onCall }),
          }),
        ),
      ),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        options.ledger === undefined
          ? TestLedger
          : options.ledger.pipe(Layer.provide(TestLedger)),
        // On the same database as the ledger: one layer, built once.
        ToldD1.layer.pipe(Layer.provide(TestDatabase)),
        options.slack ?? QuietSlack,
        settingsLayer({
          retryWaits: options.waits,
          ...options.settings,
        }),
        // The loop moves a `TestClock`: nothing in it may wait on real time.
        CryptoAtOnce,
        RandomInOrder,
      ),
    ),
  );
