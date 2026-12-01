/**
 * A run: one event of each scenario asked for, sent now, because someone
 * asked (`POST /runs`, which the control plane calls). Acme sends nothing
 * on its own; the tick only checks what runs sent.
 *
 * In order: make sure the routing the scenarios need is in force, learn
 * where to send, and send (`Sender.ts`), all within one fetch budget. A
 * run that cannot confirm the routing or learn where to send sends
 * nothing, and says why in a sentence of its own; so does one that could
 * start none of its sends. One that sent some of what it was asked for
 * says which it did not, and why.
 *
 * A run that asks for a scenario whose source the service verifies
 * (`verified`, `forged`) first readies what those need
 * (`Target.verifying`), with only the fetches sending the others leaves
 * over. Until that is done they are not sent: against a
 * service that is behind, or when Acme could not finish setting them up,
 * the run sends the rest and says why it left them out, and the ledger
 * notes it beside them for the report. A run asked only for those, that
 * could send none, sends nothing and says why, as any run that could send
 * nothing does; it is never judged wrong, as nothing of them was sent.
 *
 * A run reaches the service as a tick does, and ingest only through a run,
 * so what it heard back is kept as a tick's is (`Heard.ts`,
 * `Telling.keep`), whatever came of it: the next tick folds it in and
 * tells. A run does not tell Slack itself, so it answers as soon as it has
 * sent. A run that made no call to a part (it was refused for a scenario
 * it does not have, or its routing was confirmed from what it kept) says
 * nothing of that part.
 */
import { type DateTime, Effect, Schema } from "effect";
import { listed } from "../domain/Check.ts";
import * as Readiness from "../domain/Readiness.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import * as Budget from "./Budget.ts";
import * as Heard from "./Heard.ts";
import { Ledger } from "./Ledger.ts";
import * as Sender from "./Sender.ts";
import { Settings } from "./Settings.ts";
import { type RoutingState, Target } from "./Target.ts";
import * as Telling from "./Telling.ts";

/** A run named scenarios Acme does not have: nothing was sent. */
export class UnknownScenario extends Schema.TaggedError<UnknownScenario>()(
  "UnknownScenario",
  { names: Schema.Array(Schema.String), message: Schema.String },
) {}

/** A run sent nothing, for a reason of Acme's own. */
export class CannotSend extends Schema.TaggedError<CannotSend>()("CannotSend", {
  message: Schema.String,
}) {}

export interface RunResult {
  readonly sentAt: DateTime.Utc;
  /** Never empty. */
  readonly events: ReadonlyArray<Sender.Named>;
  /** What was asked for and not sent, and why; `null` when all was sent. */
  readonly unsent: string | null;
  readonly routing: RoutingState;
  /** Fetches to the service the run made. */
  readonly fetches: number;
}

/** The run's sending, every call to the service heard. */
const sendAsked = Effect.fn("Run.send")(function* (
  names: ReadonlyArray<string> | undefined,
  now: DateTime.Utc,
) {
  const settings = yield* Settings;
  const target = yield* Target;
  const ledger = yield* Ledger;
  const scenarios = yield* Scenarios;

  const asked = new Set(names ?? []);
  const unknown = [...asked].filter(
    (name) => !scenarios.some((scenario) => scenario.name === name),
  );
  if (unknown.length > 0) {
    return yield* new UnknownScenario({
      names: unknown,
      message: `Acme has no scenario named ${listed(unknown.map((name) => JSON.stringify(name)))}, so it sent nothing. Its scenarios are ${listed(scenarios.map((scenario) => scenario.name))}.`,
    });
  }
  const chosen =
    asked.size === 0
      ? scenarios
      : scenarios.filter((scenario) => asked.has(scenario.name));

  const budget = yield* Budget.make(settings.fetchBudget);
  const nothingSent = (error: { readonly message: string }) =>
    new CannotSend({ message: `${error.message} Nothing was sent.` });
  const routing = yield* target
    .routing(budget)
    .pipe(Effect.mapError(nothingSent));
  const base = yield* target.base(budget).pipe(Effect.mapError(nothingSent));

  // The scenarios whose sources verify go only once they are ready; every
  // other one goes whatever becomes of theirs.
  const signed = chosen.filter((scenario) => scenario.signed !== undefined);
  let leftOut: string | null = null;
  let sendable = chosen;
  if (signed.length > 0) {
    // Readied only with what sending every other scenario asked for leaves
    // over: those two never cost the rest their sends.
    const others = chosen.length - signed.length;
    const readying = yield* Budget.make(
      Math.max(0, (yield* budget.left) - others),
    );
    const readiness = yield* target.verifying(readying);
    for (let spent = yield* readying.spent; spent > 0; spent--) {
      yield* budget.take;
    }
    const reason = Readiness.reasonOf(readiness);
    // Only what the report says: a ledger that cannot keep it now keeps
    // the last, and the run goes on.
    yield* ledger
      .note(
        scenarios
          .filter((scenario) => scenario.signed !== undefined)
          .map((scenario) => scenario.name),
        Readiness.noteOf(readiness),
        now,
      )
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("could not note why a scenario is not sent", error),
        ),
      );
    if (reason !== null) {
      yield* Effect.logWarning(
        "the scenarios whose sources verify are not sent",
        reason,
      );
      leftOut = `Acme did not send ${listed(signed.map((scenario) => scenario.name))}: ${reason}.`;
      sendable = chosen.filter((scenario) => scenario.signed === undefined);
    }
  }
  if (sendable.length === 0) {
    return yield* new CannotSend({
      message: `${leftOut} Nothing was sent.`,
    });
  }

  const sent = yield* Sender.send(now, base, sendable, budget).pipe(
    Effect.catchTag("SendingError", (error) =>
      Effect.fail(new CannotSend({ message: error.message })),
    ),
  );
  const why = "within its fetch budget or in time";
  const unstarted =
    sent.unsent.length === 0
      ? null
      : `Acme could not start sending ${listed(sent.unsent)} ${why}.`;
  const unsent = [leftOut, unstarted].filter((text) => text !== null);
  if (sent.sent.length === 0) {
    return yield* new CannotSend({
      message: `${unsent.join(" ")} Nothing was sent.`,
    });
  }
  const result: RunResult = {
    sentAt: now,
    events: sent.sent,
    unsent: unsent.length === 0 ? null : unsent.join(" "),
    routing,
    fetches: yield* budget.spent,
  };
  return result;
});

/**
 * Sends one event of each scenario named, at `now`: of every scenario when
 * none is named. A name given twice is sent once. What the service
 * answered is kept, however the run ended.
 */
export const fire = Effect.fn("Run.fire")(function* (
  names: ReadonlyArray<string> | undefined,
  now: DateTime.Utc,
) {
  const heard = yield* Heard.make;
  return yield* sendAsked(names, now).pipe(
    Effect.provideService(Heard.Hearing, heard),
    Effect.ensuring(
      Effect.flatMap(heard.statuses, (statuses) => Telling.keep(now, statuses)),
    ),
  );
});
