/**
 * The rules for watchers, in tables: which sockets count, which are
 * closed, how many may watch, where a connecting watcher's stream starts,
 * which rows each is owed, and that what a socket keeps comes back as it
 * went.
 */
import { describe, expect, test } from "bun:test";
import { replayLimit, watcherLimit } from "@durablehooks/api/Relay";
import { Anyone } from "@durablehooks/tenancy/domain/Principal";
import { DateTime, Duration, Option, Schema } from "effect";
import * as Watcher from "../src/Watcher.ts";

const now = DateTime.makeUnsafe("2026-11-30T12:00:00Z");
const ago = (minutes: number) =>
  DateTime.subtractDuration(now, Duration.minutes(minutes));

const attachment = (
  sequence: number,
  connectedAt = ago(5),
): Watcher.WatcherAttachment => ({
  principal: new Anyone(),
  connectedAt,
  sequence,
});

const candidate = (
  socket: string,
  options: {
    readonly open?: boolean;
    readonly attachment?: Watcher.WatcherAttachment | null;
  } = {},
): Watcher.Candidate<string> => ({
  socket,
  open: options.open ?? true,
  attachment:
    options.attachment === null
      ? Option.none()
      : Option.some(options.attachment ?? attachment(0)),
});

describe("which sockets are watchers", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly candidates: ReadonlyArray<Watcher.Candidate<string>>;
    readonly live: ReadonlyArray<string>;
    readonly retire: ReadonlyArray<string>;
  }> = [
    { name: "none at all", candidates: [], live: [], retire: [] },
    {
      name: "open and young: watching",
      candidates: [candidate("a"), candidate("b")],
      live: ["a", "b"],
      retire: [],
    },
    {
      name: "closing or closed: neither watching nor closed again",
      candidates: [candidate("a", { open: false })],
      live: [],
      retire: [],
    },
    {
      name: "an hour old: closed as aged",
      candidates: [
        candidate("old", { attachment: attachment(3, ago(60)) }),
        candidate("young", { attachment: attachment(3, ago(59)) }),
      ],
      live: ["young"],
      retire: ["old"],
    },
    {
      name: "unreadable: closed as aged, so it connects again",
      candidates: [candidate("odd", { attachment: null }), candidate("a")],
      live: ["a"],
      retire: ["odd"],
    },
  ];
  for (const { name, candidates, live, retire } of cases) {
    test(name, () => {
      const sorted = Watcher.sort(candidates, now);
      expect(sorted.live.map((watcher) => watcher.socket)).toEqual([...live]);
      expect(sorted.retire).toEqual([...retire]);
    });
  }
});

describe("how many may watch", () => {
  const cases: ReadonlyArray<readonly [number, boolean]> = [
    [0, true],
    [watcherLimit - 1, true],
    [watcherLimit, false],
    [watcherLimit + 1, false],
  ];
  for (const [live, admitted] of cases) {
    test(`with ${live} watching, a newcomer is ${admitted ? "let in" : "refused"}`, () => {
      expect(Watcher.admits(live)).toBe(admitted);
    });
  }
});

describe("where a connecting watcher's stream starts", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly asked: Parameters<typeof Watcher.start>[0];
    readonly latest: number;
    readonly start: Watcher.Start;
  }> = [
    {
      name: "now: after the newest row",
      asked: "now",
      latest: 40,
      start: { after: 40, missed: false },
    },
    {
      name: "now, in an empty log: after 0",
      asked: "now",
      latest: 0,
      start: { after: 0, missed: false },
    },
    {
      name: "a sequence it last saw: after it, and the rest replayed",
      asked: 35,
      latest: 40,
      start: { after: 35, missed: false },
    },
    {
      name: "the newest row: nothing to replay",
      asked: 40,
      latest: 40,
      start: { after: 40, missed: false },
    },
    {
      name: "from the beginning, within the bound: everything",
      asked: 0,
      latest: replayLimit,
      start: { after: 0, missed: false },
    },
    {
      name: "one row past the bound: told it missed rows, from the newest",
      asked: 0,
      latest: replayLimit + 1,
      start: { after: replayLimit + 1, missed: true },
    },
    {
      name: "a sequence the log never reached: told it missed rows",
      asked: 41,
      latest: 40,
      start: { after: 40, missed: true },
    },
  ];
  for (const { name, asked, latest, start } of cases) {
    test(name, () => {
      expect(Watcher.start(asked, latest)).toEqual(start);
    });
  }
});

describe("which rows each watcher is owed", () => {
  const rows = [{ seq: 4 }, { seq: 5 }, { seq: 6 }];

  test("a read starts at the watcher furthest behind", () => {
    const live = [7, 3, 5].map((sequence, index) => ({
      socket: `w${index}`,
      attachment: attachment(sequence),
    }));
    expect(Watcher.from(live)).toBe(3);
  });

  test("each is owed only the rows after its own sequence", () => {
    expect(Watcher.due(rows, 3).map((row) => row.seq)).toEqual([4, 5, 6]);
    expect(Watcher.due(rows, 5).map((row) => row.seq)).toEqual([6]);
    expect(Watcher.due(rows, 6)).toEqual([]);
  });
});

describe("WatcherAttachment", () => {
  test("is plain data, and reads back as it was", () => {
    const kept = attachment(12);
    const stored = Schema.encodeSync(Watcher.WatcherAttachmentWire)(kept);
    // Plain data, which the runtime can keep across eviction.
    expect(JSON.parse(JSON.stringify(stored))).toEqual(stored);
    expect(
      Schema.decodeUnknownSync(Watcher.WatcherAttachmentWire)(stored),
    ).toEqual(kept);
  });
});
