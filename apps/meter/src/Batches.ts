/**
 * What the meter does with a batch off each of its two queues
 * (docs/usage.md, "The meter Worker"). The Worker gives it the ledger and
 * the environments' `settleUsage`; this decides what becomes of each
 * message, so that is tested without a queue.
 *
 * **Reports.** Each message is decoded on its own:
 *
 * - One that does not decode is our bug or not one of ours. It is kept as
 *   a dead letter, by the queue's identifier of the message, and
 *   acknowledged, so it does not take the batch round the retries with it.
 *   It will never decode; the object that sent it sends its hours again,
 *   and the control plane shows the dead letters.
 * - The rest are recorded together (`Ledger.record`). If that fails, the
 *   batch fails, and the queue delivers what was not acknowledged again:
 *   every statement of a record is safe to repeat. Out of retries, it goes
 *   to the dead-letter queue.
 * - Then the terms of each environment in it are worked out (`Terms.ts`:
 *   its workspace's plan and what that counted in the period, now with
 *   this batch). If they cannot be, that is logged at warning and the
 *   environments are settled without terms, which leaves what each keeps
 *   of them as it is: they are worked out again with its next report.
 * - Then each environment is told what the ledger holds, with its terms
 *   (`settleUsage`), a few at a time. A settle that fails is logged and
 *   nothing more: the
 *   object sends its hours again, and they are settled then. A deleted
 *   environment answers `EnvironmentGone`, which is expected (its final
 *   reports come from its marker, by way of the admin Worker): ignored.
 *
 * **Dead letters.** Each is logged as an error and kept. If keeping one
 * fails, the batch fails and the queue tries again.
 */
import { EnvironmentGone } from "@durablehooks/environment/EnvironmentRpc";
import type { Terms } from "@durablehooks/environment/Terms";
import { UsageReportMessage } from "@durablehooks/environment/UsageReportQueueResource";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Settlement } from "@durablehooks/usage/domain/Settlement";
import type { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import { Cause, Effect, Option, Result, Schema } from "effect";

/** A message as the queue hands it over. */
export interface Message {
  /** The queue's identifier of the message. */
  readonly id: string;
  readonly body: unknown;
  readonly ack: () => void;
}

/** A message kept as a dead letter: what `Ledger.deadLetter` takes. */
export interface Letter {
  readonly id: string;
  readonly environmentId: EnvironmentId | null;
  readonly reason: string;
  readonly message: string;
}

/**
 * How many environments are told at once. Each is a call to another
 * object; Cloudflare allows an invocation six outgoing connections, and
 * an object's call is not one of those, but a batch of a hundred
 * environments should not open a hundred calls at once either.
 */
export const settleConcurrency = 10;

const decodeReport = Schema.decodeUnknownResult(UsageReportMessage);

/** The environment a message names, if anything of it can be read. */
const environmentOf = Schema.decodeUnknownOption(
  Schema.Struct({ environmentId: EnvironmentId }),
);

/** A message's body as text, as the ledger keeps it. */
export const textOf = (body: unknown): string => {
  if (typeof body === "string") {
    return body;
  }
  try {
    return JSON.stringify(body) ?? String(body);
  } catch {
    return String(body);
  }
};

const letterOf = (message: Message, reason: string): Letter => ({
  id: message.id,
  environmentId: Option.match(environmentOf(message.body), {
    onNone: () => null,
    onSome: (named) => named.environmentId,
  }),
  reason,
  message: textOf(message.body),
});

const isGone = Schema.is(EnvironmentGone);

export const make = <ER, RR, ED, RD, ET, RT, ES, RS>(options: {
  /** Records reports, and says what each environment may be told. */
  readonly record: (
    reports: ReadonlyArray<UsageReport>,
  ) => Effect.Effect<ReadonlyArray<Settlement>, ER, RR>;
  /** Keeps a message that will never be recorded. */
  readonly deadLetter: (letter: Letter) => Effect.Effect<void, ED, RD>;
  /**
   * The terms of each of some environments; one left out is settled
   * without terms (`Terms.make`).
   */
  readonly terms: (
    environmentIds: ReadonlyArray<EnvironmentId>,
  ) => Effect.Effect<ReadonlyMap<EnvironmentId, Terms>, ET, RT>;
  /**
   * Tells one environment which of its hours the ledger holds, and with
   * terms, what to hold itself to.
   */
  readonly settle: (
    settlement: Settlement,
    terms: Terms | undefined,
  ) => Effect.Effect<void, ES, RS>;
}) => {
  /** The terms of a batch's environments; never fails. */
  const termsOf = (environmentIds: ReadonlyArray<EnvironmentId>) =>
    options
      .terms(environmentIds)
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "the terms of a batch's environments could not be worked out; they are settled without, and keep the terms they had",
            cause,
          ).pipe(Effect.as(new Map<EnvironmentId, Terms>())),
        ),
      );

  /** Tells one environment; never fails. */
  const settleOne = (settlement: Settlement, terms: Terms | undefined) =>
    options.settle(settlement, terms).pipe(
      Effect.catchCause((cause) =>
        Option.exists(Cause.findErrorOption(cause), isGone)
          ? Effect.void
          : Effect.logWarning(
              "an environment could not be told what the ledger holds; it will report again",
              cause,
            ),
      ),
      Effect.withSpan("Meter.settle", {
        attributes: {
          "durablehooks.environment.id": settlement.environmentId,
          "durablehooks.usage.hours": settlement.hours.length,
          "durablehooks.billing.terms": terms !== undefined,
        },
      }),
    );

  const reports = Effect.fn("Meter.reports")(function* (
    messages: ReadonlyArray<Message>,
  ) {
    yield* Effect.annotateCurrentSpan(
      "durablehooks.usage.messages",
      messages.length,
    );
    const decoded: Array<UsageReport> = [];
    for (const message of messages) {
      const report = decodeReport(message.body);
      if (Result.isSuccess(report)) {
        decoded.push(report.success);
        continue;
      }
      const letter = letterOf(
        message,
        `not a usage report: ${report.failure.message}`,
      );
      yield* Effect.logError(
        "a usage report could not be read; kept as a dead letter",
      ).pipe(
        Effect.annotateLogs({
          "durablehooks.usage.message": message.id,
          "durablehooks.usage.reason": letter.reason,
        }),
      );
      yield* options.deadLetter(letter);
      message.ack();
    }
    if (decoded.length === 0) {
      return;
    }
    const settlements = yield* options.record(decoded);
    const terms = yield* termsOf(
      settlements.map((settlement) => settlement.environmentId),
    );
    yield* Effect.forEach(
      settlements,
      (settlement) =>
        settleOne(settlement, terms.get(settlement.environmentId)),
      { concurrency: settleConcurrency, discard: true },
    );
  });

  const deadLetters = Effect.fn("Meter.deadLetters")(function* (
    messages: ReadonlyArray<Message>,
  ) {
    yield* Effect.annotateCurrentSpan(
      "durablehooks.usage.messages",
      messages.length,
    );
    for (const message of messages) {
      const letter = letterOf(
        message,
        "the usage queue gave up on it: it could not be recorded in its retries",
      );
      yield* Effect.logError(
        "a usage report was dead-lettered; it is kept, and its environment reports again",
      ).pipe(
        Effect.annotateLogs({
          "durablehooks.usage.message": message.id,
          ...(letter.environmentId === null
            ? {}
            : { "durablehooks.environment.id": letter.environmentId }),
        }),
      );
      yield* options.deadLetter(letter);
    }
  });

  return { reports, deadLetters };
};
