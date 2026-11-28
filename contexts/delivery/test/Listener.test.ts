/**
 * Which socket is an environment's listener, what happens to the others,
 * and whether the listener is online: the relay's rules, in tables.
 */
import { describe, expect, test } from "bun:test";
import { DateTime, Duration, Option, Schema } from "effect";
import * as Listener from "../src/domain/Listener.ts";
import { ListenerId } from "../src/domain/ListenerId.ts";
import { MachineName } from "../src/domain/MachineName.ts";

const first = ListenerId.make("lsn_01M8F0TE5CYABT9AWXMDS4RYV2");
const second = ListenerId.make("lsn_01M8F0TT4NB72V0026GQP679MB");
const now = DateTime.makeUnsafe("2026-11-28T12:00:00Z");
const ago = (minutes: number) =>
  DateTime.subtractDuration(now, Duration.minutes(minutes));

const socket = (
  name: string,
  options: {
    readonly listener?: ListenerId;
    readonly connected?: number;
    readonly open?: boolean;
    readonly readable?: boolean;
    readonly pinged?: number;
  } = {},
): Listener.Candidate<string> => ({
  socket: name,
  open: options.open ?? true,
  connection:
    options.readable === false
      ? Option.none()
      : Option.some({
          listener: options.listener ?? first,
          machine: `machine ${name}`,
          connectedAt: ago(options.connected ?? 1),
        }),
  lastPing:
    options.pinged === undefined
      ? Option.none()
      : Option.some(ago(options.pinged)),
});

const summary = (selection: Listener.Selection<string>) => ({
  listener: Option.getOrNull(Option.map(selection.listener, (l) => l.socket)),
  retire: selection.retire.map(({ socket, as }) =>
    as._tag === "Superseded"
      ? `${socket}: Superseded by ${as.by}`
      : `${socket}: ${as._tag}`,
  ),
});

describe("Listener.select", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      ReadonlyArray<Listener.Candidate<string>>,
      ReturnType<typeof summary>,
    ]
  > = [
    ["no socket: nobody", [], { listener: null, retire: [] }],
    [
      "one open socket is the listener",
      [socket("a")],
      { listener: "a", retire: [] },
    ],
    [
      "a closed socket still listed is never the listener",
      [socket("a", { open: false })],
      { listener: null, retire: [] },
    ],
    [
      "the newest open socket wins over a closing newer one",
      [
        socket("a", { connected: 5 }),
        socket("b", { connected: 1, open: false }),
      ],
      { listener: "a", retire: [] },
    ],
    [
      "a socket an hour old is retired as aged, not used",
      [socket("a", { connected: 60 })],
      { listener: null, retire: ["a: Aged"] },
    ],
    [
      "a socket just under an hour is still the listener",
      [socket("a", { connected: 59 })],
      { listener: "a", retire: [] },
    ],
    [
      "an unreadable socket is retired as aged",
      [socket("a", { readable: false })],
      { listener: null, retire: ["a: Aged"] },
    ],
    [
      "an older open socket of the same listener is replaced",
      [socket("a", { connected: 5 }), socket("b", { connected: 1 })],
      { listener: "b", retire: ["a: Replaced"] },
    ],
    [
      "an older open socket of another listener is superseded",
      [
        socket("a", { connected: 5 }),
        socket("b", { connected: 1, listener: second }),
      ],
      { listener: "b", retire: ["a: Superseded by machine b"] },
    ],
  ];
  for (const [name, candidates, expected] of cases) {
    test(name, () => {
      expect(summary(Listener.select(candidates, now))).toEqual(expected);
    });
  }
});

describe("Listener.arrival", () => {
  const current = (candidate: Listener.Candidate<string>) =>
    Listener.select([candidate], now).listener;

  test("nobody listening: nothing is displaced", () => {
    expect(
      Listener.arrival(Option.none(), { listener: first, machine: "m" }),
    ).toEqual(Option.none());
  });

  test("the same listener reconnecting replaces its old socket quietly", () => {
    expect(
      Listener.arrival(current(socket("a")), {
        listener: first,
        machine: "laptop",
      }),
    ).toEqual(Option.some({ socket: "a", as: { _tag: "Replaced" } }));
  });

  test("another listener takes over, naming its machine", () => {
    expect(
      Listener.arrival(current(socket("a")), {
        listener: second,
        machine: "desk",
      }),
    ).toEqual(
      Option.some({ socket: "a", as: { _tag: "Superseded", by: "desk" } }),
    );
  });
});

describe("Listener presence", () => {
  const presence = (candidate: Listener.Candidate<string>) => {
    const listener = Listener.select([candidate], now).listener;
    if (Option.isNone(listener)) throw new Error("no listener");
    const heard = Listener.heardAt(listener.value);
    return {
      heardAt: DateTime.formatIso(heard),
      online: Listener.isOnline(heard, now),
    };
  };

  test("heard from when it connected, if it never pinged", () => {
    expect(presence(socket("a", { connected: 1 }))).toEqual({
      heardAt: DateTime.formatIso(ago(1)),
      online: true,
    });
  });

  test("heard from when it last pinged", () => {
    expect(presence(socket("a", { connected: 30, pinged: 0.5 }))).toEqual({
      heardAt: DateTime.formatIso(ago(0.5)),
      online: true,
    });
  });

  test("not online once silent for 75 seconds", () => {
    expect(presence(socket("a", { connected: 10, pinged: 1.25 })).online).toBe(
      false,
    );
    expect(presence(socket("a", { connected: 10, pinged: 1.2 })).online).toBe(
      true,
    );
  });
});

describe("MachineName", () => {
  test("is 1 to 64 characters", () => {
    const valid = Schema.is(MachineName);
    expect(valid("")).toBe(false);
    expect(valid("a".repeat(64))).toBe(true);
    expect(valid("a".repeat(65))).toBe(false);
  });
});
