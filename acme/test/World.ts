/**
 * Acme's use cases wired as the Worker wires them, but against the
 * in-memory model of the service (`FakeService.ts`) and the ledger on
 * SQLite in memory: what the loop and the served API are tested on.
 */
import { type Effect, Layer } from "effect";
import { DestinationSecrets } from "../src/application/DestinationSecrets.ts";
import type { Ledger } from "../src/application/Ledger.ts";
import type { SettingsShape } from "../src/application/Settings.ts";
import { Target } from "../src/application/Target.ts";
import type { Webhook } from "../src/domain/Webhook.ts";
import { type Faults, FakeService } from "./FakeService.ts";
import {
  CryptoAtOnce,
  RandomInOrder,
  settingsLayer,
  TestLedger,
} from "./support.ts";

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
}) =>
  Target.layer.pipe(
    Layer.provideMerge(DestinationSecrets.layer),
    Layer.provideMerge(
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
    Layer.provideMerge(
      Layer.mergeAll(
        options.ledger === undefined
          ? TestLedger
          : options.ledger.pipe(Layer.provide(TestLedger)),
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
