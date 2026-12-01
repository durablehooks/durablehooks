/**
 * What a tick tells Slack, at its end: what changed since the tick before,
 * by the rules in `domain/Reach.ts` and `domain/Troubles.ts`, in the words
 * of `domain/Notice.ts`. At most one post of each kind a tick decides,
 * in this order:
 *
 * 1. a part of the service down, or reachable again, from what ticks and
 *    runs heard back from their calls (`Heard.ts`);
 * 2. events that came out wrong with something new to say;
 * 3. scenarios that have recovered.
 *
 * Every tick first keeps what it heard of each part (`keep`,
 * `Told.observe`), so that it counts whether or not this tick tells; a run
 * keeps what it heard the same way (`Run.ts`), and tells nothing itself. One tick tells at a time:
 * the cron and `POST /tick` can run at once, so a tick then takes the
 * ledger's lease (`Told.takeLease`), and one that cannot tells nothing
 * this time; the next tick does, and folds in what this one heard. The
 * lease runs from
 * the clock's time when it is taken, not the tick's `now` (its work may
 * have taken minutes), for `leaseSeconds`: the `tellingBound` a telling
 * may take, and a margin. A tick gives it back
 * when it is done, and one that ran out of time leaves it to lapse, so
 * nothing it began can still be landing when the next begins.
 *
 * Holding it, a tick:
 *
 * 1. Makes the changes of any earlier telling that were not all made (a
 *    write that failed): each is made whole again, harmlessly.
 * 2. Decides what changed, and keeps the whole decision in one row (the
 *    posts, in order, and the changes that go with them: the wrong events
 *    told, the parts' and scenarios' states, and the observations folded
 *    into the parts' states, every tick's that is waiting, in the ticks'
 *    order, which go with it), before it changes or posts
 *    anything. Then it makes the changes. A Wrong's accounting (the events
 *    counted, the findings said) is so kept with the events it told, and
 *    a write failing after Slack took the post cannot lose it.
 * 3. Posts what is not yet posted, oldest first, at most `postsPerTick`,
 *    marking each settled once Slack took it (or refused it for good,
 *    which is logged, or no webhook is set: neither counts as posted).
 *    One Slack could not take now (no answer, a 429, a 5xx) stops the
 *    posting, so the next tick posts it first: nothing is ever said
 *    before what was decided ahead of it. A part's Down not yet
 *    posted is posted before its Back; a part that came back before its
 *    Down was posted is said to have been down, then back, in order. A
 *    Down Slack refused for good is settled, so its Back goes ahead.
 *    Then every telling all done is forgotten, wherever it is in the
 *    order, in one statement; if that fails it is logged, and what Slack
 *    took still counts.
 *
 * If the second step fails (a read of the ledger), the third still runs
 * for what earlier tellings decided, whose changes the first step made,
 * and then the telling fails with the second step's error.
 *
 * A post can be made twice only if Slack took it and its answer was lost
 * (no answer within the timeout), or the ledger failed to record that it
 * was posted; otherwise each is posted once.
 *
 * A scenario's recovery is not asked of one with a wrong event not yet
 * told, among the `wrongPerTick` read or past them, nor of one Acme no
 * longer sends.
 *
 * Telling never fails or holds up a tick: the tick runs it last, and a
 * failure of the ledger here is logged; what it would have done, a later
 * tick does. Slack is not the service, so its posts spend nothing of the
 * tick's budget of fetches.
 */
import { DateTime, Duration, Effect, Random } from "effect";
import { maxLength, type Notice, textOf } from "../domain/Notice.ts";
import * as Reach from "../domain/Reach.ts";
import * as Troubles from "../domain/Troubles.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import { Slack } from "./Slack.ts";
import { type Changes, type Telling, Told } from "./Told.ts";

/** A tick's statuses, by part, as `Heard.ts` gives them. */
type Statuses = Readonly<Record<Reach.Part, ReadonlyArray<number | null>>>;

/** The most wrong events one tick tells. */
export const wrongPerTick = 500;

/** The most observations of the service one tick folds: two a tick. */
export const observationsPerTick = 100;

/** The most posts one tick makes: they are the Worker's subrequests. */
export const postsPerTick = 4;

/** How long a tick's telling may take before it is given up. */
export const tellingBound = Duration.seconds(60);

/**
 * How long the lease to tell lasts from when it is taken: the telling's
 * bound, and two minutes more for what it began to land.
 */
export const leaseSeconds = Duration.toSeconds(tellingBound) + 120;

/** What a scenario no longer sent is said to expect, as the report says it. */
const noLongerSent = "No longer sent.";

/**
 * Posts a text. Says what came of it: `posted`; `disabled`, with no
 * webhook set, and `refused` for good, each settled as if it had been
 * posted but not counted as a post Slack took; or `later`, to be posted
 * again.
 */
const say = (text: string) =>
  Effect.flatMap(Slack, (slack) =>
    slack.post({ text }).pipe(
      Effect.catch((error) =>
        error.again
          ? Effect.logWarning(
              "Slack could not take a post now; a later tick posts it",
              { status: error.status, why: error.message },
            ).pipe(Effect.as("later" as const))
          : Effect.logError("Slack refused a post; it is not asked again", {
              status: error.status,
              why: error.message,
            }).pipe(Effect.as("refused" as const)),
      ),
    ),
  );

/** Makes a telling's changes, each whole, and marks them made. */
const apply = Effect.fn("Telling.apply")(function* (telling: Telling) {
  const told = yield* Told;
  yield* told.markTold(telling.changes.told, telling.at);
  for (const { part, state } of telling.changes.reach) {
    yield* told.writeReach(part, state);
  }
  yield* told.forgetObservations(telling.changes.folded);
  for (const { scenario, state } of telling.changes.troubles) {
    yield* told.writeTrouble(scenario, state);
  }
  yield* told.applied(telling.seq);
});

/**
 * The wrong events a tick tells, saying as many scenarios as fit in one
 * message: fewer, until it fits, and the rest wait for a later tick.
 */
const wrongOf = (
  events: ReadonlyArray<Troubles.WrongEvent>,
  troubles: ReadonlyMap<string, Troubles.Trouble>,
  expectsOf: (scenario: string) => string,
  now: DateTime.Utc,
): Troubles.WrongTelling => {
  let telling = Troubles.tellWrong(events, troubles, expectsOf, now);
  while (
    telling.say !== null &&
    telling.say.scenarios.length > 1 &&
    textOf(telling.say).text.length > maxLength
  ) {
    telling = Troubles.tellWrong(
      events,
      troubles,
      expectsOf,
      now,
      telling.say.scenarios.length - 1,
    );
  }
  return telling;
};

/** What changed by `now`: the posts to make and the changes with them. */
const decide = Effect.fn("Telling.decide")(function* (now: DateTime.Utc) {
  const told = yield* Told;
  const scenarios = yield* Scenarios;

  // 1. The service, part by part, from every tick's observations waiting,
  // this one's and those of ticks that could not tell.
  const reach = yield* told.reach;
  const observed = yield* told.observations(observationsPerTick);
  const folded = Reach.fold(reach, observed);
  const reachChanges: Array<Changes["reach"][number]> = [];
  for (const [part, state] of folded.next) {
    if (!Reach.same(state, reach.get(part) ?? Reach.reachable)) {
      reachChanges.push({ part, state });
    }
  }

  // 2. Events that came out wrong.
  const troubles = new Map(yield* told.troubles);
  const untold = yield* told.untold(wrongPerTick);
  const wrong = wrongOf(
    untold,
    troubles,
    (name) =>
      scenarios.find((scenario) => scenario.name === name)?.expects ??
      noLongerSent,
    now,
  );
  const troubleChanges = new Map(wrong.next);
  for (const [name, state] of wrong.next) {
    troubles.set(name, state);
  }

  // 3. Scenarios that have recovered: none with a wrong event not yet
  // told, told now or not, and none no longer sent. Past a full page of
  // untold events, a scenario's may be beyond it: asked of the ledger.
  const wrongNow = new Set(untold.map((event) => event.scenario));
  const pageFull = untold.length >= wrongPerTick;
  const sent = new Set(scenarios.map((scenario) => scenario.name));
  const recovered: Array<Troubles.Recovered> = [];
  for (const [name, state] of troubles) {
    if (wrongNow.has(name) || !sent.has(name)) {
      continue;
    }
    const from = Troubles.quietSince(state, now);
    if (from === null || !(yield* told.rightSince(name, from))) {
      continue;
    }
    if (pageFull && (yield* told.hasUntold(name))) {
      continue;
    }
    const over = Troubles.recovered(name, state);
    recovered.push(over.say);
    troubleChanges.set(name, over.next);
  }

  // A part's Down and Back in the order the ticks made them, those in a
  // row of one kind said together.
  const notices: Array<Notice> = [];
  for (const say of folded.says) {
    const last = notices.at(-1);
    if (say._tag === "Down") {
      if (last?._tag === "Down") {
        notices[notices.length - 1] = { ...last, parts: [...last.parts, say] };
      } else {
        notices.push({ _tag: "Down", parts: [say] });
      }
    } else if (last?._tag === "Back") {
      notices[notices.length - 1] = { ...last, parts: [...last.parts, say] };
    } else {
      notices.push({ _tag: "Back", parts: [say] });
    }
  }
  if (wrong.say !== null) {
    notices.push(wrong.say);
  }
  if (recovered.length > 0) {
    notices.push({ _tag: "Recovered", at: now, scenarios: recovered });
  }
  const changes: Changes = {
    told: wrong.told,
    reach: reachChanges,
    troubles: [...troubleChanges].map(([scenario, state]) => ({
      scenario,
      state,
    })),
    folded: observed.map((observation) => observation.seq),
  };
  return {
    posts: notices.map((notice) => textOf(notice).text),
    changes,
  };
});

/**
 * Posts what the queue has not yet posted, oldest first, at most
 * `postsPerTick`, stopping at the first Slack could not take now. Says
 * how many Slack took.
 */
const post = Effect.fn("Telling.post")(function* (
  queue: ReadonlyArray<Telling>,
) {
  const told = yield* Told;
  let posted = 0;
  let room = postsPerTick;
  for (const item of queue) {
    let settled = item.settled;
    while (settled < item.posts.length) {
      const text = item.posts[settled];
      if (room === 0 || text === undefined) {
        return posted;
      }
      room--;
      const outcome = yield* say(text);
      if (outcome === "later") {
        return posted;
      }
      if (outcome === "posted") {
        posted++;
      }
      settled++;
      yield* told.settled(item.seq, settled);
    }
  }
  return posted;
});

/** The telling itself, holding the lease. Says how many posts Slack took. */
const telling = Effect.fn("Telling.telling")(function* (now: DateTime.Utc) {
  const told = yield* Told;

  // 1. What earlier tellings decided and did not finish changing.
  const queue: Array<Telling> = [];
  for (const earlier of yield* told.tellings) {
    if (!earlier.applied) {
      yield* apply(earlier);
    }
    queue.push(earlier);
  }

  // 2. What changed now, kept whole before any of it is done. If it
  // cannot be, what earlier tellings decided is still posted.
  const decided = yield* Effect.gen(function* () {
    const { posts, changes } = yield* decide(now);
    if (
      posts.length > 0 ||
      changes.told.length > 0 ||
      changes.reach.length > 0 ||
      changes.troubles.length > 0 ||
      changes.folded.length > 0
    ) {
      const kept = yield* told.record(now, posts, changes);
      yield* apply(kept);
      queue.push(kept);
    }
  }).pipe(Effect.result);

  // 3. What is not yet posted, oldest first; then what is all done goes.
  // A forgetting that fails loses none of what Slack took: what is done
  // is forgotten by the next tick.
  const posted = yield* post(queue);
  yield* told.forgetDone.pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        "tellings all done could not be forgotten; a later tick forgets them",
        error,
      ),
    ),
  );
  // A decision that could not be kept is logged, and what Slack took is
  // still counted: the next tick decides again from the same ledger.
  if (decided._tag === "Failure") {
    yield* Effect.logError(
      "what changed could not be decided; a later tick decides it",
      decided.failure,
    );
  }
  return posted;
});

/**
 * Keeps what a tick or a run heard back from the service at `now`, part by
 * part, for the tick that tells to fold in. A part no call reached says
 * nothing, and is not kept. Never fails: what cannot be kept is logged.
 */
export const keep = Effect.fn("Telling.keep")(function* (
  now: DateTime.Utc,
  heard: Statuses,
) {
  const told = yield* Told;
  const observed: Array<Reach.Observed> = [];
  for (const part of Reach.parts) {
    const observation = Reach.observe(heard[part]);
    if (observation._tag !== "Unknown") {
      observed.push({ part, at: now, observation });
    }
  }
  yield* told
    .observe(observed)
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "what was heard of the service could not be kept",
          error,
        ),
      ),
    );
});

/**
 * Keeps what the tick heard back from the service, part by part, and tells
 * what changed by `now`, if no other tick is telling. Says how many posts
 * Slack took.
 */
export const tell = Effect.fn("Telling.tell")(function* (
  now: DateTime.Utc,
  heard: Statuses,
) {
  const told = yield* Told;
  // Kept first, whether or not this tick tells: the one that does folds
  // it in.
  yield* keep(now, heard);
  // The lease runs from now, when it is taken: the tick's work before it
  // may have taken minutes since `now`.
  const taken = yield* DateTime.now;
  const holder = `${DateTime.toEpochMillis(taken)}-${yield* Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER)}`;
  const until = DateTime.addDuration(taken, Duration.seconds(leaseSeconds));
  if (!(yield* told.takeLease(holder, taken, until))) {
    yield* Effect.logInfo("another tick is telling Slack; this one does not");
    return 0;
  }
  const ended = yield* telling(now).pipe(
    Effect.result,
    Effect.timeoutOption(tellingBound),
  );
  if (ended._tag === "None") {
    // Left to lapse: what it began may still be landing.
    yield* Effect.logWarning(
      "telling Slack took too long; a later tick goes on with it",
    );
    return 0;
  }
  yield* told
    .releaseLease(holder)
    .pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "the lease to tell could not be given back; it lapses",
          error,
        ),
      ),
    );
  return yield* Effect.fromResult(ended.value);
});
