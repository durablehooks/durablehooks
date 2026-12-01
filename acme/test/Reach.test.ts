/**
 * Whether the service can be reached, tick by tick: a part is down only
 * when every call to it failed, a tick that made none says nothing, it is
 * said down once after three such ticks in a row and back once after.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration } from "effect";
import * as Reach from "../src/domain/Reach.ts";
import { at } from "./support.ts";

const noon = at("2026-12-01T12:00:00Z");
const minutes = (count: number) =>
  DateTime.addDuration(noon, Duration.minutes(count));

describe("observe", () => {
  test("no call says nothing; any answer below 500 is reached, a refusal too", () => {
    expect(Reach.observe([])).toEqual({ _tag: "Unknown" });
    expect(Reach.observe([200])).toEqual({ _tag: "Up" });
    expect(Reach.observe([null, 0, 503, 404])).toEqual({ _tag: "Up" });
  });

  test("every call unanswered or answered 5xx is down, said by status alone", () => {
    expect(Reach.observe([0, null, 503, 503])).toEqual({
      _tag: "Down",
      detail: "answered 503 ×2, no answer ×2",
    });
  });
});

describe("step", () => {
  const down = Reach.observe([0]);
  const up = Reach.observe([200]);

  test("said down once, on the third tick in a row, from the first", () => {
    let state = Reach.reachable;
    const said: Array<Reach.ReachChange> = [];
    for (let tick = 0; tick < 6; tick++) {
      const step = Reach.step("ingest", state, down, minutes(tick));
      state = step.next;
      if (step.say !== null) {
        said.push(step.say);
      }
    }
    expect(said).toEqual([
      {
        _tag: "Down",
        part: "ingest",
        since: noon,
        ticks: Reach.downAfterTicks,
        detail: "no answer ×1",
      },
    ]);
    expect(state.failing).toBe(6);

    const back = Reach.step("ingest", state, up, minutes(6));
    expect(back.say).toEqual({
      _tag: "Back",
      part: "ingest",
      since: noon,
      at: minutes(6),
    });
    expect(back.next).toEqual(Reach.reachable);
    expect(Reach.step("ingest", back.next, up, minutes(7)).say).toBeNull();
  });

  test("an answer in between starts the count again", () => {
    let state = Reach.reachable;
    for (const observation of [down, down, up, down, down]) {
      const step = Reach.step("api", state, observation, noon);
      expect(step.say).toBeNull();
      state = step.next;
    }
    expect(state.failing).toBe(2);
  });

  test("a tick that made no call changes nothing, down or not", () => {
    const failing = Reach.step("api", Reach.reachable, down, noon).next;
    const unknown = Reach.step("api", failing, { _tag: "Unknown" }, noon);
    expect(unknown.next).toEqual(failing);
    expect(unknown.say).toBeNull();
  });
});

describe("fold", () => {
  const down = { _tag: "Down", detail: "no answer ×1" } as const;
  const up = { _tag: "Up" } as const;
  const observed = (
    part: Reach.Part,
    minute: number,
    observation: Reach.Observed["observation"],
  ): Reach.Observed => ({ part, at: minutes(minute), observation });

  test("every tick waiting counts, in order: three failures and a success are a Down, then a Back", () => {
    const folded = Reach.fold(new Map(), [
      observed("ingest", 0, down),
      observed("ingest", 1, down),
      observed("api", 1, up),
      observed("ingest", 2, down),
      observed("ingest", 3, up),
    ]);
    expect(folded.says.map((say) => [say._tag, say.part])).toEqual([
      ["Down", "ingest"],
      ["Back", "ingest"],
    ]);
    expect(folded.says[0]).toMatchObject({ since: minutes(0), ticks: 3 });
    expect(folded.says[1]).toMatchObject({ at: minutes(3) });
    expect(folded.next.get("ingest")).toEqual(Reach.reachable);
    expect(folded.next.get("api")).toEqual(Reach.reachable);
  });

  test("from the states kept; a part not observed keeps its own", () => {
    const failing: Reach.ReachState = {
      down: false,
      failing: 2,
      since: noon,
      detail: "no answer ×1",
    };
    const folded = Reach.fold(new Map([["api", failing]]), [
      observed("ingest", 2, up),
    ]);
    expect(folded.says).toEqual([]);
    expect(folded.next.get("api")).toEqual(failing);
  });
});
