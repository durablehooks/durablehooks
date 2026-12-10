/**
 * When `dh` says a newer one exists, and what it says. It is pure, so every
 * case is tested in a table; `UpdateCheck.ts` reads the registry and the
 * file and does what these rules say.
 *
 * - It speaks only for a release, at a terminal, outside CI, and unless
 *   `DURABLEHOOKS_NO_UPDATE_CHECK` is set (`mayCheck`). A script, a pipe and
 *   a CI job never see the line, and a development build never asks.
 * - It asks npm at most once a day (`checkDue`), and says so at most once a
 *   day (`notice`), from what the last answer said: the asking happens in
 *   the background, so what it learns is said by a later command, never by
 *   one held up for it.
 * - Newer is by number, `major.minor.patch`. A version that is not three
 *   numbers (a pre-release among them) is never newer, so nobody is told to
 *   move to one.
 */
import { Option, Schema } from "effect";

/** A day, in milliseconds: how often `dh` asks, and how often it says. */
export const day = 24 * 60 * 60 * 1000;

/** What `dh` keeps between commands of its last check. */
export const State = Schema.Struct({
  /** When npm last answered, in milliseconds since the epoch. */
  checkedAt: Schema.Number,
  /** The newest version npm named, or `null` when it has none. */
  latest: Schema.NullOr(Schema.String),
  /** When a newer version was last said. */
  toldAt: Schema.optionalKey(Schema.Number),
});
export type State = typeof State.Type;

/** What decides whether `dh` may ask at all. */
export interface Circumstances {
  /** This `dh`'s version, if it is a release. */
  readonly released: string | undefined;
  /** `CI`, as the environment has it. */
  readonly ci: string | undefined;
  /** `DURABLEHOOKS_NO_UPDATE_CHECK`, as the environment has it. */
  readonly optedOut: string | undefined;
  readonly stderrIsTerminal: boolean;
}

/** Set to anything but nothing, `0` or `false`. */
const isSet = (value: string | undefined): boolean =>
  value !== undefined && !["", "0", "false"].includes(value.toLowerCase());

export const mayCheck = (circumstances: Circumstances): boolean =>
  circumstances.released !== undefined &&
  circumstances.stderrIsTerminal &&
  !isSet(circumstances.ci) &&
  !isSet(circumstances.optedOut);

const numbers = (
  version: string,
): Option.Option<readonly [number, number, number]> => {
  const found = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return found === null
    ? Option.none()
    : Option.some([Number(found[1]), Number(found[2]), Number(found[3])]);
};

/** Whether `latest` is a newer release than `current`. */
export const isNewer = (latest: string, current: string): boolean => {
  const [a, b] = [numbers(latest), numbers(current)];
  if (Option.isNone(a) || Option.isNone(b)) {
    return false;
  }
  for (const index of [0, 1, 2] as const) {
    if (a.value[index] !== b.value[index]) {
      return a.value[index] > b.value[index];
    }
  }
  return false;
};

/** Whether to ask npm now: never asked, or last answered a day ago. */
export const checkDue = (state: Option.Option<State>, now: number): boolean =>
  Option.match(state, {
    onNone: () => true,
    onSome: (kept) => now - kept.checkedAt >= day || now < kept.checkedAt,
  });

/** The line to say now, if a newer version is known and not said today. */
export const notice = (
  state: Option.Option<State>,
  current: string,
  now: number,
): Option.Option<string> =>
  Option.flatMap(state, (kept) =>
    kept.latest !== null &&
    isNewer(kept.latest, current) &&
    (kept.toldAt === undefined || now - kept.toldAt >= day || now < kept.toldAt)
      ? Option.some(
          `dh ${kept.latest} is out (this is ${current}). Update: npm install -g durablehooks`,
        )
      : Option.none(),
  );
