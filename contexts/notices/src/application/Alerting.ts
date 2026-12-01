/**
 * The notifier's use case for what its scheduled checks found: say what is
 * new or still true once its cool-down has passed, say what is over, and
 * keep the record of both (`Cooldown.ts` decides; `CooldownRepository`
 * keeps).
 *
 * A finding is posted straight away (`Announcer`), not through the notices
 * queue, and its entry is written only once it was posted: one Slack could
 * not take now is not recorded as said, so the next run of its check, at
 * most an hour later, says it. That is the retry, and it is why findings
 * do not need the queue's. Each finding is settled on its own: one that
 * could not be posted, or whose entry could not be written, is logged and
 * the rest go on.
 *
 * What it is given says which checks ran: a check whose read failed is
 * left out, so its entries stay as they were (nothing is called over
 * because it could not be looked at).
 */
import type { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { Clock, Context, DateTime, Effect, Layer } from "effect";
import { plan } from "../domain/Cooldown.ts";
import { type Check, checkOf, type Found } from "../domain/Found.ts";
import { Finding, Recovered } from "../domain/Notice.ts";
import { Announcer } from "./Announcer.ts";
import { CooldownRepository } from "./CooldownRepository.ts";

/** What a run of some checks found, and which of them ran. */
export interface CheckRun {
  /** The checks that read what they needed: those whose findings count. */
  readonly ran: ReadonlyArray<Check>;
  readonly found: ReadonlyArray<Found>;
}

/** What a run said, for its log line and the tests. */
export interface Raised {
  readonly said: ReadonlyArray<string>;
  readonly recovered: ReadonlyArray<string>;
  readonly forgotten: ReadonlyArray<string>;
}

export class Alerting extends Context.Service<
  Alerting,
  {
    /**
     * Says what a run found, as the cool-downs allow. Fails only when what
     * was said before cannot be read: then nothing is said, rather than
     * everything again.
     */
    readonly raise: (run: CheckRun) => Effect.Effect<Raised, PersistenceError>;
  }
>()("@durablehooks/notices/application/Alerting") {
  static readonly layer = Layer.effect(
    Alerting,
    Effect.gen(function* () {
      const announcer = yield* Announcer;
      const repository = yield* CooldownRepository;

      /** Runs one step; a failure is logged, and the step counts as not done. */
      const settle = (
        what: string,
        key: string,
        step: Effect.Effect<void, unknown>,
      ): Effect.Effect<boolean> =>
        step.pipe(
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              `${what}; it is tried again on the next run`,
              cause,
            ).pipe(
              Effect.annotateLogs("durablehooks.notice.key", key),
              Effect.as(false),
            ),
          ),
        );

      const raise = Effect.fn("Alerting.raise")(function* (run: CheckRun) {
        const now = DateTime.makeUnsafe(yield* Clock.currentTimeMillis);
        const entries = yield* repository.list;
        const { say, recovered, forget } = plan({
          now,
          ran: run.ran,
          found: run.found,
          entries,
        });
        yield* Effect.annotateCurrentSpan({
          "durablehooks.notice.checks": run.ran.join(","),
          "durablehooks.notice.found": run.found.length,
          "durablehooks.notice.said": say.length,
          "durablehooks.notice.recovered": recovered.length,
        });

        const said: Array<string> = [];
        for (const each of say) {
          const done = yield* settle(
            "a finding could not be posted",
            each.key,
            announcer
              .announce(
                new Finding({ found: each.found, since: each.since, at: now }),
              )
              .pipe(
                Effect.andThen(
                  repository.said({
                    key: each.key,
                    check: checkOf(each.found),
                    at: now,
                  }),
                ),
              ),
          );
          if (done) said.push(each.key);
        }

        const over: Array<string> = [];
        for (const entry of recovered) {
          const done = yield* settle(
            "that a finding is over could not be posted",
            entry.key,
            announcer
              .announce(
                new Recovered({
                  check: entry.check,
                  key: entry.key,
                  since: entry.firstAt,
                  at: now,
                }),
              )
              .pipe(Effect.andThen(repository.forget([entry.key]))),
          );
          if (done) over.push(entry.key);
        }

        const forgotten =
          forget.length === 0
            ? []
            : (yield* settle(
                  "old findings could not be forgotten",
                  forget.join(","),
                  repository.forget(forget),
                ))
              ? forget
              : [];

        return { said, recovered: over, forgotten };
      });

      return Alerting.of({ raise });
    }),
  );
}
