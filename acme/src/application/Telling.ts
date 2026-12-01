/**
 * What a tick tells Slack, at its end: what changed since the tick before,
 * by the rules in `domain/Reach.ts` and `domain/Troubles.ts`, in the words
 * of `domain/Notice.ts`. At most one post of each kind a tick, four in all,
 * one at a time:
 *
 * 1. a part of the service down, or reachable again, from what the tick
 *    heard back from its calls (`Heard.ts`);
 * 2. events that came out wrong with something new to say;
 * 3. scenarios that have recovered.
 *
 * What is told is kept in the ledger (`Told.ts`) before it is posted: a
 * wrong event is claimed, a state is written over the revision it was
 * read at, so two ticks at once, or a new isolate, never tell it twice.
 * A post Slack could not take now (no answer, a 429, a 5xx) gives its
 * claim back (the events marked untold again, the state put back as it
 * was), so the next tick tells it; one it refused for good is logged and
 * kept as told. A Slack that answers after a post's timeout may so be
 * told twice; that is the one way.
 *
 * Telling never fails or holds up a tick: the tick runs it last, and a
 * failure of the ledger here is logged. Slack is not the service, so its
 * posts spend nothing of the tick's budget of fetches.
 */
import { type DateTime, Effect } from "effect";
import { type Notice, textOf } from "../domain/Notice.ts";
import * as Reach from "../domain/Reach.ts";
import * as Troubles from "../domain/Troubles.ts";
import { Scenarios } from "../scenarios/Scenarios.ts";
import { Slack } from "./Slack.ts";
import { type Read, Told } from "./Told.ts";

/** The most wrong events one tick claims and tells. */
export const wrongPerTick = 500;

/** What a scenario no longer sent is said to expect, as the report says it. */
const noLongerSent = "No longer sent.";

/**
 * Posts a notice. Says what came of it: `posted`; `refused` for good,
 * which is settled as if it had been; or `later`, to be told again.
 */
const say = (notice: Notice) =>
  Effect.flatMap(Slack, (slack) =>
    slack.post(textOf(notice)).pipe(
      Effect.as("posted" as const),
      Effect.catch((error) =>
        error.again
          ? Effect.logWarning(
              "Slack could not take a post now; a later tick tells it",
              { notice: notice._tag, status: error.status, why: error.message },
            ).pipe(Effect.as("later" as const))
          : Effect.logError("Slack refused a post; it is not asked again", {
              notice: notice._tag,
              status: error.status,
              why: error.message,
            }).pipe(Effect.as("refused" as const)),
      ),
    ),
  );

/**
 * Tells what changed by `now`, given what the tick heard back from the
 * service, part by part. Says how many posts Slack took.
 */
export const tell = Effect.fn("Telling.tell")(function* (
  now: DateTime.Utc,
  heard: Readonly<Record<Reach.Part, ReadonlyArray<number | null>>>,
) {
  const told = yield* Told;
  const scenarios = yield* Scenarios;
  let posts = 0;

  // 1. The service, part by part.
  const reach = yield* told.reach;
  const changed: Array<{
    readonly part: Reach.Part;
    readonly say: Reach.ReachChange;
    readonly unsaid: Reach.ReachState;
    readonly written: Read<Reach.ReachState>;
  }> = [];
  for (const part of Reach.parts) {
    const read = reach.get(part) ?? { state: Reach.reachable, revision: null };
    const step = Reach.step(part, read.state, Reach.observe(heard[part]), now);
    if (Reach.same(step.next, read.state)) {
      continue;
    }
    const written = yield* told.writeReach(part, step.next, read.revision);
    // Written by another tick first: that one tells it.
    if (written !== null && step.say !== null) {
      changed.push({ part, say: step.say, unsaid: step.unsaid, written });
    }
  }
  for (const tag of ["Down", "Back"] as const) {
    const group = changed.filter((change) => change.say._tag === tag);
    if (group.length === 0) {
      continue;
    }
    const notice: Notice =
      tag === "Down"
        ? {
            _tag: "Down",
            parts: group.flatMap((change) =>
              change.say._tag === "Down" ? [change.say] : [],
            ),
          }
        : {
            _tag: "Back",
            parts: group.flatMap((change) =>
              change.say._tag === "Back" ? [change.say] : [],
            ),
          };
    const outcome = yield* say(notice);
    if (outcome === "posted") {
      posts++;
    } else if (outcome === "later") {
      for (const change of group) {
        yield* told.writeReach(
          change.part,
          change.unsaid,
          change.written.revision,
        );
      }
    }
  }

  // 2. Events that came out wrong.
  const troubles = new Map(yield* told.troubles);
  const wrong = yield* told.claimWrong(now, wrongPerTick);
  if (wrong.length > 0) {
    const telling = Troubles.tellWrong(
      wrong,
      new Map([...troubles].map(([name, read]) => [name, read.state])),
      (name) =>
        scenarios.find((scenario) => scenario.name === name)?.expects ??
        noLongerSent,
      now,
    );
    const outcome =
      telling.say === null ? ("nothing new" as const) : yield* say(telling.say);
    if (outcome === "posted") {
      posts++;
    }
    if (outcome !== "later") {
      for (const [name, trouble] of telling.next) {
        const written = yield* told.writeTrouble(
          name,
          trouble,
          troubles.get(name)?.revision ?? null,
        );
        if (written !== null) {
          troubles.set(name, written);
        }
      }
    } else {
      yield* told.releaseWrong(
        wrong.map((event) => event.id),
        now,
      );
    }
  }

  // 3. Scenarios that have recovered.
  const recovered: Array<{
    readonly name: string;
    readonly say: Troubles.Recovered;
    readonly before: Troubles.Trouble;
    readonly written: Read<Troubles.Trouble>;
  }> = [];
  for (const [name, read] of troubles) {
    const from = Troubles.quietSince(read.state, now);
    if (from === null || !(yield* told.rightSince(name, from))) {
      continue;
    }
    const over = Troubles.recovered(name, read.state);
    const written = yield* told.writeTrouble(name, over.next, read.revision);
    if (written !== null) {
      recovered.push({ name, say: over.say, before: read.state, written });
    }
  }
  if (recovered.length > 0) {
    const outcome = yield* say({
      _tag: "Recovered",
      at: now,
      scenarios: recovered.map((item) => item.say),
    });
    if (outcome === "posted") {
      posts++;
    } else if (outcome === "later") {
      for (const item of recovered) {
        yield* told.writeTrouble(item.name, item.before, item.written.revision);
      }
    }
  }
  return posts;
});
