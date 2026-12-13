/** UTC day boundaries, workspace deduplication and missing observations. */
import { expect, test } from "bun:test";
import { DateTime } from "effect";
import { summarize } from "../src/Growth.ts";

const day = 86400000;
const now = 100 * day;
const signup = (workspace: string, age: number) => ({
  workspace,
  created: DateTime.makeUnsafe(now - age * day),
  environment: null,
  paid: null,
  converted: 0,
});
const events = (workspace: string, age: number) => ({
  workspace,
  receipt: now - age * day,
  activation: now - age * day,
  recovered: 0,
  d7: 1,
  d30: 1,
});

test("a return day must close even if activity has arrived, across shared environments", () => {
  const old = { ...signup("old", 32), paid: "pro" as const, converted: 1 };
  const directory = [
    old,
    old,
    signup("today30", 30),
    signup("today7", 7),
    signup("eligible7", 8),
    signup("idle", 1),
    signup("previous", 91),
  ];
  const activity = [
    events("old", 31),
    events("today30", 30),
    events("today7", 7),
    { ...events("eligible7", 8), d7: 0, recovered: 3 },
    events("previous", 91),
  ];
  expect(summarize(now, directory, activity, true)).toMatchObject({
    newWorkspaces: 5,
    received: 4,
    activated: 4,
    medianHours: 0,
    day7: { mature: 3, returned: 2 },
    day30: { mature: 1, returned: 1 },
    converted: 1,
    activePaid: 1,
    mrrCents: 2900,
    recovered: 3,
  });
  expect(summarize(now - 1, directory, activity, true)).toMatchObject({
    day7: { mature: 2, returned: 2 },
    day30: { mature: 0, returned: 0 },
  });
});
test("missing receipts never manufacture activation or a zero median", () => {
  expect(
    summarize(
      now,
      [signup("partial", 40)],
      [{ ...events("partial", 33), receipt: null }],
      false,
    ),
  ).toMatchObject({
    received: 0,
    activated: 0,
    medianHours: null,
    day30: { mature: 0, returned: 0 },
  });
});
