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
import { Scenarios } from "../scenarios/Scenarios.ts";
import * as Budget from "./Budget.ts";
import * as Heard from "./Heard.ts";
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
  const sent = yield* Sender.send(now, base, chosen, budget).pipe(
    Effect.catchTag("SendingError", (error) =>
      Effect.fail(new CannotSend({ message: error.message })),
    ),
  );
  const why = "within its fetch budget or in time";
  if (sent.sent.length === 0) {
    return yield* new CannotSend({
      message: `Acme could not start sending ${listed(sent.unsent)} ${why}. Nothing was sent.`,
    });
  }
  const result: RunResult = {
    sentAt: now,
    events: sent.sent,
    unsent:
      sent.unsent.length === 0
        ? null
        : `Acme could not start sending ${listed(sent.unsent)} ${why}.`,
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
